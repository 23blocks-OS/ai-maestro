import { describe, it, expect, vi, beforeEach } from 'vitest'

const unified = vi.fn()
const activity = vi.fn()
const snapshots = vi.fn()
const events = vi.fn()
vi.mock('@/services/agents-core-service', () => ({ getUnifiedAgents: (...a: unknown[]) => unified(...a) }))
vi.mock('@/services/sessions-service', () => ({ getActivity: (...a: unknown[]) => activity(...a) }))
vi.mock('@/services/status-snapshots-service', () => ({ getSnapshots: (...a: unknown[]) => snapshots(...a) }))
vi.mock('@/services/world-events-service', () => ({ getWorldEvents: (...a: unknown[]) => events(...a) }))
vi.mock('@/lib/hosts-config', () => ({ getSelfHostId: () => 'here' }))

import { getAgentSignals, limited } from '@/services/agent-signals-service'

const run = { lifecycle: 'running' as const }
const host = (id: string, success = true, agentCount = 1) => ({ host: { id, name: id, url: '', isSelf: id === 'here' }, success, agentCount })

beforeEach(() => {
  delete (globalThis as { _agentSignals?: unknown })._agentSignals
  snapshots.mockReturnValue({})
  events.mockResolvedValue({ data: { events: [{ id: 'm1', ts: 5, toAgentId: 'a1', from: 'x' }], now: 0, hosts: 1 }, status: 200 })
})

describe('agent signals', () => {
  it('gives each online agent the dashboard presence, with counts, names and hosts', async () => {
    unified.mockResolvedValue({ status: 200, data: {
      agents: [
        { agent: { id: 'a1', name: 'alex', ...run }, sourceHost: { id: 'here' } },
        { agent: { id: 'a2', name: 'blair', ...run }, sourceHost: { id: 'there' } },
        { agent: { id: 'a3', name: 'casey', ...run }, sourceHost: { id: 'here' } },
        { agent: { id: 'a4', name: 'drew', lifecycle: 'hibernated' }, sourceHost: { id: 'here' } },
      ],
      hosts: [host('here'), host('there')],
    } })
    activity.mockResolvedValue({
      alex: { status: 'active' },
      'blair@there': { status: 'waiting', hookStatus: 'permission_request' },
      casey: { status: 'idle' },
    })
    const { data } = await getAgentSignals(100_000)
    expect(data.counts).toEqual({ working: 1, needsYou: 1 })
    expect(data.agents.map(a => [a.name, a.hostId, a.presence])).toEqual([
      ['alex', 'here', 'working'], ['blair', 'there', 'needs-you'], ['casey', 'here', 'ready'],
    ])
    expect(data.events).toEqual([{ id: 'm1', agentId: 'a1', at: 5 }])
  })

  it('lists a host that had agents as down after 45 s without an answer', async () => {
    activity.mockResolvedValue({})
    unified.mockResolvedValue({ status: 200, data: { agents: [], hosts: [host('here'), host('there')] } })
    await getAgentSignals(0)
    unified.mockResolvedValue({ status: 200, data: { agents: [], hosts: [host('here'), host('there', false, 0)] } })
    expect((await getAgentSignals(30_000)).data.hostsDown).toEqual([])
    expect((await getAgentSignals(60_000)).data.hostsDown).toEqual([]) // not 45 s yet since the failure at 30 s
    expect((await getAgentSignals(80_000)).data.hostsDown).toEqual([{ id: 'there', since: 30_000 }])
  })

  it('answers when a source never settles', async () => {
    await expect(limited(new Promise(() => {}), 20)).rejects.toThrow('no answer in 20 ms')
  })
})
