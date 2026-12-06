/**
 * An operator rename moves the agent's AMP identity with the name: new primary address, the old one kept as its
 * alias (reserved), client files and API keys in step, keys, id and messages unchanged. Refused, with nothing changed,
 * when another agent holds the new address. Runs against the real registry in a temporary home; tmux is never asked.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { home, hostMock } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'amp-rename-'))
  process.env.HOME = home
  process.env.AIMAESTRO_KNOWN_KEYS_DIR = nodePath.join(home, 'known-keys')
  const hostMock = async (original: () => Promise<unknown>) => ({
    ...(await original() as object),
    getOrganization: () => 'testorg',
    getSelfHostId: () => 'test-host',
    getSelfHost: () => ({ id: 'test-host', name: 'test-host', url: 'http://test-host:23000' }),
    getPeerHosts: () => [],
    getHostById: () => undefined,
    isSelf: (id: string) => id === 'test-host',
  })
  return { home, hostMock }
})

vi.mock('@/lib/hosts-config-server.mjs', hostMock)
vi.mock('@/lib/hosts-config', hostMock)
// Never touch a real tmux server
vi.mock('@/lib/agent-runtime', async (original) => ({
  ...(await original() as object),
  sessionExistsSync: () => false,
  renameSessionSync: vi.fn(),
  killSessionSync: vi.fn(),
}))
vi.mock('@/lib/wake-chain', async (original) => ({
  ...(await original() as object),
  runWakeChain: vi.fn().mockResolvedValue({ notified: true, confirmed: true, confirmedBy: 'test', attempts: [] }),
}))
vi.mock('@/lib/wake-queue', () => ({ enqueueWake: vi.fn() }))

import { generateKeyPair, loadKeyPair } from '@/lib/amp-keys'
import { getAgent, updateAgent, renameAgent, addAMPAddress, findAgentByAMPAddress } from '@/lib/agent-registry'
import { checkKnownKey } from '@/lib/amp-known-keys'
import { authenticateRequest } from '@/lib/amp-auth'
import { listInboxMessages } from '@/lib/messageQueue'
import { registerAgent, routeMessage } from '@/services/amp-service'
import { signingString } from '@/lib/amp-trust'

const D = '@testorg.aimaestro.local'

async function register(name: string) {
  const keys = await generateKeyPair()
  const result = await registerAgent({ tenant: 'testorg', name, public_key: keys.publicPem, key_algorithm: 'Ed25519' } as any, null)
  const id = (result.data as any).agent_id as string
  if (!id) return { result, id, bearer: '', keys }
  // The client's own files, as amp-init/amp-register write them
  const dir = path.join(home, '.agent-messaging', 'agents', id)
  fs.mkdirSync(path.join(dir, 'registrations'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ agent: { name, address: `${name}${D}`, fingerprint: 'fp' } }))
  fs.writeFileSync(path.join(dir, 'registrations', 'testorg.aimaestro.local.json'), JSON.stringify({ provider: 'testorg.aimaestro.local', agentName: name, address: `${name}${D}`, shortAddress: `${name}@testorg` }))
  fs.writeFileSync(path.join(dir, 'registrations', 'crabmail.ai.json'), JSON.stringify({ provider: 'crabmail.ai', agentName: name, address: `${name}@acme.crabmail.ai` }))
  return { result, id, bearer: `Bearer ${(result.data as any).api_key}`, keys }
}
const read = (id: string, f: string) => JSON.parse(fs.readFileSync(path.join(home, '.agent-messaging', 'agents', id, f), 'utf-8'))
const send = (bearer: string, to: string) =>
  routeMessage({ to, subject: 'hi', payload: { type: 'notification', message: 'hello' } } as any, bearer, null, null, null, null)

afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('operator rename moves the AMP identity', () => {
  it('keeps id, keys and messages; new address primary, old one an alias; client files, API key and ledger in step', async () => {
    expect(os.homedir()).toBe(home)
    const alpha = await register('alpha')
    const peer = await register('peer')
    const keyBefore = loadKeyPair(alpha.id)!.publicHex
    const fp = getAgent(alpha.id)!.metadata!.amp!.fingerprint
    expect((await send(alpha.bearer, `peer${D}`)).status).toBe(200) // the ledger now ties alpha@ to its key
    expect((await send(peer.bearer, `alpha${D}`)).status).toBe(200)

    updateAgent(alpha.id, { name: 'beta' })

    const a = getAgent(alpha.id)!
    expect(a.name).toBe('beta')
    expect(a.metadata!.amp!.address).toBe(`beta${D}`)
    expect(a.metadata!.amp!.fingerprint).toBe(fp)
    expect(loadKeyPair(alpha.id)!.publicHex).toBe(keyBefore)
    expect(a.tools!.amp!.addresses.filter(x => x.primary).map(x => x.address)).toEqual([`beta${D}`])
    expect(a.tools!.amp!.addresses.find(x => x.address === `alpha${D}`)).toMatchObject({ primary: false })
    expect(findAgentByAMPAddress(`alpha${D}`)).toBe(alpha.id)
    expect(await listInboxMessages(alpha.id, {})).toHaveLength(1)

    expect(read(alpha.id, 'config.json').agent).toMatchObject({ name: 'beta', address: `beta${D}` })
    expect(read(alpha.id, 'registrations/testorg.aimaestro.local.json')).toMatchObject({ agentName: 'beta', address: `beta${D}`, shortAddress: 'beta@testorg' })
    expect(read(alpha.id, 'registrations/crabmail.ai.json')).toMatchObject({ agentName: 'alpha', address: 'alpha@acme.crabmail.ai' })
    expect(authenticateRequest(alpha.bearer)).toMatchObject({ authenticated: true, agentId: alpha.id, address: `beta${D}` })
    expect(checkKnownKey(`beta${D}`, fp).knownFingerprint).toBe(fp)
    expect(checkKnownKey(`alpha${D}`, fp).knownFingerprint).toBe(fp)

    // A following send, signed by the client over from = the new address, verifies; mail to the old address still
    // reaches the same agent
    const payload = { type: 'notification', message: 'signed' }
    const signedSend = (from: string) => routeMessage({ to: `peer${D}`, subject: 's', payload,
      signature: crypto.sign(null, Buffer.from(signingString({ from, to: `peer${D}`, subject: 's', priority: 'normal', in_reply_to: '', payload })), alpha.keys.privatePem).toString('base64'),
    } as any, alpha.bearer, null, null, null, null)
    expect((await signedSend(`alpha${D}`)).status).toBe(403) // the server's from is the new address
    expect((await signedSend(`beta${D}`)).status).toBe(200)
    const signed = (await listInboxMessages(peer.id, {})).find((m: any) => m.subject === 's') as any
    expect(signed).toMatchObject({ from: 'beta', preview: 'signed' }) // verified: not wrapped as untrusted
    expect((await send(peer.bearer, `alpha${D}`)).status).toBe(200)
    expect(await listInboxMessages(alpha.id, {})).toHaveLength(2)
  })

  it('the old address stays reserved: registering it is refused and no other agent can add it', async () => {
    const gamma = await register('gamma')
    const other = await register('other')
    expect(renameAgent(gamma.id, 'gamma2')).toBe(true)
    expect(getAgent(gamma.id)!.metadata!.amp!.address).toBe(`gamma2${D}`)
    const again = await register('gamma')
    expect(again.result.status).toBe(409)
    expect(() => addAMPAddress(other.id, { address: `gamma${D}`, provider: 'testorg.aimaestro.local', type: 'local' })).toThrow(/already claimed/)
  })

  it('renaming to an address another agent holds is refused, with nothing changed', async () => {
    const holder = await register('holder')
    addAMPAddress(holder.id, { address: `taken${D}`, provider: 'testorg.aimaestro.local', type: 'local' })
    const mover = await register('mover')
    const before = JSON.stringify(getAgent(mover.id))
    const cfg = read(mover.id, 'config.json')

    expect(() => updateAgent(mover.id, { name: 'taken' })).toThrow(/belongs to another agent/)
    expect(renameAgent(mover.id, 'taken')).toBe(false)
    expect(JSON.stringify(getAgent(mover.id))).toBe(before)
    expect(read(mover.id, 'config.json')).toEqual(cfg)
    expect(findAgentByAMPAddress(`taken${D}`)).toBe(holder.id)
  })

  it('saved under its own name, an agent renamed before addresses moved gets its address re-aligned', async () => {
    const old = await register('sysold')
    // The drift Lares has: the registry name changed, the address did not (renamed before this change)
    const file = path.join(home, '.aimaestro', 'agents', 'registry.json')
    const all = JSON.parse(fs.readFileSync(file, 'utf-8'))
    all.find((a: any) => a.id === old.id).name = 'newname'
    fs.writeFileSync(file, JSON.stringify(all, null, 2))
    expect(getAgent(old.id)!.metadata!.amp!.address).toBe(`sysold${D}`)

    updateAgent(old.id, { name: 'newname' })

    const a = getAgent(old.id)!
    expect(a.metadata!.amp!.address).toBe(`newname${D}`)
    expect(findAgentByAMPAddress(`sysold${D}`)).toBe(old.id) // the old address stays reserved as its alias
    expect(read(old.id, 'config.json').agent).toMatchObject({ name: 'newname', address: `newname${D}` })
    expect(authenticateRequest(old.bearer)).toMatchObject({ agentId: old.id, address: `newname${D}` })
    updateAgent(old.id, { name: 'newname' }) // again: nothing left to move
    expect(getAgent(old.id)!.metadata!.amp!.address).toBe(`newname${D}`)
  })
})
