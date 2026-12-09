'use strict'
// Run: node --test agent-container/agent-server.test.js
// Needs agent-container's dependencies (ws, node-pty). Tests that drive tmux skip when tmux is absent.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const WebSocket = require('ws')
const { createAgentServer } = require('./agent-server')

const TOKEN = 'test-token-' + Math.random().toString(36).slice(2)
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true } catch { return false } })()

let tmp, home, server, base, port
const auth = { Authorization: `Bearer ${TOKEN}` }

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-server-test-')))
  home = path.join(tmp, 'home')
  fs.mkdirSync(path.join(home, '.claude', 'projects', 'p1'), { recursive: true })
  fs.writeFileSync(path.join(home, '.claude', 'projects', 'p1', 's.jsonl'), '{"hello":1}\n')
  fs.writeFileSync(path.join(home, 'secret.txt'), 'outside')
  fs.symlinkSync(path.join(home, 'secret.txt'), path.join(home, '.claude', 'projects', 'p1', 'escape.jsonl'))
  fs.mkdirSync(path.join(tmp, 'ws'))
  server = createAgentServer({
    port: 0,
    agentId: 'test-agent',
    sessionName: 'aim-agent-server-test-' + process.pid,
    workspace: path.join(tmp, 'ws'),
    token: TOKEN,
    hostUrl: '',
    hostToken: '',
    ampDir: path.join(tmp, 'amp'),
    home,
  })
  const addr = await server.listen(0)
  port = addr.port
  base = `http://127.0.0.1:${port}`
})

after(async () => {
  if (hasTmux) { try { execFileSync('tmux', ['kill-session', '-t', '=aim-agent-server-test-' + process.pid], { stdio: 'ignore' }) } catch {} }
  await server.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const get = (p, headers = {}) => fetch(base + p, { headers })
const post = (p, body, headers = auth) =>
  fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })

function wsOpen(headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/term`, { headers })
    ws.on('unexpected-response', (_req, res) => { resolve({ status: res.statusCode }); ws.terminate() })
    ws.on('message', (m) => { resolve({ status: 101, first: m.toString() }); ws.close() })
    ws.on('error', () => {})
  })
}

test('with a token the server binds all interfaces', () => {
  assert.equal(server.httpServer.address().address, '0.0.0.0')
})

test('/healthz is open and says only ok', async () => {
  const res = await get('/healthz')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
})

test('/health refuses no token and a wrong token', async () => {
  assert.equal((await get('/health')).status, 401)
  assert.equal((await get('/health', { Authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await get('/health', { Authorization: TOKEN })).status, 401)
})

test('/health answers with the token', async () => {
  const res = await get('/health', auth)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.agentId, 'test-agent')
  assert.equal(typeof body.session.exists, 'boolean')
})

test('every /api route refuses without the token', async () => {
  for (const p of ['/api/capture', '/api/status', '/api/transcripts', '/api/transcripts/file?path=x']) {
    assert.equal((await get(p)).status, 401, p)
  }
  for (const p of ['/api/input', '/api/wake', '/api/hibernate', '/api/messages']) {
    assert.equal((await post(p, {}, {})).status, 401, p)
  }
})

test('WebSocket upgrade refuses no token and a wrong token', async () => {
  assert.equal((await wsOpen({})).status, 401)
  assert.equal((await wsOpen({ Authorization: 'Bearer wrong' })).status, 401)
})

test('WebSocket upgrade opens with the token and says connected', async () => {
  const r = await wsOpen(auth)
  assert.equal(r.status, 101)
  assert.equal(JSON.parse(r.first).type, 'connected')
})

test('without a token the server binds loopback only', async () => {
  const s = createAgentServer({ port: 0, agentId: 'x', sessionName: 'x', workspace: tmp, token: '', ampDir: tmp, home })
  const addr = await s.listen(0)
  try { assert.equal(addr.address, '127.0.0.1') } finally { await s.close() }
})

test('/api/transcripts lists files relative to HOME', async () => {
  const res = await get('/api/transcripts', auth)
  assert.equal(res.status, 200)
  const list = await res.json()
  assert.ok(list.some((f) => f.path === path.join('.claude', 'projects', 'p1', 's.jsonl')))
  assert.ok(!list.some((f) => f.path.endsWith('escape.jsonl')), 'symlinks are not listed')
})

test('/api/transcripts/file serves a file inside a root', async () => {
  const res = await get('/api/transcripts/file?path=' + encodeURIComponent('.claude/projects/p1/s.jsonl'), auth)
  assert.equal(res.status, 200)
  assert.equal(await res.text(), '{"hello":1}\n')
})

test('/api/transcripts/file refuses ../, an absolute path and a symlink escape', async () => {
  for (const p of ['.claude/projects/../../secret.txt', '../secret.txt', path.join(home, 'secret.txt'),
    '/etc/passwd', 'secret.txt', '.claude/projects/p1/escape.jsonl']) {
    const res = await get('/api/transcripts/file?path=' + encodeURIComponent(p), auth)
    assert.equal(res.status, 404, p)
  }
})

test('/api/messages refuses a bad or missing id', async () => {
  for (const id of ['../x', 'a/b', '', '.hidden', 'x'.repeat(129), 42]) {
    const res = await post('/api/messages', { envelope: { id }, payload: {} })
    assert.equal(res.status, 400, String(id))
  }
  assert.equal((await post('/api/messages', { payload: {} })).status, 400)
  assert.equal((await post('/api/messages', 'not json')).status, 400)
})

test('/api/messages writes the message into the inbox', async () => {
  const msg = { envelope: { id: 'msg_1.test-2', from: 'a@b.local', subject: 'Hi' }, payload: { message: 'hello' } }
  const res = await post('/api/messages', msg)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.delivered, true)
  const file = path.join(tmp, 'amp', 'messages', 'inbox', 'msg_1.test-2.json')
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), msg)
})

test('JSON routes refuse a body over 1 MB', async () => {
  const res = await post('/api/messages', JSON.stringify({ envelope: { id: 'big' }, pad: 'x'.repeat(1024 * 1024 + 10) }))
  assert.equal(res.status, 413)
})

test('/api/wake refuses an unknown program and a path', async () => {
  for (const program of ['rm', '/bin/sh', 'claude; rm -rf /'.replace('claude', 'x'), '']) {
    assert.equal((await post('/api/wake', { program })).status, 400, program)
  }
  assert.equal((await post('/api/wake', { program: 'none', args: 'x' })).status, 400)
  assert.equal((await post('/api/wake', { program: 'claude', args: ['a\nb'] })).status, 400)
  assert.equal((await post('/api/wake', { program: 'none', cwd: 'relative' })).status, 400)
})

test('wake, input, capture, status and hibernate drive tmux', { skip: !hasTmux && 'tmux not installed' }, async () => {
  let res = await post('/api/wake', { program: 'none' })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { started: true, program: 'none' })

  res = await get('/api/status', auth)
  const status = await res.json()
  assert.equal(status.session, true)
  assert.equal(status.running, false)

  const marker = 'marker-' + Math.random().toString(36).slice(2)
  res = await post('/api/input', { text: `echo ${marker}` })
  assert.equal(res.status, 200)
  let text = ''
  for (let i = 0; i < 20 && !text.includes(`\n${marker}`); i++) {
    await new Promise((r) => setTimeout(r, 150))
    text = (await (await get('/api/capture?lines=50', auth)).json()).text
  }
  assert.ok(text.includes(marker), 'the echo output reaches the capture')

  res = await post('/api/messages', { envelope: { id: 'msg-notify-1', from: 'a@b.local', subject: 'S' }, payload: { message: 'body' } })
  assert.equal((await res.json()).notified, true)

  res = await post('/api/hibernate', {})
  assert.deepEqual(await res.json(), { stopped: true })
  assert.equal((await (await get('/api/status', auth)).json()).session, false)
})
