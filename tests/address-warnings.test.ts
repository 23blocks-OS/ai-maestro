/** B061: messages refused because of their name are written down and shown by the Doctor */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { recordAddressWarning, readAddressWarnings } from '@/lib/address-warnings'
import { checkAddressRules } from '@/services/doctor-checks'
import { agentsNamed, lookupAddress, lookupAgentName, sharedAgentNames, staleHomes } from '@/lib/mesh-directory'

let dir: string, file: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addr-warn-')); file = path.join(dir, 'logs', 'address-warnings.jsonl') })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); delete (globalThis as any).__aimDirectory })

const crm = { kind: 'partial-name' as const, given: 'crm', matched: ['api-crm@mac-mini'], where: 'registry' }

describe('recordAddressWarning', () => {
  it('writes one line, and the same one again only after a minute', () => {
    const t = Date.parse('2026-12-11T12:00:00Z')
    recordAddressWarning(crm, file, t)
    recordAddressWarning(crm, file, t + 30_000)
    recordAddressWarning({ ...crm, from: 'bob@acme.aimaestro.local' }, file, t + 30_000)
    recordAddressWarning(crm, file, t + 61_000)
    expect(readAddressWarnings(0, file).map(w => [w.given, w.from])).toEqual([['crm', undefined], ['crm', 'bob@acme.aimaestro.local'], ['crm', undefined]])
  })

  it('never throws when the file cannot be written', () => {
    fs.writeFileSync(path.join(dir, 'logs'), 'not a folder')
    expect(() => recordAddressWarning({ ...crm, given: 'x' }, file)).not.toThrow()
  })
})

describe('names in the directory', () => {
  const agent = (id: string, name: string, home: string, deleted = false) =>
    [`agent:${id}`, { type: 'agent', id, fields: { name: { value: name }, home: { value: home }, deleted: { value: deleted } } }]

  it('finds a name on several computers, never a deleted one, and lookupAgentName still refuses to guess', () => {
    ;(globalThis as any).__aimDirectory = Object.fromEntries([
      ['broken', null], ['agent:9', { type: 'agent', id: '9' }],
      agent('1', 'lola', 'mac'), agent('2', 'Lola', 'mini'), agent('3', 'crm', 'mac'), agent('4', 'crm', 'mini', true), agent('5', 'pas-lola', 'mac'),
    ])
    expect(agentsNamed('LOLA').map(a => a.id)).toEqual(['1', '2'])
    expect(lookupAgentName('lola')).toBeNull()
    expect(lookupAgentName('crm')?.id).toBe('3')
    expect(sharedAgentNames()).toEqual([{ name: 'lola', homes: ['mac', 'mini'] }])
  })

  it('a home not in hosts.json is skipped by sharedAgentNames and listed by staleHomes (B063 rule 1)', () => {
    ;(globalThis as any).__aimDirectory = Object.fromEntries([
      agent('1', 'lola', 'mac'), agent('2', 'lola', 'host-a'), agent('3', 'backend', 'host-a'), agent('4', 'gone', 'host-a', true), agent('5', 'crm', 'mac'), agent('6', 'crm', 'mini'),
    ])
    const known = (h: string) => h === 'mac' || h === 'mini'
    expect(sharedAgentNames(known)).toEqual([{ name: 'crm', homes: ['mac', 'mini'] }])
    expect(staleHomes(known)).toEqual([{ home: 'host-a', names: ['backend', 'lola'] }])
    expect(staleHomes(() => true)).toEqual([])
  })

  it('an address two entries claim answers nobody, and a damaged entry is skipped', () => {
    const withAddr = (id: string, addr: string) => [`agent:${id}`, { type: 'agent', id, fields: { name: { value: id }, home: { value: 'mac' }, addresses: { value: [addr] } } }]
    ;(globalThis as any).__aimDirectory = Object.fromEntries([['broken', null], withAddr('1', 'lola@acme.aimaestro.local'), withAddr('2', 'lola@acme.aimaestro.local'), withAddr('3', 'crm@acme.aimaestro.local')])
    expect(lookupAddress('lola@acme.aimaestro.local')).toBeNull()
    expect(lookupAddress('CRM@acme.aimaestro.local')?.id).toBe('3')
  })
})

describe('Doctor address-rules', () => {
  it('passes with nothing to show', () => {
    expect(checkAddressRules([], Date.now(), file).status).toBe('pass')
  })

  it('warns with each shared name and each kind of message, grouped', () => {
    recordAddressWarning({ ...crm, from: 'bob@acme.aimaestro.local' }, file)
    recordAddressWarning({ kind: 'shared-name', given: 'lola@acme.aimaestro.local', matched: ['lola@mac', 'lola@mini'], where: 'route' }, file)
    const r = checkAddressRules([{ name: 'lola', homes: ['mac', 'mini'] }], Date.now(), file)
    expect(r.status).toBe('warn')
    expect(r.message).toBe('1 shared name(s), and 2 message(s) refused in the last 24 hours because of their name')
    expect(r.items?.map(i => i.message)).toEqual([
      '"lola" is the name of agents on mac, mini',
      'To "crm" from bob@acme.aimaestro.local, 1 time(s): only part of a name matched (api-crm@mac-mini)',
      'To "lola@acme.aimaestro.local", 1 time(s): a name agents on several computers have (lola@mac, lola@mini)',
    ])
  })

  it('lists a stale home without failing the check, with the destructive fix to forget it (B063 rules 1 and 4)', () => {
    const r = checkAddressRules([], Date.now(), file, [{ home: 'host-a', names: ['backend', 'lola'] }])
    expect(r.status).toBe('pass')
    expect(r.items).toEqual([{
      key: 'stale-home:host-a', status: 'pass', message: "host-a is not in this computer's hosts; 2 agent entries still name it (backend, lola)",
      fix: { id: 'forget-host-entries', label: 'Forget its entries', destructive: true, confirm: expect.stringContaining('Forget the 2 agent entries that name host-a?') },
    }])
  })
})
