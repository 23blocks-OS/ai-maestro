import { describe, it, expect, vi, afterEach } from 'vitest'
import { EventEmitter } from 'events'

vi.mock('@/lib/amp-auth', () => ({ validateApiKey: (t: string) => (t === 'good' ? { address: 'bob@acme.example', agent_id: 'b1' } : null) }))
vi.mock('@/lib/amp-relay', () => ({ getPendingMessages: () => ({ count: 0, remaining: 0, messages: [] }), acknowledgeMessage: vi.fn() }))

const socket = () => Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn(), ping: vi.fn() })
const sent = (ws: ReturnType<typeof socket>) => ws.send.mock.calls.map(c => JSON.parse(c[0]))

// AMP 08 Connection Lifecycle and 16.3.1 (protocol#59): 4001 only for a bad key, 1008 for the rest
describe('AMP WebSocket close codes', () => {
  afterEach(() => vi.useRealTimers())

  it('an unsupported first frame gets unknown_message_type and 1008, never 4001', async () => {
    const { handleAMPWebSocket } = await import('@/lib/amp-websocket')
    const ws = socket()
    handleAMPWebSocket(ws as any)
    ws.emit('message', JSON.stringify({ type: 'notify.auth', token: 'amp_live_nk_x' }))
    expect(sent(ws)[0]).toMatchObject({ type: 'error', error: 'unknown_message_type' })
    expect(ws.close).toHaveBeenCalledWith(1008, 'unknown_message_type')
  })

  it('an unknown or missing key gets unauthorized and 4001', async () => {
    const { handleAMPWebSocket } = await import('@/lib/amp-websocket')
    for (const frame of [{ type: 'auth', token: 'bad' }, { type: 'auth' }]) {
      const ws = socket()
      handleAMPWebSocket(ws as any)
      ws.emit('message', JSON.stringify(frame))
      expect(sent(ws)[0]).toMatchObject({ type: 'error', error: 'unauthorized' })
      expect(ws.close).toHaveBeenCalledWith(4001, 'unauthorized')
    }
  })

  it('no first frame in time closes with 1008, not 4001', async () => {
    vi.useFakeTimers()
    const { handleAMPWebSocket } = await import('@/lib/amp-websocket')
    const ws = socket()
    handleAMPWebSocket(ws as any)
    vi.advanceTimersByTime(60_000)
    expect(ws.close).toHaveBeenCalledWith(1008, 'auth_timeout')
  })

  it('a good key is not closed', async () => {
    const { handleAMPWebSocket } = await import('@/lib/amp-websocket')
    const ws = socket()
    handleAMPWebSocket(ws as any)
    ws.emit('message', JSON.stringify({ type: 'auth', token: 'good' }))
    expect(ws.close).not.toHaveBeenCalled()
  })
})
