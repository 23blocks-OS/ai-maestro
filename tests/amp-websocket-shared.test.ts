import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'

vi.mock('@/lib/amp-auth', () => ({ validateApiKey: () => ({ address: 'bob@acme.example', agent_id: 'b1' }) }))
vi.mock('@/lib/amp-relay', () => ({ getPendingMessages: () => ({ count: 0, remaining: 0, messages: [] }), acknowledgeMessage: vi.fn() }))

// server.mjs and the Next bundle each load their own copy of the module
it('a message delivered by one copy reaches a socket that connected to the other', async () => {
  const serverCopy = await import('@/lib/amp-websocket')
  vi.resetModules()
  const nextCopy = await import('@/lib/amp-websocket')
  expect(nextCopy.handleAMPWebSocket).not.toBe(serverCopy.handleAMPWebSocket)

  const ws = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn(), close: vi.fn(), ping: vi.fn() })
  serverCopy.handleAMPWebSocket(ws as any)
  ws.emit('message', JSON.stringify({ type: 'auth', token: 'k' }))
  expect(nextCopy.deliverViaWebSocket('bob@acme.example', { id: 'm1' } as any, {} as any)).toBe(true)
  expect(JSON.parse(ws.send.mock.lastCall![0])).toMatchObject({ type: 'message', envelope: { id: 'm1' } })
  ws.emit('close')
  expect(nextCopy.isAgentConnectedViaWS('bob@acme.example')).toBe(false)
})
