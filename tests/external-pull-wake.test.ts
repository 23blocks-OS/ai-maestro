/** F169: a local wake schedules one pull of the agent's outside mail after 5 s; a remote wake is proxied and pulls nothing here */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({ agent: null as any, schedule: vi.fn(), wakeAgent: vi.fn(), fetch: vi.fn() }))
vi.mock('@/lib/agent-registry', () => ({ getAgent: () => m.agent }))
vi.mock('@/services/agents-core-service', () => ({ wakeAgent: m.wakeAgent, hibernateAgent: vi.fn(), switchRuntimeMode: vi.fn(), restartAgentResuming: vi.fn() }))
vi.mock('@/lib/external-pull', () => ({ schedulePullSoon: m.schedule, WAKE_PULL_DELAY_MS: 5000, externalPullStatus: () => ({ providers: [] }), readRegistrations: () => ({ usable: [{ provider: 'alpha.example' }], all: [] }) }))
vi.mock('@/lib/hosts-config', () => ({
  isSelf: (h: string) => h === 'me',
  isLocalAgent: (a: any) => !a?.hostId || a.hostId === 'me',
  findHostByAnyIdentifier: () => null,
}))

import { wakeAgentRequest, fetchExternalMailRequest } from '@/services/agents-wake-service'

beforeEach(() => {
  vi.clearAllMocks()
  m.wakeAgent.mockResolvedValue({ status: 200, data: { woken: true } })
  m.schedule.mockReturnValue(true)
  vi.stubGlobal('fetch', m.fetch)
  m.fetch.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
})

describe('wake and the pull', () => {
  it('a local wake schedules one pull after 5 s', async () => {
    m.agent = { id: 'a1', name: 'a1', hostId: 'me' }
    await wakeAgentRequest('a1', {})
    expect(m.schedule).toHaveBeenCalledTimes(1)
    expect(m.schedule).toHaveBeenCalledWith('a1', 5000)
  })

  it('a failed local wake schedules nothing', async () => {
    m.agent = { id: 'a1', name: 'a1', hostId: 'me' }
    m.wakeAgent.mockResolvedValue({ status: 500, data: {} })
    await wakeAgentRequest('a1', {})
    expect(m.schedule).not.toHaveBeenCalled()
  })

  it('an agent on another host: the wake and the fetch are proxied there, nothing is pulled here', async () => {
    m.agent = { id: 'a2', name: 'a2', hostId: 'other', hostUrl: 'http://10.0.0.9:23000' }
    await wakeAgentRequest('a2', {})
    await fetchExternalMailRequest('a2', { provider: 'alpha.example' })
    expect(m.schedule).not.toHaveBeenCalled()
    expect(m.fetch.mock.calls.map(c => String(c[0]))).toEqual(['http://10.0.0.9:23000/api/agents/a2/wake', 'http://10.0.0.9:23000/api/agents/a2/amp/fetch'])
  })

  it('the fetch route answers 202 at once, 404 for an unknown agent or provider', async () => {
    m.agent = { id: 'a1', name: 'a1' }
    expect(await fetchExternalMailRequest('a1', {})).toEqual({ data: { scheduled: true }, status: 202 })
    expect(m.schedule).toHaveBeenCalledWith('a1', 0, null)
    expect((await fetchExternalMailRequest('a1', { provider: 'nope.example' })).status).toBe(404)
    m.agent = null
    expect((await fetchExternalMailRequest('zz', {})).status).toBe(404)
  })
})
