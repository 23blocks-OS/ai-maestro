/**
 * F033: a person calling a fast-voice agent on this host gets an accepted call at once (the agent answers through the
 * call store, like any answer), so the phone's voice turns can name its callId. No push: the callee is an agent.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-agentanswers-'))
vi.spyOn(os, 'homedir').mockReturnValue(home)
const pushCall = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@/lib/push-expo', () => ({ pushCall }))
vi.mock('@/lib/policy-check', () => ({
  resolveParty: (r: string) => ({ kind: 'agent', name: r }),
  checkPolicy: () => ({ allowed: true }),
  holdForApproval: (d: unknown) => d,
}))
vi.mock('@/lib/hosts-config', () => ({ isSelf: (id: string) => id === 'self-host' }))
const agents: Record<string, any> = {
  voice: { id: 'a1', name: 'voice', type: 'jarvis', brain: { cerebellum: 'always' } },
  away: { id: 'a4', name: 'away', type: 'jarvis', brain: { cerebellum: 'always' }, hostId: 'other-host' },
}
vi.mock('@/lib/agent-registry', () => ({
  getAgent: (x: string) => agents[x] || Object.values(agents).find(a => a.id === x) || null,
  getAgentByNameAnyHost: (x: string) => agents[x] || null,
}))

const { startCall, startCallFromRequest } = await import('@/services/calls-service')
const { getCall, callTurnRefusal } = await import('@/lib/call-store')
const P = 'f3b1c2d4-0000-4000-8000-000000000001'

beforeEach(() => { pushCall.mockClear(); fs.rmSync(path.join(home, '.aimaestro'), { recursive: true, force: true }) })

describe('a fast-voice agent answers a person\'s call at once', () => {
  it('returns the call answered and connected by the agent, stores it so, rings nothing, and voice turns on it pass', () => {
    const r = startCall({ caller: `person:${P}`, callee: 'agent:voice' }) as any
    expect(r.status).toBe(201)
    expect(r.data.call).toMatchObject({ state: 'connected', acceptedBy: 'agent:a1' })
    expect(getCall(r.data.call.callId)).toMatchObject({ state: 'connected' })
    expect(pushCall).not.toHaveBeenCalled()
    expect(callTurnRefusal(r.data.call.callId, agents.voice, P)).toBeNull()
  })

  it('is still live minutes into the conversation (it timed out 15 s after the answer, 2026-12-02)', () => {
    const r = startCall({ caller: `person:${P}`, callee: 'agent:voice' }) as any
    const later = Date.now() + 5 * 60_000
    expect(getCall(r.data.call.callId, later)).toMatchObject({ state: 'connected' })
    expect(callTurnRefusal(r.data.call.callId, agents.voice, P, later)).toBeNull()
  })

  it('leaves an agent of another host to that host, and a call from an agent rings the person as before', () => {
    expect((startCall({ caller: `person:${P}`, callee: 'agent:away' }) as any).data.call.state).toBe('inviting')
    const out = startCall({ caller: 'agent:voice', callee: `person:${P}` }) as any
    expect(out.data.call.state).toBe('inviting')
    expect(pushCall).toHaveBeenCalledTimes(2)
  })
})

describe('a fast-voice agent on a host that cannot run its speaking side (F109)', () => {
  const host = (speakingSide: { can: boolean; why: string }) => vi.fn(async (name: string) => name === 'speakingSide' ? speakingSide : { can: true, why: 'yes' })

  it('the call still starts and says why the voice will be slow', async () => {
    const can = host({ can: false, why: 'the Jarvis module is not installed' })
    const r = await startCallFromRequest({ caller: `person:${P}`, callee: 'agent:voice' }, can) as any
    expect(r.status).toBe(201)
    expect(r.data.slowVoice).toBe('speakingSide: the Jarvis module is not installed')
  })

  it('says nothing when the host can, and does not ask for an agent of another host', async () => {
    const ok = await startCallFromRequest({ caller: `person:${P}`, callee: 'agent:voice' }, host({ can: true, why: 'yes' })) as any
    expect(ok.data.slowVoice).toBeUndefined()
    const can = host({ can: false, why: 'no' })
    const away = await startCallFromRequest({ caller: `person:${P}`, callee: 'agent:away' }, can) as any
    expect(away.data.slowVoice).toBeUndefined()
    expect(can).not.toHaveBeenCalled()
  })
})
