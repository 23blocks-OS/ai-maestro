/**
 * agent.created / agent.updated / agent.deleted reach the webhooks from the registry, once per real change, and a
 * webhook that fails never touches the change itself. Nothing of the agent's settings is sent.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('@/lib/hosts-config', () => ({
  getSelfHost: () => ({ id: 'test-host', name: 'Test Host', url: 'http://test-host:23000' }),
  getSelfHostId: () => 'test-host', isSelf: () => true, isSelfHost: () => true, getPeerHosts: () => [], getHosts: () => [],
}))
vi.mock('@/lib/hosts-config-server.mjs', () => ({ getSelfHostId: () => 'test-host', isSelf: () => true, getHosts: () => [] }))
vi.mock('@/lib/agent-runtime', () => ({ sessionExistsSync: () => false, killSessionSync: () => {}, renameSessionSync: () => {} }))

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hooks-'))
let registry: typeof import('@/lib/agent-registry')
let hooks: typeof import('@/lib/webhook-service')
const fetchMock = vi.fn()

beforeAll(async () => {
  vi.stubEnv('HOME', home)
  expect(os.homedir()).toBe(home) // never the real registry
  vi.stubGlobal('fetch', fetchMock)
  registry = await import('@/lib/agent-registry')
  hooks = await import('@/lib/webhook-service')
  hooks.createWebhook({ url: 'http://hook.test/x', events: ['agent.created', 'agent.updated', 'agent.deleted'] })
})
afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fs.rmSync(home, { recursive: true, force: true })
})
beforeEach(() => {
  ;(globalThis as any)._webhookSenders?.clear()
  fetchMock.mockReset().mockResolvedValue(new Response('ok'))
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** They go out one at a time */
const flush = () => new Promise(r => setTimeout(r, 20))
const sent = () => fetchMock.mock.calls.map(c => JSON.parse(String(c[1].body)))
const events = () => sent().map(p => p.event)
let n = 0
const make = () => registry.createAgent({ name: `hook-${++n}`, program: 'claude', taskDescription: 't', credential: { kind: 'token', secret: 'vault-entry' } as any })

describe('agent webhooks', () => {
  it('created: id, name and host only', async () => {
    const agent = make()
    await flush()
    expect(sent()).toEqual([{ id: expect.stringMatching(/^evt_/), sequence: 1, event: 'agent.created', timestamp: expect.any(String), agent: { id: agent.id, name: agent.name, hostId: 'test-host' } }])
  })

  it('updated: for a real change, not for run state or for nothing', async () => {
    const agent = make()
    await flush()
    fetchMock.mockClear()
    registry.updateAgent(agent.id, { claudeSessionId: 's1', crashRestarts: ['x'], crashFailedAt: 'x', runtimeMode: 'streaming', runtimeSwitchedAt: 'x' } as any)
    registry.updateAgent(agent.id, { taskDescription: 't', documentation: {} })
    registry.recordLastRuntimes(new Map([[agent.id, 'terminal' as const]]))
    registry.renameAgent(agent.id, agent.name)
    await flush()
    expect(events()).toEqual([])
    registry.updateAgent(agent.id, { taskDescription: 'new' })
    registry.updateAgent(agent.id, { name: `${agent.name}-a` })
    registry.renameAgent(agent.id, `${agent.name}-b`)
    await flush()
    expect(events()).toEqual(['agent.updated', 'agent.updated', 'agent.updated'])
  })

  it('deleted: once, when purging an agent that was deleted before', async () => {
    const agent = make()
    await flush()
    fetchMock.mockClear()
    registry.deleteAgent(agent.id)
    registry.deleteAgent(agent.id, true)
    const other = make()
    registry.deleteAgent(other.id, true)
    await flush()
    expect(events()).toEqual(['agent.deleted', 'agent.created', 'agent.deleted'])
  })

  it('a failing webhook does not fail or delay the change', () => {
    fetchMock.mockReset().mockReturnValue(new Promise(() => {}))
    expect(make().id).toBeTruthy()
    fetchMock.mockReset().mockRejectedValue(new Error('down'))
    expect(make().id).toBeTruthy()
  })
})
