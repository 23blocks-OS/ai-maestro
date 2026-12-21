/**
 * F169 4.3: inbox writes never replace a file, on every server path, and deliver() announces nothing for a message
 * that was already there (a pull and a federation push of one message, a route resend).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

describe('writeInboxMessage (real files, temp HOME)', () => {
  let tmpHome: string
  const realHome = process.env.HOME
  let writer: typeof import('@/lib/amp-inbox-writer')
  beforeAll(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'f169-inbox-'))
    process.env.HOME = tmpHome
    vi.resetModules()
    writer = await import('@/lib/amp-inbox-writer')
  })
  afterAll(() => { process.env.HOME = realHome; fs.rmSync(tmpHome, { recursive: true, force: true }) })

  const env = (id: string) => ({ version: 'amp/0.1', id, from: 'bob@contractor.provider.example', to: 'support@acme.provider.example', subject: 's', priority: 'normal', timestamp: '2026-12-13T00:00:00Z' }) as any

  it('writes once; a second write keeps the first file, read state included, and says it existed', async () => {
    const first = await writer.writeInboxMessage(env('msg_1_c1'), { type: 'notification', message: 'one' } as any, 'support', undefined, 'uuid-support')
    expect(first.existed).toBe(false)
    expect(first.path).toBeTruthy()
    // The agent read it
    const read = JSON.parse(fs.readFileSync(first.path!, 'utf8'))
    read.metadata.status = 'read'
    fs.writeFileSync(first.path!, JSON.stringify(read))
    const again = await writer.writeInboxMessage(env('msg_1_c1'), { type: 'notification', message: 'two' } as any, 'support', undefined, 'uuid-support')
    expect(again).toEqual({ path: first.path, existed: true })
    const kept = JSON.parse(fs.readFileSync(first.path!, 'utf8'))
    expect(kept.metadata.status).toBe('read')
    expect(kept.payload.message).toBe('one')
    expect(fs.readdirSync(path.dirname(first.path!)).filter((f) => f.endsWith('.tmp'))).toEqual([])
    // writeToAMPInbox keeps its old contract: a path for a message that is there
    expect(await writer.writeToAMPInbox(env('msg_1_c1'), { type: 'notification', message: 'x' } as any, 'support', undefined, 'uuid-support')).toBe(first.path)
  })

  it('two writers at once: one writes, the other finds it', async () => {
    const r = await Promise.all([1, 2, 3].map((n) => writer.writeInboxMessage(env('msg_1_race'), { type: 'notification', message: `w${n}` } as any, 'support', undefined, 'uuid-support')))
    expect(r.filter((x) => !x.existed).length).toBe(1)
    expect(r.every((x) => x.path === r[0].path)).toBe(true)
  })

  it('a failed write is path null, not existed', async () => {
    const r = await writer.writeInboxMessage(env('../bad'), { type: 'notification', message: 'x' } as any, 'support', undefined, 'uuid-support')
    expect(r).toEqual({ path: null, existed: false })
  })
})

const m = vi.hoisted(() => ({
  existed: false,
  runWakeChain: vi.fn(),
  recordWake: vi.fn(),
  enqueueWake: vi.fn(),
  deliverViaWebSocket: vi.fn(),
  wakeAgent: vi.fn(),
  fetch: vi.fn(),
}))

describe('deliver() and a message already in the inbox', () => {
  beforeAll(() => {
    vi.resetModules()
    vi.doMock('@/lib/agent-registry', () => ({ getAgent: () => ({ id: 'support-id', name: 'support', preferences: { wakeOnMessage: true }, metadata: { amp: { delivery: { webhook_url: 'https://hooks.example/x' } } } }) }))
    vi.doMock('@/lib/agent-runtime', () => ({ getRuntime: () => ({ sessionExists: async () => false }) }))
    vi.doMock('@/lib/streaming-bridge.mjs', () => ({ hasStreamSession: () => false }))
    vi.doMock('@/services/agents-core-service', () => ({ wakeAgent: m.wakeAgent }))
    vi.doMock('@/lib/amp-inbox-writer', () => ({ writeInboxMessage: async () => ({ path: '/tmp/inbox/msg.json', existed: m.existed }) }))
    vi.doMock('@/lib/amp-websocket', () => ({ isAgentConnectedViaWS: () => true, deliverViaWebSocket: m.deliverViaWebSocket }))
    vi.doMock('@/lib/wake-chain', () => ({ runWakeChain: m.runWakeChain, describeWakeResult: () => '' }))
    vi.doMock('@/lib/wake-queue', () => ({ enqueueWake: m.enqueueWake }))
    vi.doMock('@/lib/wake-state', () => ({ recordWake: m.recordWake }))
    vi.stubGlobal('fetch', m.fetch)
  })
  afterAll(() => { vi.unstubAllGlobals(); vi.resetModules() })
  beforeEach(() => {
    vi.clearAllMocks()
    m.runWakeChain.mockResolvedValue({ notified: true, confirmed: false, attempts: [] })
    m.wakeAgent.mockResolvedValue({ status: 200, data: { woken: true } })
    m.fetch.mockResolvedValue(new Response('ok'))
  })

  const input = () => ({
    envelope: { id: 'msg_1_dup', from: 'bob@contractor.provider.example', to: 'support@acme.provider.example' },
    payload: { type: 'notification', message: 'hello' },
    recipientAgentName: 'support', recipientAgentId: 'support-id', senderName: 'bob', subject: 'hi',
  } as any)

  it('announces nothing: no wake, no start, no WebSocket, no webhook, no recordWake, no wake queue', async () => {
    const { deliver } = await import('@/lib/message-delivery')
    m.existed = true
    const r = await deliver(input())
    expect(r).toEqual({ delivered: true, notified: false, existed: true })
    for (const f of [m.runWakeChain, m.recordWake, m.enqueueWake, m.deliverViaWebSocket, m.wakeAgent, m.fetch]) expect(f).not.toHaveBeenCalled()
  })

  it('a new message still runs the whole chain', async () => {
    const { deliver } = await import('@/lib/message-delivery')
    m.existed = false
    const r = await deliver(input())
    expect(r.delivered).toBe(true)
    expect(r.existed).toBeUndefined()
    expect(m.runWakeChain).toHaveBeenCalledTimes(1)
    expect(m.recordWake).toHaveBeenCalledWith('support-id', 'msg_1_dup')
    expect(m.deliverViaWebSocket).toHaveBeenCalledTimes(1)
  })
})
