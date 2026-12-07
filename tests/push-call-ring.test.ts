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

import { pairDevice, listDevices, parseRing } from '@/services/person-devices-service'
import { getDevice } from '@/lib/person-devices-registry'
import { pushCall } from '@/lib/push-expo'

// F033: how a call rings a phone. apns-voip goes to the ring relay (iOS CallKit), expo-data is a data-only push the
// app turns into its own ringing notification, and a phone without either keeps the Expo alert.
const TOKEN = 'ExponentPushToken[abcdefghijklmnop]'
const P1 = 'f3b1c2d4-0000-4000-8000-000000000001'
const RELAY = 'https://ring.example.com/ring'
const SEALED = 'sealed-ring-token-123'
const voip = { kind: 'apns-voip', url: RELAY, ring: SEALED }
const pair = (id: string, extra: Record<string, unknown> = {}) => pairDevice(id, { personId: P1, ...extra })
const ok = { ok: true, status: 200, json: async () => ({ data: [{ status: 'ok', id: 't0' }] }) }
const call = (over: Record<string, unknown> = {}) => ({ callId: 'call-12345678', caller: 'agent:agent-1', callee: `person:${P1}`, expiresAt: '2026-10-29T20:00:30.000Z', ...over })
/** fetch: the relay answers `relay` (a status, or throws when null), Expo answers ok */
const net = (relay: number | null) => vi.fn(async (url: string) => {
  if (url === RELAY) { if (relay === null) throw new Error('offline'); return { ok: relay === 200, status: relay, json: async () => ({}) } }
  return ok
})
const bodies = (f: ReturnType<typeof vi.fn>, url: string) => f.mock.calls.filter(c => c[0] === url).map(c => JSON.parse(c[1].body))
const EXPO = 'https://exp.host/--/api/v2/push/send'

beforeEach(() => {
  for (const k of Object.keys(fsStore)) delete fsStore[k]
  ;(globalThis as any)._pushLastSent?.clear()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-29T20:00:00Z'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the ring field on a paired device', () => {
  it('stores it, never returns the sealed token, keeps it on a heartbeat and clears it with null', () => {
    const r = pair('device-ana-1', { ring: voip }) as any
    expect(r.data.device.ringKind).toBe('apns-voip')
    expect(JSON.stringify(listDevices())).not.toContain(SEALED)
    pair('device-ana-1')
    expect(getDevice('device-ana-1')!.ring).toEqual(voip)
    pair('device-ana-1', { ring: null })
    expect(getDevice('device-ana-1')!.ring).toBeUndefined()
  })

  it('refuses a malformed ring, and a relay that is not https', () => {
    expect(parseRing({ kind: 'expo-data' })).toEqual({ kind: 'expo-data' })
    expect(parseRing({ ...voip, url: 'http://ring.example.com/ring' })).toBeUndefined()
    expect(parseRing({ kind: 'apns-voip', url: RELAY })).toBeUndefined()
    expect(parseRing({ kind: 'sms' })).toBeUndefined()
    expect(parseRing('apns-voip')).toBeUndefined()
    expect(pair('device-ana-1', { ring: { kind: 'apns-voip', url: 'not a url', ring: 'x' } }).status).toBe(400)
  })
})

describe('pushCall rings by the phone\'s ring kind', () => {
  it('apns-voip: posts the five allowed fields to the relay and sends no Expo alert on 200', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'], ring: voip })
    const f = net(200); vi.stubGlobal('fetch', f)
    await pushCall(call({ video: true }))
    expect(bodies(f, RELAY)).toEqual([{ ring: SEALED, call: { id: 'call-12345678', from: 'titania', agentId: 'agent-1', video: true, expiresAt: '2026-10-29T20:00:30.000Z' } }])
    expect(bodies(f, EXPO)).toEqual([])
  })

  it('apns-voip 410: drops the ring and falls back to the alert for this call', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'], ring: voip })
    const f = net(410); vi.stubGlobal('fetch', f)
    await pushCall(call())
    expect(getDevice('device-ana-1')!.ring).toBeUndefined()
    expect(bodies(f, EXPO)[0][0]).toMatchObject({ to: TOKEN, title: 'titania is calling' })
  })

  it.each([400, 502, null])('apns-voip %s: keeps the ring and falls back to the Expo alert', async (status) => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'], ring: voip })
    const f = net(status); vi.stubGlobal('fetch', f)
    await pushCall(call())
    expect(getDevice('device-ana-1')!.ring).toEqual(voip)
    expect(bodies(f, EXPO)).toHaveLength(1)
  })

  it('apns-voip without a push token still rings through the relay', async () => {
    pair('device-ana-1', { ring: voip })
    const f = net(200); vi.stubGlobal('fetch', f)
    await pushCall(call())
    expect(bodies(f, RELAY)).toHaveLength(1)
  })

  it('expo-data: a data-only push, high priority, no title, body or sound', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'], ring: { kind: 'expo-data' } })
    const f = net(200); vi.stubGlobal('fetch', f)
    await pushCall(call())
    const [msg] = bodies(f, EXPO)[0]
    expect(msg).toEqual({ to: TOKEN, priority: 'high', ttl: 30, data: { type: 'call', callId: 'call-12345678', callerAgentId: 'agent-1', from: 'titania', video: false, expiresAt: '2026-10-29T20:00:30.000Z', hostId: 'self-host' } })
  })

  it('no ring: the Expo alert as before; one ring per callee in the throttle window', async () => {
    pair('device-ana-1', { pushToken: TOKEN, pushTypes: ['call'] })
    const f = net(200); vi.stubGlobal('fetch', f)
    await pushCall(call())
    await pushCall(call({ callId: 'call-87654321' }))
    expect(bodies(f, EXPO)).toHaveLength(1)
    expect(bodies(f, EXPO)[0][0]).toMatchObject({ title: 'titania is calling', sound: 'default' })
  })

  it('never logs the sealed token', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    pair('device-ana-1', { ring: voip })
    vi.stubGlobal('fetch', net(410))
    await pushCall(call())
    expect(JSON.stringify(log.mock.calls)).not.toContain(SEALED)
    log.mockRestore()
  })
})
