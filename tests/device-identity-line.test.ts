// S011 in the device panel: genuine, what it says it is, or why the maker's proof failed; and the trusted makers file
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { identityLine, type AgentHome } from '@/components/AgentHomesSection'
import { trustedMakers } from '@/lib/device-host.mjs'

const home = (over: Partial<AgentHome>): AgentHome => ({ key: 'k', name: 'toy', verified: true, owner: 'a@h', active: false, state: 'online', capabilities: [], ...over })
const about = { maker: 'Acme', model: 'Bear 1', firmware: '1.2.0' }

describe('identityLine', () => {
  it('genuine, says it is, not verified with the reason, nothing at all', () => {
    expect(identityLine(home({ about, genuine: { state: 'genuine', maker: 'Acme', model: 'Bear 1' }, serial: 'SN-1' }))).toEqual({ text: 'Genuine Acme Bear 1 · firmware 1.2.0 · serial SN-1', tone: 'text-green-400' })
    expect(identityLine(home({ about, genuine: { state: 'says', reason: 'no proof' } }))!.text).toBe('Says it is Acme Bear 1 · firmware 1.2.0')
    expect(identityLine(home({ about, genuine: { state: 'not-verified', reason: 'batch revoked' } }))!.text).toContain('not verified: batch revoked')
    expect(identityLine(home({}))).toBeNull()
  })
})

describe('trustedMakers', () => {
  it('reads the operator file, drops malformed entries, and is empty without one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'makers-'))
    const file = path.join(dir, 'device-makers.json')
    expect(trustedMakers(file)).toEqual({ makers: [], revoked: [] })
    fs.writeFileSync(file, JSON.stringify({ makers: [{ name: 'Acme', key: 'K', extra: 1 }, { name: 2 }], revoked: ['B', 3] }))
    expect(trustedMakers(file)).toEqual({ makers: [{ name: 'Acme', key: 'K' }], revoked: ['B'] })
    fs.writeFileSync(file, '{not json')
    expect(trustedMakers(file)).toEqual({ makers: [], revoked: [] })
  })
})
