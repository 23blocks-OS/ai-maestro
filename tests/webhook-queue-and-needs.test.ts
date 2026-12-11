/** Events for a platform that runs AI Maestro (F153, docs/design/webhook-events.md): the queue, and who needs a person */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'

const { feed } = vi.hoisted(() => ({ feed: { agents: [] as any[], activity: {} as Record<string, any>, entries: [] as any[], broken: false } }))
vi.mock('@/services/agents-core-service', () => ({ listAgents: async () => (feed.broken ? { error: 'x', status: 500 } : { data: { agents: feed.agents }, status: 200 }) }))
vi.mock('@/services/sessions-service', () => ({ getActivity: async () => feed.activity }))
vi.mock('@/lib/policy-approvals', () => ({ readQuarantine: () => { if (feed.broken) throw new Error('unreadable'); return { entries: feed.entries } } }))
vi.mock('@/lib/agent-registry', () => ({ getAgent: (id: string) => feed.agents.find(a => a.id === id) ?? null }))
vi.mock('@/lib/hosts-config', () => ({ getSelfHostId: () => 'acme-host' }))

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'webhook-q-'))
let hooks: typeof import('@/lib/webhook-service')
let queue: typeof import('@/lib/webhook-queue')
let needs: typeof import('@/lib/webhook-needs')
let server: http.Server, url: string
let got: Array<{ headers: http.IncomingHttpHeaders; body: string; json: any }> = []
let answer: () => number = () => 200

beforeAll(async () => {
  vi.stubEnv('HOME', home)
  expect(os.homedir()).toBe(home) // never the real files
  hooks = await import('@/lib/webhook-service')
  queue = await import('@/lib/webhook-queue')
  needs = await import('@/lib/webhook-needs')
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c }).on('end', () => {
      got.push({ headers: req.headers, body, json: JSON.parse(body) })
      const status = answer()
      res.writeHead(status, status === 302 ? { location: `${url}/elsewhere` } : {}).end()
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => { server.close(); vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }) })
beforeEach(() => {
  for (const s of (globalThis as any)._webhookSenders?.values() ?? []) clearTimeout(s.timer)
  ;(globalThis as any)._webhookSenders?.clear()
  fs.rmSync(path.join(home, '.aimaestro'), { recursive: true, force: true })
  got = []; answer = () => 200
  Object.assign(feed, { agents: [], activity: {}, entries: [], broken: false })
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const ALL = ['agent.needs_you.started', 'agent.needs_you.ended', 'person.message.received', 'agent.created'] as const
const subscribe = (events: readonly string[] = ALL) => hooks.createWebhook({ url, events: [...events] as any })
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 10)); expect(ok()).toBe(true) }
const quiet = () => new Promise(r => setTimeout(r, 80))
const created = (n: number | string) => hooks.emitAgentEvent('agent.created', `a${n}`, `agent-${n}`, 'acme-host')
/** The next try now, instead of in 30 seconds */
const retryNow = (id: string) => { const s = (globalThis as any)._webhookSenders.get(id); clearTimeout(s.timer); s.timer = null; hooks.sendAllQueued() }

describe('the queue of a webhook', () => {
  it('sends in order, numbered, signed over the exact body', async () => {
    const w = subscribe()
    for (const n of [1, 2, 3]) void created(n)
    await until(() => got.length === 3)
    expect(got.map(g => [g.json.sequence, g.json.agent.id])).toEqual([[1, 'a1'], [2, 'a2'], [3, 'a3']])
    expect(new Set(got.map(g => g.json.id)).size).toBe(3)
    expect(got[0].headers['x-webhook-signature']).toBe(crypto.createHmac('sha256', w.secret).update(got[0].body).digest('hex'))
    await until(() => queue.pendingCount(w.id) === 0)
  })

  it.each([500, 503, 408, 429])('%i: kept, the rest waits behind it, then all of it, the same bodies in the same order', async status => {
    const w = subscribe()
    answer = () => status
    void created(1); void created(2)
    await until(() => got.length === 1 && !!(globalThis as any)._webhookSenders.get(w.id).timer)
    await quiet()
    expect(got.length).toBe(1)
    expect(queue.pendingCount(w.id)).toBe(2)
    answer = () => 200
    retryNow(w.id)
    await until(() => got.length === 3)
    expect(got[1].body).toBe(got[0].body)
    expect(got[2].json.agent.id).toBe('a2')
    expect(hooks.getWebhook(w.id)!.lastDeliveryStatus).toBe('success')
  })

  it.each([400, 404, 302])('%i: dropped, and the next one goes out; a redirect is not followed', async status => {
    const w = subscribe()
    answer = () => (got.length === 1 ? status : 200)
    void created(1); void created(2)
    await until(() => got.length === 2 && queue.pendingCount(w.id) === 0)
    expect(got.map(g => g.json.agent.id)).toEqual(['a1', 'a2'])
  })

  it('tries again after 30 seconds, 2 minutes, then every 10 minutes', async () => {
    vi.useFakeTimers()
    const at: number[] = []
    queue.enqueue('w', sequence => ({ sequence, timestamp: new Date().toISOString() }))
    void queue.sendQueued('w', async () => { at.push(Date.now()); return 'retry' })
    await vi.advanceTimersByTimeAsync(23 * 60_000)
    expect(at.map(t => (t - at[0]) / 1000)).toEqual([0, 30, 150, 750, 1350])
  })

  it('gives up on an event after a day, and on one that cannot be read', async () => {
    const send = vi.fn(async () => 'sent' as const)
    queue.enqueue('w', () => ({ timestamp: new Date(Date.now() - queue.MAX_AGE_MS - 1000).toISOString() }))
    queue.enqueue('w', () => 'no timestamp')
    queue.enqueue('w', () => ({ n: 3, timestamp: new Date().toISOString() }))
    await queue.sendQueued('w', send)
    expect(send.mock.calls.map(c => JSON.parse((c as any)[1]).n)).toEqual([3])
    expect(queue.pendingCount('w')).toBe(0)
  })

  it('a restart sends what was waiting and goes on counting', async () => {
    const w = subscribe()
    answer = () => 503
    void created(1)
    await until(() => got.length === 1)
    ;(globalThis as any)._webhookSenders.clear() // a new process
    answer = () => 200
    hooks.sendAllQueued()
    await until(() => got.length === 2 && queue.pendingCount(w.id) === 0)
    void created(2)
    await until(() => got.length === 3)
    expect(got.map(g => g.json.sequence)).toEqual([1, 1, 2])
  })

  it('holds 1,000: the oldest go, and the numbers show it', () => {
    for (let i = 0; i < queue.MAX_QUEUED + 3; i++) queue.enqueue('w', sequence => ({ sequence }))
    expect(queue.pendingCount('w')).toBe(queue.MAX_QUEUED)
    const first = fs.readdirSync(path.join(home, '.aimaestro', 'webhook-queue', 'w')).sort()[0]
    expect(parseInt(first, 10)).toBe(4)
  })

  it('deleting a webhook drops its queue; one that is down does not hold up another', async () => {
    const w = subscribe()
    hooks.createWebhook({ url: 'http://127.0.0.1:1/', events: ['agent.created'] })
    void created(1)
    await until(() => got.length === 1)
    answer = () => 503
    void created(2)
    await until(() => got.length === 2)
    hooks.deleteWebhook(w.id)
    expect(queue.pendingCount(w.id)).toBe(0)
    await quiet()
    expect(fs.existsSync(path.join(home, '.aimaestro', 'webhook-queue', w.id))).toBe(false)
  })
})

describe('needs you', () => {
  const agent = { id: 'a1', name: 'bookkeeper', lifecycle: 'running' }
  const waits = { status: 'waiting', hookStatus: 'permission_request' }
  const check = (uptime = 999) => needs.checkNeeds(Date.now(), uptime)
  const events = () => got.map(g => g.json.event.replace('agent.needs_you.', ''))

  it('one start and one end per wait, with the same id and nothing about why', async () => {
    subscribe()
    feed.agents = [agent]
    await check()
    feed.activity = { bookkeeper: { ...waits, toolName: 'Bash', message: 'rm -rf secret' } }
    await check(); await check()
    await until(() => got.length === 1)
    feed.activity = { bookkeeper: { status: 'active', hookStatus: 'active' } }
    await check(); await check()
    await until(() => got.length === 2)
    expect(events()).toEqual(['started', 'ended'])
    expect(got[0].json).toEqual({
      id: expect.any(String), sequence: 1, event: 'agent.needs_you.started', timestamp: expect.any(String),
      agent: { id: 'a1', name: 'bookkeeper', hostId: 'acme-host' }, need: { id: expect.stringMatching(/^need_/), kind: 'agent' },
    })
    expect(got[1].json.need).toEqual(got[0].json.need)
  })

  it('ends when the agent sleeps or is deleted; holding for the next task is not a need', async () => {
    subscribe()
    feed.agents = [agent, { ...agent, id: 'a2', name: 'two' }, { ...agent, id: 'a3', name: 'idle' }]
    feed.activity = { bookkeeper: waits, two: waits, idle: { status: 'idle', hookStatus: 'waiting_for_input', notificationType: 'idle_prompt' } }
    await check()
    feed.agents = [{ ...agent, lifecycle: 'hibernated' }]
    await check()
    await until(() => got.length === 4)
    expect(events()).toEqual(['started', 'started', 'ended', 'ended'])
  })

  it('right after a start, and when the list cannot be read, nothing ends; a restart repeats nothing', async () => {
    subscribe()
    feed.agents = [agent]
    feed.activity = { bookkeeper: waits }
    await check()
    await until(() => got.length === 1)
    vi.resetModules()
    const { checkNeeds } = await import('@/lib/webhook-needs')
    await checkNeeds(Date.now(), 5)
    feed.activity = {}
    await checkNeeds(Date.now(), 5)
    feed.broken = true
    await checkNeeds(Date.now(), 999)
    await quiet()
    expect(events()).toEqual(['started'])
    feed.broken = false
    await checkNeeds(Date.now(), 999)
    await until(() => got.length === 2)
    expect(got[1].json.need.id).toBe(got[0].json.need.id)
  })

  it('an approval: its quarantine id, how it ended, and only if a person can answer', async () => {
    subscribe()
    feed.agents = [agent]
    const entry = (id: string, over = {}) => ({ quarantine_id: id, status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString(), approvers: [{ ref: 'person:ana' }], fromParty: { kind: 'agent', id: 'a1' }, reason_text: 'payroll', ...over })
    feed.entries = [entry('qtn_1'), entry('qtn_2', { fromParty: { kind: 'person' } }), entry('qtn_3'), entry('qtn_4', { approvers: [{ ref: 'agent:boss' }] })]
    await check()
    await until(() => got.length === 3)
    expect(got.map(g => [g.json.need, g.json.agent?.id])).toEqual([[{ id: 'qtn_1', kind: 'approval' }, 'a1'], [{ id: 'qtn_2', kind: 'approval' }, undefined], [{ id: 'qtn_3', kind: 'approval' }, 'a1']])
    feed.entries = [entry('qtn_1', { status: 'approved' }), entry('qtn_2', { status: 'rejected' }), entry('qtn_3', { expires_at: new Date(Date.now() - 1).toISOString() })]
    await check()
    await until(() => got.length === 6)
    expect(got.slice(3).map(g => g.json.need.result)).toEqual(['approved', 'rejected', 'expired'])
    expect(got.map(g => g.body).join()).not.toContain('payroll')
  })

  it('without a webhook for it, nothing is read or sent', async () => {
    subscribe(['agent.created'])
    feed.agents = [agent]
    feed.activity = { bookkeeper: waits }
    await check()
    expect(fs.existsSync(path.join(home, '.aimaestro', 'webhook-needs.json'))).toBe(false)
  })
})
