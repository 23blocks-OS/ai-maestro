import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { fsStore } = vi.hoisted(() => ({ fsStore: {} as Record<string, string> }))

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
vi.mock('@/lib/hosts-config', () => ({ getSelfHostId: () => 'self-host', getOrganization: () => 'acme' }))
vi.mock('@/lib/agent-registry', () => ({
  getAgent: (id: string) => (id === 'agent-1' ? { id, name: 'titania' } : id === 'agent-2' ? { id, name: 'oberon' } : id === 'agent-g' ? { id, name: 'ai-maestro', label: 'George', title: 'AI Maestro product owner' } : null),
  getAgentBySession: (name: string) => (name === 'titania' ? { id: 'agent-1', name: 'titania' } : null),
}))

import { pairDevice, listDevices } from '@/services/person-devices-service'
import { getDevice } from '@/lib/person-devices-registry'
import { pushNeedsYou, pushCall, pushMessage, pushUsageLimit, pushApproval, COOLDOWN_MS, agentHeading } from '@/lib/push-expo'

const TOKEN = 'ExponentPushToken[abcdefghijklmnop]'
const P1 = 'f3b1c2d4-0000-4000-8000-000000000001'
const pair = (id: string, extra: Record<string, unknown> = {}) => pairDevice(id, { personId: P1, ...extra })
const ok = (n = 1) => ({ ok: true, json: async () => ({ data: Array.from({ length: n }, (_, i) => ({ status: 'ok', id: `t${i}` })) }) })

beforeEach(() => {
  for (const k of Object.keys(fsStore)) delete fsStore[k]
  ;(globalThis as any)._pushLastSent?.clear()
  ;(globalThis as any)._pushOfflineLogged = false
  const q = (globalThis as any)._pushReceipts
  if (q) { clearTimeout(q.timer); q.timer = null; q.pending.length = 0 }
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-29T20:00:00Z'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('push fields on the paired device', () => {
  it('stores the token and types, and never returns the token', () => {
    const r = pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    expect(r.status).toBe(200)
    expect((r as any).data.device).toMatchObject({ pushEnabled: true, pushTypes: ['needs_you'] })
    expect(JSON.stringify(listDevices())).not.toContain('abcdefghijklmnop')
    expect(getDevice('device-ana-1')!.pushToken).toBe(TOKEN)
  })

  it('a heartbeat without push fields keeps what is stored', () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    pair('device-ana-1')
    expect(getDevice('device-ana-1')).toMatchObject({ pushToken: TOKEN, pushTypes: ['needs_you'] })
  })

  it('null token clears both; empty types clears the token', () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    pair('device-ana-1', { pushToken: null, pushTypes: [] })
    expect(getDevice('device-ana-1')!.pushToken).toBeUndefined()
    expect(getDevice('device-ana-1')!.pushTypes).toBeUndefined()
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    pair('device-ana-1', { pushTypes: [] })
    expect(getDevice('device-ana-1')!.pushToken).toBeUndefined()
  })

  it('refuses a token that is not Expo\'s and unknown types', () => {
    expect(pair('device-ana-1', { pushToken: 'abc' }).status).toBe(400)
    expect(pair('device-ana-1', { pushToken: 42 }).status).toBe(400)
    expect(pair('device-ana-1', { pushTypes: ['spam'] }).status).toBe(400)
    expect(pair('device-ana-1', { pushTypes: 'needs_you' }).status).toBe(400)
  })
})

describe('pushUsageLimit (weekly plan limit)', () => {
  it('pushes at 95% once per account and weekly window, opening the agent', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    const fetchMock = vi.fn(async () => ok())
    vi.stubGlobal('fetch', fetchMock)
    const now = Date.now(), week = now + 3 * 86_400_000
    await pushUsageLimit('agent-1', { percent: 94.9, resetsAt: week }, now)
    expect(fetchMock).not.toHaveBeenCalled()
    await pushUsageLimit('agent-1', { percent: 95, resetsAt: week }, now)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const sent = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(sent[0].title).toBe('titania: weekly limit at 95%')
    expect(sent[0].data).toMatchObject({ type: 'needs_you', agentId: 'agent-1' })
    // the same window again, and another agent on the same account (this host's login): no second push
    await pushUsageLimit('agent-1', { percent: 98, resetsAt: week }, now)
    await pushUsageLimit('agent-2', { percent: 97, resetsAt: week }, now)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // the next week's window alerts again; a window already over never does
    await pushUsageLimit('agent-1', { percent: 96, resetsAt: week + 7 * 86_400_000 }, now)
    await pushUsageLimit('agent-2', { percent: 99, resetsAt: now - 1 }, now)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('pushNeedsYou', () => {
  it('always carries the agent id: found from the session name, or no push at all', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    const fetchMock = vi.fn(async () => ok())
    vi.stubGlobal('fetch', fetchMock)
    await pushNeedsYou(undefined, 'unknown-session')
    expect(fetchMock).not.toHaveBeenCalled()
    await pushNeedsYou(undefined, 'titania')
    const sent = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(sent[0].data).toMatchObject({ type: 'needs_you', agentId: 'agent-1' })
  })

  it('sends a thin message to opted-in devices only', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    pair('device-ana-2', { pushToken: 'ExponentPushToken[zzzzzzzzzzzzzzzz]', pushTypes: ['call'] })
    pair('device-ana-3')
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    await pushNeedsYou('agent-1', 'titania')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://exp.host/--/api/v2/push/send')
    const sent = JSON.parse(init.body)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: TOKEN, title: 'titania needs you', channelId: 'needs_you', interruptionLevel: 'time-sensitive',
      data: { type: 'needs_you', agentId: 'agent-1', hostId: 'self-host' },
    })
  })

  it('does nothing, and makes no request, when no device opted in', async () => {
    pair('device-ana-1')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await pushNeedsYou('agent-1', 'titania')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends once per agent per window', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    await pushNeedsYou('agent-1', 'titania')
    await pushNeedsYou('agent-1', 'titania')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await pushNeedsYou('agent-2', 'oberon')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(COOLDOWN_MS + 1)
    await pushNeedsYou('agent-1', 'titania')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('drops a token Expo says is no longer registered', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [{ status: 'error', details: { error: 'DeviceNotRegistered' } }] }) }))
    await pushNeedsYou('agent-1', 'titania')
    expect(getDevice('device-ana-1')!.pushToken).toBeUndefined()
    // lastSeenAt untouched: clearing a token must not make the device look online
    expect(getDevice('device-ana-1')!.lastSeenAt).toBe('2026-10-29T20:00:00.000Z')
  })

  it('drops a token that the receipt later reports as dead', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { t0: { status: 'error', details: { error: 'DeviceNotRegistered' } } } }) })
    vi.stubGlobal('fetch', fetchMock)
    await pushNeedsYou('agent-1', 'titania')
    await vi.advanceTimersByTimeAsync(15 * 60_000 + 1)
    expect(fetchMock.mock.calls[1][0]).toContain('getReceipts')
    expect(getDevice('device-ana-1')!.pushToken).toBeUndefined()
  })

  it('a host without internet skips quietly: no throw, one log line', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND exp.host')))
    await expect(pushNeedsYou('agent-1', 'titania')).resolves.toBeUndefined()
    vi.advanceTimersByTime(COOLDOWN_MS + 1)
    await pushNeedsYou('agent-1', 'titania')
    expect(log.mock.calls.filter(c => String(c[0]).includes('[Push]'))).toHaveLength(1)
    expect(getDevice('device-ana-1')!.pushToken).toBe(TOKEN)
    log.mockRestore()
  })
})

describe('pushCall', () => {
  const ring = (over: Record<string, unknown> = {}) => ({ callId: 'call-12345678', caller: 'agent:agent-1', callee: `person:${P1}`, expiresAt: '2026-10-29T20:00:30.000Z', ...over })

  it('rings only the callee\'s phones that opted in to call, with a ttl matching the ringing time', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'] })
    pair('device-ana-2', { pushToken: 'ExponentPushToken[zzzzzzzzzzzzzzzz]', pushTypes: ['needs_you'] })
    pairDevice('device-bob-1', { personId: 'f3b1c2d4-0000-4000-8000-000000000002', pushToken: 'ExponentPushToken[bbbbbbbbbbbbbbbb]', pushTypes: ['call'] })
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    await pushCall(ring())
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: TOKEN, title: 'titania is calling', channelId: 'call', ttl: 30, data: { type: 'call', callId: 'call-12345678', hostId: 'self-host', callerAgentId: 'agent-1' } })
  })

  it('does nothing for an agent callee or a call that has already lapsed', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'] })
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    await pushCall(ring({ callee: 'agent:lola' }))
    await pushCall(ring({ expiresAt: '2026-10-29T19:59:59.000Z' }))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('pushMessage', () => {
  it('tells only this person\'s opted-in phones who wrote, with ids and never the text', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['message'] })
    pair('device-ana-2', { pushToken: 'ExponentPushToken[zzzzzzzzzzzzzzzz]', pushTypes: ['call'] })
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    const m = { personId: P1, messageId: 'msg_1_a', agentAddress: 'ai-maestro@acme.aimaestro.local', agentId: 'agent-g', senderName: 'ai-maestro' }
    await pushMessage(m)
    await pushMessage({ ...m, messageId: 'msg_2_b' }) // same agent inside the window: no second buzz
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: TOKEN, title: 'George (AI Maestro product owner) sent you a message', body: 'Open AI Maestro to read it.', channelId: 'message',
      data: { type: 'message', personId: P1, messageId: 'msg_1_a', agentAddress: 'ai-maestro@acme.aimaestro.local', agentId: 'agent-g', hostId: 'self-host' } })
  })
})

describe('how an agent is named in a push', () => {
  it('label, then title in parentheses; the name when there is no label', () => {
    expect(agentHeading({ name: 'ai-maestro', label: 'George', title: 'AI Maestro product owner' })).toBe('George (AI Maestro product owner)')
    expect(agentHeading({ name: 'ai-maestro', label: 'George' })).toBe('George')
    expect(agentHeading({ name: 'titania' })).toBe('titania')
    expect(agentHeading(null)).toBeNull()
  })

  it('a needs-you push reads "George (AI Maestro product owner) needs you"', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['needs_you'] })
    const fetchMock = vi.fn().mockResolvedValue(ok())
    vi.stubGlobal('fetch', fetchMock)
    await pushNeedsYou('agent-g', 'ai-maestro')
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent[0]).toMatchObject({ title: 'George (AI Maestro product owner) needs you', body: 'Open AI Maestro to respond.' })
  })
})

describe('the language of each phone', () => {
  const sentTo = async (send: () => Promise<unknown>) => {
    const f = vi.fn(async (_url: string, o: { body: string }) => ok(JSON.parse(o.body).length))
    vi.stubGlobal('fetch', f)
    await send()
    const sent = JSON.parse((f.mock.calls[0] as unknown as [string, { body: string }])[1].body) as { to: string; title: string; body: string }[]
    return (id: string) => sent.find(m => m.to === `ExponentPushToken[token-of-${id}]`)!
  }
  const phone = (id: string, language?: unknown) => pair(id, { pushToken: `ExponentPushToken[token-of-${id}]`, pushTypes: ['needs_you', 'message', 'call', 'approval'], ...(language !== undefined && { language }) })

  it('is stored, kept by a heartbeat without it, cleared by null, and shown on the device', () => {
    expect(phone('device-ana-1', 'es-CO').status).toBe(200)
    pair('device-ana-1')
    expect((listDevices() as any).data.devices[0].language).toBe('es-CO')
    pair('device-ana-1', { language: null })
    expect(getDevice('device-ana-1')).not.toHaveProperty('language')
  })
  it('refuses what is not a language tag', () => {
    for (const bad of ['', 'español', '../es', 'e', 42, {}, 'es' + '-abcdefgh'.repeat(9)]) expect(phone('device-ana-1', bad).status, String(bad)).toBe(400)
  })

  it('one push, each phone in its own; English without one, in an unknown one and in a draft', async () => {
    phone('device-esp', 'es-CO'); phone('device-none'); phone('device-klingon', 'tlh'); phone('device-jap', 'ja-JP')
    const got = await sentTo(() => pushNeedsYou('agent-1'))
    expect(got('device-esp')).toMatchObject({ title: 'titania requiere su atención', body: 'Abra AI Maestro para responder.', data: { type: 'needs_you', agentId: 'agent-1' } })
    for (const id of ['device-none', 'device-klingon', 'device-jap']) expect(got(id)).toMatchObject({ title: 'titania needs you', body: 'Open AI Maestro to respond.' })
  })
  it('the other notifications too', async () => {
    phone('device-esp', 'es')
    expect((await sentTo(() => pushMessage({ personId: P1, messageId: 'm1', agentAddress: 'a@b', senderName: 'lola' })))('device-esp')).toMatchObject({ title: 'lola le envió un mensaje', body: 'Abra AI Maestro para leerlo.' })
    const call = { callId: 'c1', caller: 'x', callee: `person:${P1}`, expiresAt: new Date(Date.now() + 30_000).toISOString() }
    expect((await sentTo(() => pushCall(call)))('device-esp')).toMatchObject({ title: 'Alguien le está llamando', body: 'Abra AI Maestro para contestar.' })
    const limit = (await sentTo(() => pushUsageLimit('agent-1', { percent: 96.4, resetsAt: Date.now() + 40 * 86_400_000 })))('device-esp')
    expect(limit.title).toBe('titania: límite semanal al 96%')
    expect(limit.body).toMatch(/^Se reinicia el \d+\/12\/2026, /)
  })
  it.each([
    ['agent:bob wants to delete agent:pay roll', 'agent:bob quiere eliminar agent:pay roll'],
    ['message from a@x to b@y', 'a@x quiere enviar un mensaje a b@y'],
    ['raise the permission mode of agent:bob (asked by person:Ana)', 'person:Ana quiere dar más permisos a agent:bob'],
    ['something new', 'something new'],
  ])('an approval: %s', async (what, es) => {
    phone('device-esp', 'es'); phone('device-none')
    const got = await sentTo(() => pushApproval({ personIds: [P1], quarantineId: 'q1', what }))
    expect(got('device-esp')).toMatchObject({ title: 'Se necesita su aprobación', body: `${es}. Abra AI Maestro para responder.` })
    expect(got('device-none')).toMatchObject({ title: 'Approval needed', body: `${what}. Open AI Maestro to answer.` })
  })
})
