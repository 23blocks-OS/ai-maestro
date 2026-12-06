/**
 * Mail goes to the agent that holds the full address, not to whoever has its local part as a name.
 * An agent named "keeper" may hold "watch@testorg.aimaestro.local"; a later agent named "watch" must not get its mail.
 * Runs against the real registry, API keys and inbox in a temporary home.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'

const { home, hostMock } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'route-by-address-'))
  process.env.HOME = home
  process.env.AIMAESTRO_KNOWN_KEYS_DIR = nodePath.join(home, 'known-keys')
  const hostMock = async (original: () => Promise<unknown>) => ({
    ...(await original() as object),
    getOrganization: () => 'testorg',
    getSelfHostId: () => 'test-host',
    getSelfHost: () => ({ id: 'test-host', name: 'test-host', url: 'http://test-host:23000' }),
    getPeerHosts: () => [],
    getHostById: (id: string) => (id === 'peer' ? { id: 'peer', name: 'peer', url: 'http://peer:23000', enabled: true } : undefined),
    isSelf: (id: string) => id === 'test-host',
  })
  return { home, hostMock }
})

vi.mock('@/lib/hosts-config-server.mjs', hostMock)
vi.mock('@/lib/hosts-config', hostMock)
vi.mock('@/lib/wake-chain', async (original) => ({
  ...(await original() as object),
  runWakeChain: vi.fn().mockResolvedValue({ notified: true, confirmed: true, confirmedBy: 'test', attempts: [] }),
}))
vi.mock('@/lib/wake-queue', () => ({ enqueueWake: vi.fn() }))

import { generateKeyPair } from '@/lib/amp-keys'
import { loadAgents, saveAgents, addAMPAddress, getAgent, updateAgent } from '@/lib/agent-registry'
import { listInboxMessages } from '@/lib/messageQueue'
import { registerAgent, routeMessage, updateAgentSelf } from '@/services/amp-service'

async function register(name: string) {
  const keys = await generateKeyPair()
  const result = await registerAgent({ tenant: 'testorg', name, public_key: keys.publicPem, key_algorithm: 'Ed25519' } as any, null)
  return { result, data: result.data as any, bearer: `Bearer ${(result.data as any).api_key}` }
}

/** The agent's primary address becomes `address`, in metadata only, as an older rename left it */
function setPrimary(agentId: string, address: string) {
  const agents = loadAgents()
  const a = agents.find(x => x.id === agentId)!
  a.metadata = { ...a.metadata, amp: { ...a.metadata?.amp, address } }
  a.tools = { ...a.tools, amp: { enabled: true, addresses: [] } }
  saveAgents(agents)
}

const send = (bearer: string, to: string) =>
  routeMessage({ to, subject: 'hi', payload: { type: 'notification', message: 'hello' } } as any, bearer, null, null, null, null)

afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('routing by the full address', () => {
  it('delivers to the agent that holds the address, under another name; a later agent with the local part as name gets nothing', async () => {
    expect(os.homedir()).toBe(home)
    const keeper = await register('keeper')
    setPrimary(keeper.data.agent_id, 'watch@testorg.aimaestro.local')
    const sender = await register('sender')

    const r = await send(sender.bearer, 'watch@testorg.aimaestro.local')
    expect(r.status).toBe(200)
    expect(await listInboxMessages(keeper.data.agent_id, {})).toHaveLength(1)

    // An agent named like the local part: registration under that address is refused, and a plain agent by
    // that name (made some other way) still does not receive the address's mail
    const impostor = await register('watch')
    expect(impostor.result.status).toBe(409)
    expect(impostor.data.error).toBe('address_already_registered')
    expect(loadAgents().some(a => a.name === 'watch')).toBe(false) // refused before anything was created

    const agents = loadAgents()
    agents.push({ ...agents.find(a => a.id === sender.data.agent_id)!, id: 'watch-uuid', name: 'watch', metadata: {}, tools: {} } as any)
    saveAgents(agents)
    expect((await send(sender.bearer, 'watch@testorg.aimaestro.local')).status).toBe(200)
    expect(await listInboxMessages(keeper.data.agent_id, {})).toHaveLength(2)
    expect(await listInboxMessages('watch-uuid', {})).toHaveLength(0)
  })

  it('mesh-forwarded mail resolves the address in _forwarded.original_to, not the bare name', async () => {
    const holder = await register('holder')
    setPrimary(holder.data.agent_id, 'lookout@testorg.aimaestro.local')
    const agents = loadAgents()
    agents.push({ ...agents.find(a => a.id === holder.data.agent_id)!, id: 'lookout-uuid', name: 'lookout', metadata: {}, tools: {} } as any)
    saveAgents(agents)

    const body: any = {
      from: 'someone@peer.aimaestro.local', to: 'lookout', subject: 'fwd', payload: { type: 'notification', message: 'hi' },
      _forwarded: { original_from: 'someone@peer.aimaestro.local', original_to: 'lookout@testorg.aimaestro.local', forwarded_by: 'peer' },
    }
    const r = await routeMessage(body, null, 'peer', null, null, null)
    expect(r.status).toBe(200)
    expect(await listInboxMessages(holder.data.agent_id, {})).toHaveLength(1)
    expect(await listInboxMessages('lookout-uuid', {})).toHaveLength(0)
  })

  it('an address nobody holds is still not found', async () => {
    const sender = await register('sender2')
    const r = await send(sender.bearer, 'nobody-here@testorg.aimaestro.local')
    expect(r.status).toBe(404)
  })

  it('registering an address another agent holds as an alias is refused', async () => {
    const owner = await register('owner')
    addAMPAddress(owner.data.agent_id, { address: 'spare@testorg.aimaestro.local', provider: 'aimaestro.local', type: 'local', primary: false } as any)
    const r = await register('spare')
    expect(r.result.status).toBe(409)
    expect(r.data.details.ownerId).toBe(owner.data.agent_id)
  })

  it('an agent cannot give itself another agent\'s address, through its own PATCH or a registry update', async () => {
    const victim = await register('victim')
    const thief = await register('thief')
    const r = await updateAgentSelf(thief.bearer, { metadata: { amp: { address: 'victim@testorg.aimaestro.local' }, note: 'kept' } })
    expect(r.status).toBe(200)
    expect(getAgent(thief.data.agent_id)!.metadata).toMatchObject({ note: 'kept', amp: { address: 'thief@testorg.aimaestro.local' } })
    expect(() => updateAgent(thief.data.agent_id, { metadata: { amp: { address: 'victim@testorg.aimaestro.local' } } })).toThrow(/another agent/)
    expect(getAgent(victim.data.agent_id)!.metadata!.amp!.address).toBe('victim@testorg.aimaestro.local')
  })
})
