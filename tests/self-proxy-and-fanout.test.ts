/**
 * Same class as the 2026-10-29 incident, found by the audit after it: a host must never forward a
 * request to itself, and a health check must not make the peer ask all of its own peers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const SELF_URL = 'http://100.64.0.1:23000'
const { hibernateAgent, getAgent } = vi.hoisted(() => ({
  hibernateAgent: vi.fn().mockResolvedValue({ data: { ok: true }, status: 200 }),
  getAgent: vi.fn(),
}))
vi.mock('@/services/agents-core-service', () => ({ wakeAgent: vi.fn(), hibernateAgent }))
vi.mock('@/lib/agent-registry', () => ({ getAgent }))
vi.mock('@/lib/hosts-config', () => ({
  // Like the real one: the current hostname, or a URL whose host is one of our IPs
  isSelf: (id: string) => id === 'new-name' || id === SELF_URL,
  // Like the real one (lib/hosts-config.ts), on the isSelf above
  isLocalAgent: (a?: { hostId?: string; hostUrl?: string }) => !a?.hostId || a.hostId === 'new-name' || a.hostUrl === SELF_URL,
  findHostByAnyIdentifier: (u: string) => (u.startsWith('http://100.64.0.2') ? { id: 'mac-mini', url: 'http://100.64.0.2:23000' } : undefined),
}))

const { hibernateAgentRequest } = await import('@/services/agents-wake-service')

beforeEach(() => {
  hibernateAgent.mockClear()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) }))
})
afterEach(() => vi.unstubAllGlobals())

describe('hibernate', () => {
  it('a stale hostId with hostUrl pointing here is local, not a proxy to itself', async () => {
    getAgent.mockReturnValue({ id: 'a1', hostId: 'old-name', hostUrl: SELF_URL })
    await hibernateAgentRequest('a1', {})
    expect(hibernateAgent).toHaveBeenCalledWith('a1', { sessionIndex: 0 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('an agent on another host is still proxied there', async () => {
    getAgent.mockReturnValue({ id: 'a2', hostId: 'mac-mini', hostUrl: 'http://100.64.0.2:23000' })
    await hibernateAgentRequest('a2', {})
    expect(hibernateAgent).not.toHaveBeenCalled()
    expect((fetch as any).mock.calls[0][0]).toContain('http://100.64.0.2:23000/api/agents/a2/hibernate')
  })

  it('an address in the body that is not a configured host is never called', async () => {
    getAgent.mockReturnValue({ id: 'a1', hostId: 'new-name', hostUrl: SELF_URL })
    for (const hostUrl of ['http://169.254.169.254/latest', 'http://127.0.0.1:6379', 'http://evil.example', SELF_URL]) {
      await hibernateAgentRequest('a1', { hostUrl })
    }
    expect(fetch).not.toHaveBeenCalled()
    expect(hibernateAgent).toHaveBeenCalledTimes(4)
  })

  it('a configured host in the body is called at its configured address, not the one in the body', async () => {
    getAgent.mockReturnValue(null)
    await hibernateAgentRequest('a3', { hostUrl: 'http://100.64.0.2:6379/x' })
    expect((fetch as any).mock.calls[0][0]).toBe('http://100.64.0.2:23000/api/agents/a3/hibernate')
  })
})
