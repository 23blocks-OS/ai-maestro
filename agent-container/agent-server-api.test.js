'use strict'
// Run: node --test agent-container/agent-server-api.test.js   (after `npm install` in agent-container)
// The remote-agent API and AMP pull delivery. Tests that drive tmux skip when tmux is absent.

const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { createAgentServer } = require('./agent-server')

const TOKEN = 'test-token-' + Math.random().toString(36).slice(2)
const AMP_KEY = 'amp_live_sk_test_' + Math.random().toString(36).slice(2)
const SESSION = 'aim-api-test-' + process.pid
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true } catch { return false } })()

let tmp, home, ampDir, server, base
const auth = { Authorization: `Bearer ${TOKEN}`, 'X-Forwarded-For': '203.0.113.7' }

// ── A fake AMP host: the pending queue and the ack, as app/api/v1/messages/pending/* answer ──
const host = { queue: [], failAck: false, failPending: false, acks: [], server: null, url: '' }
function startHost() {
  host.server = http.createServer((req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.headers.authorization !== `Bearer ${AMP_KEY}`) return send(401, { error: 'unauthorized' })
    const url = new URL(req.url, 'http://h')
    if (req.method === 'GET' && url.pathname === '/api/v1/messages/pending') {
      if (host.failPending) return req.socket.destroy()
      const limit = Number(url.searchParams.get('limit') || 10)
      const messages = host.queue.slice(0, limit)
      return send(200, { messages, count: messages.length, remaining: host.queue.length - messages.length })
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/messages/pending/ack') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        if (host.failAck) return req.socket.destroy()
        const { ids } = JSON.parse(body)
        host.acks.push(...ids)
        const before = host.queue.length
        host.queue = host.queue.filter((m) => !ids.includes(m.id))
        send(200, { acknowledged: before - host.queue.length })
      })
      return
    }
    if (req.method === 'POST' && /\/heartbeat$/.test(url.pathname)) return send(200, { success: true })
    send(404, { error: 'not_found' })
  })
  return new Promise((r) => host.server.listen(0, '127.0.0.1', () => { host.url = `http://127.0.0.1:${host.server.address().port}`; r() }))
}

const pending = (id, from = 'alice@acme.aimaestro.local') => ({
  id,
  envelope: { version: 'amp/0.1', id, from, to: 'bob@acme.aimaestro.local', subject: `Subject ${id}`, priority: 'normal', timestamp: '2026-12-09T00:00:00Z', signature: 'sig' },
  payload: { type: 'request', message: `Body of ${id}` },
  sender_public_key: 'pk',
  queued_at: '2026-12-09T00:00:01Z',
  expires_at: '2099-01-01T00:00:00Z',
})

before(async () => {
  await startHost()
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-api-test-')))
  home = path.join(tmp, 'home')
  ampDir = path.join(tmp, 'amp')
  fs.mkdirSync(path.join(home, '.claude', 'projects', 'p1'), { recursive: true })
  fs.writeFileSync(path.join(home, '.claude', 'projects', 'p1', 's.jsonl'), '{"hello":1}\n')
  fs.writeFileSync(path.join(home, 'secret.txt'), 'outside')
  fs.symlinkSync(path.join(home, 'secret.txt'), path.join(home, '.claude', 'projects', 'p1', 'escape.jsonl'))
  fs.mkdirSync(path.join(ampDir, 'registrations'), { recursive: true })
  fs.writeFileSync(path.join(ampDir, 'registrations', 'acme.aimaestro.local.json'),
    JSON.stringify({ provider: 'acme.aimaestro.local', apiUrl: 'http://elsewhere.invalid/api/v1', apiKey: AMP_KEY, address: 'bob@acme.aimaestro.local' }))
  fs.mkdirSync(path.join(tmp, 'ws'))
  server = await createAgentServer({
    port: 0, agentId: 'bob', sessionName: SESSION, workspace: path.join(tmp, 'ws'), token: TOKEN,
    hostUrl: host.url, ampDir, home,
  })
  base = `http://127.0.0.1:${(await server.listen(0)).port}`
})

after(async () => {
  if (hasTmux) { try { execFileSync('tmux', ['kill-session', '-t', `=${SESSION}`], { stdio: 'ignore' }) } catch {} }
  await server.close()
  await new Promise((r) => host.server.close(r))
  fs.rmSync(tmp, { recursive: true, force: true })
})

beforeEach(() => { host.queue = []; host.acks = []; host.failAck = false; host.failPending = false })

const get = (p, headers = auth) => fetch(base + p, { headers })
const post = (p, body, headers = auth) =>
  fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
const inboxFile = (id, from = 'alice@acme.aimaestro.local') =>
  path.join(ampDir, 'messages', 'inbox', from.replace(/[@.]/g, '_'), `${id}.json`)

// ── API ──

test('every /api route refuses off loopback without the token', async () => {
  const off = { 'X-Forwarded-For': '203.0.113.7' }
  for (const p of ['/api/capture', '/api/status', '/api/transcripts', '/api/transcripts/file?path=x']) {
    assert.equal((await get(p, off)).status, 401, p)
  }
  for (const p of ['/api/input', '/api/wake', '/api/hibernate']) {
    assert.equal((await post(p, {}, off)).status, 401, p)
  }
})

test('a POST from a page of another site is refused', async () => {
  assert.equal((await post('/api/input', { text: 'x' }, { ...auth, Origin: 'https://evil.example' })).status, 403)
})

test('/api/messages is not a route: delivery goes through AMP', async () => {
  assert.equal((await post('/api/messages', { envelope: { id: 'x' } })).status, 404)
})

test('/api/transcripts lists files relative to HOME, without symlinks', async () => {
  const list = await (await get('/api/transcripts')).json()
  assert.ok(list.some((f) => f.path === path.join('.claude', 'projects', 'p1', 's.jsonl')))
  assert.ok(!list.some((f) => f.path.endsWith('escape.jsonl')))
})

test('/api/transcripts/file serves a file inside a root', async () => {
  const res = await get('/api/transcripts/file?path=' + encodeURIComponent('.claude/projects/p1/s.jsonl'))
  assert.equal(res.status, 200)
  assert.equal(await res.text(), '{"hello":1}\n')
})

test('/api/transcripts/file refuses ../, an absolute path and a symlink escape', async () => {
  for (const p of ['.claude/projects/../../secret.txt', '../secret.txt', path.join(home, 'secret.txt'), '/etc/passwd',
    'secret.txt', '.claude/projects/p1/escape.jsonl']) {
    assert.equal((await get('/api/transcripts/file?path=' + encodeURIComponent(p))).status, 404, p)
  }
})

test('JSON routes refuse a body over 1 MB and a body that is not JSON', async () => {
  assert.equal((await post('/api/input', JSON.stringify({ text: 'x'.repeat(1024 * 1024 + 10) }))).status, 413)
  assert.equal((await post('/api/input', 'not json')).status, 400)
})

test('/api/wake refuses an unknown program, a path and bad args', async () => {
  for (const program of ['rm', '/bin/sh', '~/x', '']) assert.equal((await post('/api/wake', { program })).status, 400, program)
  assert.equal((await post('/api/wake', { program: 'none', args: 'x' })).status, 400)
  assert.equal((await post('/api/wake', { program: 'claude', args: ['a\nb'] })).status, 400)
  assert.equal((await post('/api/wake', { program: 'none', cwd: 'relative' })).status, 400)
})

// ── AMP delivery ──

test('pull writes each message to the inbox in sender folders, then acknowledges it', async () => {
  host.queue = [pending('msg_a1'), pending('msg_a2', 'carol@acme.aimaestro.local')]
  const r = await server.pullMessages()
  assert.equal(r.written, 2)
  assert.equal(r.acknowledged, 2)
  assert.deepEqual(host.acks.sort(), ['msg_a1', 'msg_a2'])
  assert.equal(host.queue.length, 0)
  const stored = JSON.parse(fs.readFileSync(inboxFile('msg_a1'), 'utf8'))
  assert.equal(stored.envelope.id, 'msg_a1')
  assert.equal(stored.envelope.thread_id, 'msg_a1')
  assert.equal(stored.envelope.reply_to, 'alice@acme.aimaestro.local')
  assert.deepEqual(stored.payload, { type: 'request', message: 'Body of msg_a1' })
  assert.equal(stored.metadata.status, 'unread')
  assert.equal(stored.local.delivery_method, 'fetch')
  assert.equal(stored.local.fetched_from, 'acme.aimaestro.local')
  assert.equal(stored.sender_public_key, 'pk')
  assert.ok(fs.existsSync(inboxFile('msg_a2', 'carol@acme.aimaestro.local')))
})

test('a second pull finds nothing and writes nothing', async () => {
  const r = await server.pullMessages()
  assert.deepEqual([r.written, r.acknowledged], [0, 0])
})

test('a failed acknowledgement loses nothing: the next pull acknowledges without writing twice', async () => {
  host.queue = [pending('msg_b1')]
  host.failAck = true
  await assert.rejects(server.pullMessages())
  assert.ok(fs.existsSync(inboxFile('msg_b1')), 'written before the ack')
  assert.equal(host.queue.length, 1, 'still pending on the host')
  const firstWrite = fs.statSync(inboxFile('msg_b1')).mtimeMs

  host.failAck = false
  const r = await server.pullMessages()
  assert.deepEqual([r.written, r.acknowledged], [0, 1])
  assert.equal(host.queue.length, 0)
  assert.equal(fs.statSync(inboxFile('msg_b1')).mtimeMs, firstWrite, 'not rewritten')
})

test('a failed pull writes and acknowledges nothing', async () => {
  host.queue = [pending('msg_c1')]
  host.failPending = true
  await assert.rejects(server.pullMessages())
  assert.ok(!fs.existsSync(inboxFile('msg_c1')))
  assert.equal(host.queue.length, 1)
})

test('an unsafe id is neither written nor acknowledged', async () => {
  host.queue = [pending('../x'), pending('a.b'), pending('ok_d1')]
  const r = await server.pullMessages()
  assert.deepEqual([r.written, r.skipped], [1, 2])
  assert.deepEqual(host.acks, ['ok_d1'])
  assert.ok(!fs.existsSync(path.join(ampDir, 'messages', 'x.json')))
})

test('without an AMP registration nothing is pulled', async () => {
  const s = await createAgentServer({ port: 0, agentId: 'n', sessionName: 'n', workspace: tmp, token: TOKEN, hostUrl: host.url, ampDir: path.join(tmp, 'none'), home })
  host.queue = [pending('msg_e1')]
  const r = await s.pullMessages()
  assert.equal(r.reason, 'no AMP registration')
  assert.equal(host.queue.length, 1)
})

// ── tmux ──

test('wake, input, capture, status, notify and hibernate drive tmux', { skip: !hasTmux && 'tmux not installed' }, async () => {
  let res = await post('/api/wake', { program: 'none' })
  assert.deepEqual(await res.json(), { started: true, program: 'none' })
  const status = await (await get('/api/status')).json()
  assert.equal(status.session, true)
  assert.equal(status.running, false)

  const marker = 'marker-' + Math.random().toString(36).slice(2)
  assert.equal((await post('/api/input', { text: `echo ${marker}` })).status, 200)
  const waitFor = async (needle) => {
    let text = ''
    for (let i = 0; i < 20 && !text.includes(needle); i++) {
      await new Promise((r) => setTimeout(r, 150))
      text = (await (await get('/api/capture?lines=80')).json()).text
    }
    return text
  }
  assert.ok((await waitFor(`\n${marker}`)).includes(marker))

  // A pulled message reaches the pane with notification-service's line: [#ref] [MESSAGE] subject — from sender — body
  host.queue = [pending('msg_notify_77777777')]
  const r = await server.pullMessages()
  assert.equal(r.notified, 1)
  const pane = await waitFor('[#77777777] [MESSAGE] Subject msg_notify_77777777 — from alice@acme.aimaestro.local — Body of')
  assert.ok(pane.includes('[#77777777] [MESSAGE] Subject msg_notify_77777777 — from alice@acme.aimaestro.local — Body of msg_notify_77777777'))

  res = await post('/api/hibernate', {})
  assert.deepEqual(await res.json(), { stopped: true })
  assert.equal((await (await get('/api/status')).json()).session, false)
})
