/**
 * Only an agent with a fast voice (a Jarvis agent with its cerebellum on) calls or is called (2026-11-30). The phone app
 * filters too, but only when it knows the caller; the host refuses first, so no push goes out.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const pushCall = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@/lib/push-expo', () => ({ pushCall }))
vi.mock('@/lib/call-store', () => ({
  createCall: (caller: string, callee: string) => ({ callId: 'c1', caller, callee, state: 'inviting', expiresAt: '2026-12-01T00:00:00Z' }),
  getCall: () => null, listCalls: () => [], applyCallEvent: () => null, isCallId: () => true,
}))
vi.mock('@/lib/policy-check', () => ({
  resolveParty: (r: string) => ({ kind: 'agent', name: r }),
  checkPolicy: () => ({ allowed: true }),
  holdForApproval: (d: unknown) => d,
}))
const agents: Record<string, any> = {
  voice: { id: 'a1', name: 'voice', type: 'jarvis', brain: { cerebellum: 'always' } },
  plain: { id: 'a2', name: 'plain', type: 'simple' },
  off: { id: 'a3', name: 'off', type: 'jarvis', brain: { cerebellum: 'off' } },
}
vi.mock('@/lib/agent-registry', () => ({
  getAgent: (x: string) => agents[x] || Object.values(agents).find(a => a.id === x) || null,
  getAgentByNameAnyHost: (x: string) => agents[x] || null,
}))

import { startCall } from '@/services/calls-service'

beforeEach(() => pushCall.mockClear())

describe('calls only for agents with a fast voice', () => {
  it('an agent with a fast voice may call a person', () => {
    expect(startCall({ caller: 'agent:voice', callee: 'person:p1' }).status).toBe(201)
    expect(pushCall).toHaveBeenCalledTimes(1)
  })

  it('an agent without one is refused, whether it calls or is called, and no push goes out', () => {
    for (const r of [startCall({ caller: 'agent:plain', callee: 'person:p1' }), startCall({ caller: 'person:p1', callee: 'agent:off' })]) {
      expect(r.status).toBe(403)
      expect((r.data as any).message).toMatch(/no fast voice/)
    }
    expect(pushCall).not.toHaveBeenCalled()
  })

  it('an agent this host does not know is left to its own host', () => {
    expect(startCall({ caller: 'agent:elsewhere', callee: 'person:p1' }).status).toBe(201)
  })
})
