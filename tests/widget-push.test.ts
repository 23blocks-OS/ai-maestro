/**
 * Widget push: the phone's sealed widget token is kept with its pairing (never returned), and the host POSTs it
 * to the relay only when counts.needsYou changes, at most once per phone per minute plus one trailing push.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { fsStore, signals } = vi.hoisted(() => ({ fsStore: {} as Record<string, string>, signals: { needsYou: 0 } }))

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
vi.mock('@/services/agent-signals-service', () => ({
  getAgentSignals: async () => ({ data: { counts: { working: 0, needsYou: signals.needsYou } }, status: 200 }),
}))

import { pairDevice } from '@/services/person-devices-service'
import { getDevice } from '@/lib/person-devices-registry'
import { checkWidgets, resetWidgetPush, FLOOR_MS } from '@/lib/widget-push'

const PERSON = 'f3b1c2d4-0000-4000-8000-000000000001'
const URL = 'https://relay.example.com/widget'
const fetchMock = vi.fn()

beforeEach(() => {
  for (const k of Object.keys(fsStore)) delete fsStore[k]
  resetWidgetPush()
  signals.needsYou = 0
  fetchMock.mockReset().mockResolvedValue({ status: 200 })
  vi.stubGlobal('fetch', fetchMock)
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-06T10:00:00Z'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('widget push on the pairing record', () => {
  it('keeps the sealed token, never returns it, and null clears it', () => {
    const r = pairDevice('device-alex-1', { personId: PERSON, widgetPush: { url: URL, token: 'sealed-1' } })
    expect(r.status).toBe(200)
    const d = (r.data as any).device
    expect(d.widgetPushEnabled).toBe(true)
    expect(JSON.stringify(d)).not.toContain('sealed-1')
    expect(getDevice('device-alex-1')!.widgetPush).toEqual({ url: URL, token: 'sealed-1' })
    pairDevice('device-alex-1', { personId: PERSON }) // a heartbeat without the field keeps it
    expect(getDevice('device-alex-1')!.widgetPush?.token).toBe('sealed-1')
    pairDevice('device-alex-1', { personId: PERSON, widgetPush: null })
    expect(getDevice('device-alex-1')!.widgetPush).toBeUndefined()
  })

  it('refuses a malformed widget push', () => {
    for (const bad of [{ url: 'http://relay.example.com', token: 't' }, { url: URL }, { url: URL, token: '' }, 'x', { url: 'nope', token: 't' }]) {
      expect(pairDevice('device-alex-1', { personId: PERSON, widgetPush: bad }).status).toBe(400)
    }
  })
})

describe('pushing to the widgets', () => {
  const pair = () => pairDevice('device-alex-1', { personId: PERSON, widgetPush: { url: URL, token: 'sealed-1' } })

  it('sends only when needsYou changes, with the sealed token as the only content', async () => {
    pair()
    await checkWidgets() // first count: nothing known to have changed
    expect(fetchMock).not.toHaveBeenCalled()
    signals.needsYou = 1
    await checkWidgets()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(URL)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'sealed-1' })
    await checkWidgets() // same count
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('inside the floor, several changes become one trailing push when the floor ends', async () => {
    pair()
    await checkWidgets()
    signals.needsYou = 1
    await checkWidgets()
    signals.needsYou = 2
    await checkWidgets(Date.now() + 1000)
    signals.needsYou = 0
    await checkWidgets(Date.now() + 2000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('a 410 from the relay drops the widget push until the phone pairs again', async () => {
    pair()
    fetchMock.mockResolvedValue({ status: 410 })
    await checkWidgets()
    signals.needsYou = 1
    await checkWidgets()
    await vi.waitFor(() => expect(getDevice('device-alex-1')!.widgetPush).toBeUndefined())
  })

  it('does not count at all when no phone has a widget push', async () => {
    pairDevice('device-alex-1', { personId: PERSON })
    signals.needsYou = 3
    await checkWidgets()
    signals.needsYou = 4
    await checkWidgets()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
