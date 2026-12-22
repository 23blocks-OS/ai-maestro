import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { fsStore } = vi.hoisted(() => ({ fsStore: {} as Record<string, string> }))

const pushCall = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('@/lib/push-expo', () => ({ pushCall }))

vi.mock('fs', () => ({
  default: {
    existsSync: vi.fn((p: string) => p in fsStore || Object.keys(fsStore).some(k => k.startsWith(p + '/'))),
    mkdirSync: vi.fn(),
    readFileSync: vi.fn((p: string) => { if (p in fsStore) return fsStore[p]; throw new Error('ENOENT') }),
    writeFileSync: vi.fn((p: string, d: string) => { fsStore[p] = d }),
    readdirSync: vi.fn((p: string) => Object.keys(fsStore).filter(k => k.startsWith(p + '/')).map(k => k.slice(p.length + 1))),
    rmSync: vi.fn((p: string) => { delete fsStore[p] }),
  },
}))

import { startCall, startCallFromRequest, sendCallEvent, getCallById, getCalls } from '@/services/calls-service'

const JUAN = 'person:juan-1'
const LOLA = 'agent:lola'
const call = (r: any) => r.data.call
let n = 0
const send = (id: string, type: string, actor: string, deviceId?: string, eventId = `e${++n}`) => sendCallEvent(id, { type, actor, deviceId, eventId })
const begin = (ttlSeconds?: number) => call(startCall({ caller: LOLA, callee: JUAN, ttlSeconds }))

beforeEach(() => {
  pushCall.mockClear()
  for (const k of Object.keys(fsStore)) delete fsStore[k]
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-29T20:00:00Z'))
})
afterEach(() => vi.useRealTimers())

describe('a video call from an agent', () => {
  const host = (caps: Record<string, { can: boolean; why: string }>) => async (name: string) => caps[name] || { can: true, why: 'yes' }

  it('rings as video only when this host can open the room and give the agent a voice', async () => {
    const ok = await startCallFromRequest({ caller: LOLA, callee: JUAN, video: true }, host({}))
    expect([call(ok).video, (ok.data as any).videoRefused]).toEqual([true, undefined])

    const noRoom = await startCallFromRequest({ caller: LOLA, callee: JUAN, video: true }, host({ publicMeetings: { can: false, why: 'no MEETING_CODE in the vault' } }))
    expect(noRoom.status).toBe(201)
    expect(call(noRoom).video).toBeFalsy()
    expect((noRoom.data as any).videoRefused).toBe('publicMeetings: no MEETING_CODE in the vault')

    const noVoice = await startCallFromRequest({ caller: LOLA, callee: JUAN, video: true }, host({ agentVoice: { can: false, why: 'no voice' } }))
    expect([!!call(noVoice).video, (noVoice.data as any).videoRefused]).toEqual([false, 'agentVoice: no voice'])
  })

  it('does not ask the host for a voice call or a call a person starts', async () => {
    const can = vi.fn()
    await startCallFromRequest({ caller: LOLA, callee: JUAN }, can)
    await startCallFromRequest({ caller: JUAN, callee: LOLA, video: true }, can)
    expect(can).not.toHaveBeenCalled()
  })
})

describe('starting a call', () => {
  it('creates an inviting call that expires', () => {
    const r = startCall({ caller: LOLA, callee: JUAN })
    expect(r.status).toBe(201)
    expect(call(r)).toMatchObject({ caller: LOLA, callee: JUAN, state: 'inviting', expiresAt: '2026-10-29T20:01:15.000Z' })
    expect(getCallById(call(r).callId).status).toBe(200)
    expect((getCalls().data as any).calls).toHaveLength(1)
  })

  it('refuses missing, unsafe or equal parties and a silly ttl', () => {
    expect(startCall({ callee: JUAN }).status).toBe(400)
    expect(startCall({ caller: LOLA }).status).toBe(400)
    expect(startCall({ caller: '../x', callee: JUAN }).status).toBe(400)
    expect(startCall({ caller: LOLA, callee: LOLA }).status).toBe(400)
    expect(startCall({ caller: LOLA, callee: JUAN, ttlSeconds: 0 }).status).toBe(400)
    expect(startCall({ caller: LOLA, callee: JUAN, ttlSeconds: 9999 }).status).toBe(400)
    expect((getCalls().data as any).calls).toEqual([])
  })

  it('an unknown or hostile id is 404 or 400, never a throw', () => {
    expect(getCallById('12345678-aaaa').status).toBe(404)
    expect(getCallById('../../etc/passwd').status).toBe(404)
    expect(sendCallEvent('../../etc/passwd', { type: 'rtc:end', actor: JUAN, eventId: 'x' }).status).toBe(400)
  })
})

describe('a call through its events', () => {
  it('rings, is answered, connects and ends', () => {
    const { callId } = begin()
    expect(call(send(callId, 'rtc:ringing', JUAN)).state).toBe('ringing')
    expect(call(send(callId, 'rtc:accept', JUAN, 'iphone')).state).toBe('accepted')
    expect(call(send(callId, 'rtc:connected', JUAN, 'iphone')).state).toBe('connected')
    expect(call(send(callId, 'rtc:end', LOLA)).state).toBe('ended')
    expect(call(getCallById(callId)).state).toBe('ended')
  })

  it('two phones answer together: the first wins, the second is refused with 409', () => {
    const { callId } = begin()
    expect(send(callId, 'rtc:accept', JUAN, 'iphone').status).toBe(200)
    const second = send(callId, 'rtc:accept', JUAN, 'ipad')
    expect(second.status).toBe(409)
    expect(call(getCallById(callId)).acceptedBy).toBe('iphone')
    expect(send(callId, 'rtc:connected', JUAN, 'ipad').status).toBe(409)
  })

  it('repeating an event id is safe', () => {
    const { callId } = begin()
    send(callId, 'rtc:ringing', JUAN, undefined, 'same')
    const again = send(callId, 'rtc:ringing', JUAN, undefined, 'same')
    expect(again.status).toBe(200)
    expect((again.data as any).duplicate).toBe(true)
  })

  it('refuses an outsider with 403 and a bad event with 400', () => {
    const { callId } = begin()
    expect(send(callId, 'rtc:accept', 'person:mallory', 'x').status).toBe(403)
    expect(send(callId, 'rtc:accept', JUAN).status).toBe(400)
    expect(sendCallEvent(callId, { type: 'rtc:bogus', actor: JUAN, eventId: 'z' }).status).toBe(400)
    expect(sendCallEvent(callId, { type: 'rtc:invite', actor: LOLA, eventId: 'z' }).status).toBe(400)
    expect(sendCallEvent(callId, { type: 'rtc:end', actor: JUAN }).status).toBe(400)
    expect(call(getCallById(callId)).state).toBe('inviting')
  })
})

describe('time running out', () => {
  it('a late answer is 410 and the call is recorded as timed out', () => {
    const { callId } = begin(10)
    vi.advanceTimersByTime(10_000)
    const late = send(callId, 'rtc:accept', JUAN, 'iphone')
    expect(late.status).toBe(410)
    expect(call(getCallById(callId)).state).toBe('timed_out')
  })

  it('an answered call whose media never comes up times out', () => {
    const { callId } = begin()
    send(callId, 'rtc:accept', JUAN, 'iphone')
    vi.advanceTimersByTime(15_000)
    expect(call(getCallById(callId)).state).toBe('timed_out')
    expect(send(callId, 'rtc:connected', JUAN, 'iphone').status).toBe(410)
  })
})

describe('ringing the phone and finding your calls', () => {
  it('starting a call pushes it, and a failed push does not fail the call', async () => {
    const r = startCall({ caller: LOLA, callee: JUAN })
    expect(r.status).toBe(201)
    expect(pushCall).toHaveBeenCalledWith(expect.objectContaining({ callId: call(r).callId, callee: JUAN }))
    pushCall.mockRejectedValueOnce(new Error('boom'))
    expect(startCall({ caller: LOLA, callee: JUAN }).status).toBe(201)
  })

  it('does not push a refused call', () => {
    startCall({ caller: LOLA, callee: LOLA })
    expect(pushCall).not.toHaveBeenCalled()
  })

  it('filters by callee and by live calls', () => {
    const live = begin()
    const over = begin()
    send(over.callId, 'rtc:reject', JUAN)
    call(startCall({ caller: JUAN, callee: LOLA }))
    expect((getCalls({ callee: JUAN }).data as any).calls).toHaveLength(2)
    expect((getCalls({ callee: JUAN, active: true }).data as any).calls.map((c: any) => c.callId)).toEqual([live.callId])
    expect((getCalls({ caller: JUAN }).data as any).calls).toHaveLength(1)
  })
})

describe('an agent on another machine', () => {
  const as = (agentId: string) => ({ kind: 'agent' as const, agentId, via: 'key' as const, mode: 'session' as const })

  it('calls, reads and hangs up only as itself', async () => {
    const free = async () => ({ can: true, why: 'yes' })
    expect((await startCallFromRequest({ caller: LOLA, callee: JUAN }, free, as('other'))).status).toBe(403)
    expect((await startCallFromRequest({ caller: JUAN, callee: LOLA }, free, as('lola'))).status).toBe(403)
    const id = call(await startCallFromRequest({ caller: LOLA, callee: JUAN }, free, as('lola'))).callId
    expect(getCallById(id, as('lola')).status).toBe(200)
    expect(getCallById(id, as('other')).status).toBe(404)
    expect(sendCallEvent(id, { type: 'rtc:accept', actor: JUAN, eventId: 'x1' }, as('lola')).status).toBe(403)
    expect(sendCallEvent(id, { type: 'rtc:cancel', actor: LOLA, eventId: 'x2' }, as('lola')).status).toBe(200)
  })
})
