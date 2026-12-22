'use strict'
// Run: node --test agent-container/agent-server-secrets.test.js   (after `npm install` in agent-container)
// Secret requests (F033) for a remote agent: aim-secret request in the pane -> this agent server on loopback ->
// the host with the agent's host token; the person's answer -> this machine's vault. No tmux session is started.

const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { execFile } = require('child_process')
const { createAgentServer } = require('./agent-server')

const HOST_TOKEN = 'host-token-' + crypto.randomBytes(8).toString('hex')
const AGENT_TOKEN = 'agent-token-' + crypto.randomBytes(8).toString('hex')
const VALUE = 'sk-live-' + crypto.randomBytes(12).toString('hex')
// A private tmux socket name that no server uses: nothing here starts or stops a tmux server
const SOCKET = `aim-secret-test-${process.pid}-${crypto.randomBytes(3).toString('hex')}`
const AIM_SECRET = path.join(__dirname, '..', 'scripts', 'aim-secret.mjs')

// A fake host: POST /api/agents/<id>/secret-requests, which accepts only agent-1's host token
const host = { url: '', server: null, calls: [], status: null }
let tmp, server, base, logs
const saved = {}

before(async () => {
  host.server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      host.calls.push({ method: req.method, url: req.url, authorization: req.headers.authorization, agent: req.headers['x-aimaestro-agent'], body })
      const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)) }
      if (host.status) return send(host.status, { error: 'x', message: 'refused' })
      if (req.headers.authorization !== `Bearer ${HOST_TOKEN}`) return send(401, { error: 'unauthorized' })
      if (host.answer) return send(host.answer.status, host.answer.data)
      if (req.method === 'POST' && req.url === '/api/agents/agent-1/secret-requests') {
        return send(201, { requestId: 'req-12345678', name: JSON.parse(body).name, alreadyStored: false })
      }
      send(404, { error: 'not_found' })
    })
  })
  await new Promise((r) => host.server.listen(0, '127.0.0.1', r))
  host.url = `http://127.0.0.1:${host.server.address().port}`
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-secrets-test-')))
  for (const k of ['AIM_VAULT_BACKEND', 'AIM_VAULT_DIR']) saved[k] = process.env[k]
  process.env.AIM_VAULT_BACKEND = 'file'
  process.env.AIM_VAULT_DIR = path.join(tmp, 'vault')
  server = await createAgentServer({
    port: 0, agentId: 'agent-1', ampAgentId: 'amp-1', sessionName: 'nosuch', workspace: tmp, token: AGENT_TOKEN,
    hostUrl: host.url, hostToken: HOST_TOKEN, ampDir: path.join(tmp, 'amp'), home: tmp, tmuxSocket: SOCKET,
  })
  base = `http://127.0.0.1:${(await server.listen(0)).port}`
})

after(async () => {
  await server.close()
  await new Promise((r) => host.server.close(r))
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  fs.rmSync(tmp, { recursive: true, force: true })
})

const original = { log: console.log, error: console.error, warn: console.warn }
beforeEach(() => {
  host.calls = []; host.status = null; host.answer = null; logs = []
  for (const m of ['log', 'error', 'warn']) console[m] = (...a) => { logs.push(a.join(' ')) }
})
const restore = () => { for (const [m, f] of Object.entries(original)) console[m] = f }
const post = (p, body, headers = {}) =>
  fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
const noLeak = () => {
  for (const l of logs) for (const s of [HOST_TOKEN, AGENT_TOKEN, VALUE]) assert.ok(!l.includes(s), `a secret in the log: ${l}`)
}

test('aim-secret request from the pane reaches the host through the agent server, with the host token it never holds', async () => {
  try {
    // The pane's environment: AIM_URL and AIM_AGENT_ID as the start line sets them, no token at all
    const env = { PATH: process.env.PATH, HOME: tmp, AIM_URL: base, AIM_AGENT_ID: 'agent-1', AIM_VAULT_BACKEND: 'file', AIM_VAULT_DIR: path.join(tmp, 'vault') }
    const argv = [AIM_SECRET, 'request', 'OPENAI_API_KEY', '--note', 'for the report']
    const out = await new Promise((resolve) => execFile(process.execPath, argv, { env }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr })))
    assert.equal(out.code, 0, out.stdout + out.stderr)
    assert.match(out.stdout, /Asked the user to store OPENAI_API_KEY/)
    assert.equal(host.calls.length, 1)
    assert.equal(host.calls[0].url, '/api/agents/agent-1/secret-requests')
    assert.equal(host.calls[0].authorization, `Bearer ${HOST_TOKEN}`)
    assert.deepEqual(JSON.parse(host.calls[0].body), { name: 'OPENAI_API_KEY', note: 'for the report' })
    for (const s of [HOST_TOKEN, AGENT_TOKEN]) assert.ok(!argv.join(' ').includes(s) && !Object.values(env).join(' ').includes(s))
    noLeak()
  } finally { restore() }
})

test('the request route takes only loopback and only this agent', async () => {
  try {
    // Off loopback, even with the agent token: the host's own bearer must not make this server ask the host
    const off = await post('/api/agents/agent-1/secret-requests', { name: 'A_KEY' }, { Authorization: `Bearer ${AGENT_TOKEN}`, 'X-Forwarded-For': '203.0.113.7' })
    assert.equal(off.status, 403)
    assert.equal((await post('/api/agents/agent-2/secret-requests', { name: 'A_KEY' })).status, 400)
    assert.equal((await post('/api/agents/agent-1/secret-requests', { name: 'not a name' })).status, 400)
    assert.equal(host.calls.length, 0)
  } finally { restore() }
})

test('a host that refuses the token, or no host, is 503 with a reason and one log line without secrets', async () => {
  try {
    for (const status of [401, 403, 404]) {
      host.status = status
      const r = await post('/api/agents/agent-1/secret-requests', { name: 'A_KEY' })
      assert.equal(r.status, 503)
      assert.equal((await r.json()).error, 'host_auth_failed')
    }
    host.status = null
    const lonely = await createAgentServer({ port: 0, agentId: 'agent-1', sessionName: 'nosuch', workspace: tmp, token: '', hostUrl: host.url, hostToken: '', ampDir: path.join(tmp, 'amp'), home: tmp, tmuxSocket: SOCKET })
    const lb = `http://127.0.0.1:${(await lonely.listen(0)).port}`
    try {
      const r = await fetch(lb + '/api/agents/agent-1/secret-requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'A_KEY' }) })
      assert.equal(r.status, 503)
      assert.equal((await r.json()).error, 'host_unavailable')
    } finally { await lonely.close() }
    assert.ok(logs.some((l) => l.includes('Secret request not forwarded')))
    noLeak()
  } finally { restore() }
})

test('the answer stores the value in this machine vault, never replaces one, and needs the agent token off loopback', async () => {
  try {
    const off = { 'X-Forwarded-For': '203.0.113.7' }
    assert.equal((await post('/api/secret-answer', { name: 'STORED_KEY', asked: 'STORED_KEY', value: VALUE }, off)).status, 401)
    const auth = { ...off, Authorization: `Bearer ${AGENT_TOKEN}` }
    const r = await post('/api/secret-answer', { name: 'STORED_KEY', asked: 'STORED_KEY', value: VALUE }, auth)
    assert.equal(r.status, 201)
    const body = await r.json()
    assert.equal(body.stored, true)
    assert.ok(!JSON.stringify(body).includes(VALUE))
    const vault = await import(path.join(__dirname, 'lib', 'secret-vault.mjs'))
    assert.equal(await vault.getSecret('STORED_KEY'), VALUE)
    const again = await post('/api/secret-answer', { name: 'STORED_KEY', asked: 'STORED_KEY', value: 'sk-other-value-123' }, auth)
    assert.equal(again.status, 409)
    assert.equal(await vault.getSecret('STORED_KEY'), VALUE)
    // Two answers at once for a new name: one stores, the other is 409, and the stored value stays
    const values = ['sk-first-value-1', 'sk-second-value-2']
    const both = await Promise.all(values.map((v) => post('/api/secret-answer', { name: 'RACE_KEY', asked: 'RACE_KEY', value: v }, auth)))
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409])
    assert.equal(await vault.getSecret('RACE_KEY'), values[both.findIndex((r) => r.status === 201)])
    assert.equal((await post('/api/secret-answer', { name: 'DECLINED_KEY', asked: 'DECLINED_KEY', decline: true }, auth)).status, 200)
    assert.equal(await vault.getSecret('DECLINED_KEY'), null)
    noLeak()
  } finally { restore() }
})

test('the start line gives the program AIM_URL on loopback, at the port this server listens on', () => {
  const { identityEnv } = require('./agent-server')
  assert.equal(identityEnv({ agentId: 'a', agentName: 'n', ampDir: '/x', port: 23000 }).AIM_URL, 'http://127.0.0.1:23000')
  assert.equal(identityEnv({ agentId: 'a', agentName: 'n', ampDir: '/x', port: 0 }).AIM_URL, undefined)
})

test('tasks, calls and reactions go to the host as this agent, and only as this agent', async () => {
  const send = (method, p, body) => fetch(base + p, { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  try {
    host.answer = { status: 201, data: { ok: true } }
    assert.equal((await send('POST', '/api/agents/amp-1/tasks?x=1', { subject: 'a' })).status, 201)
    assert.deepEqual(host.calls[0], { method: 'POST', url: '/api/agents/agent-1/tasks?x=1', authorization: `Bearer ${HOST_TOKEN}`, agent: 'agent-1', body: '{"subject":"a"}' })
    await send('POST', '/api/calls', { caller: 'agent:amp-1', callee: 'person:p1' })
    assert.equal(JSON.parse(host.calls[1].body).caller, 'agent:agent-1')
    assert.equal((await send('GET', '/api/people')).status, 201)
    host.calls = []
    // Another agent, a path that is not on the list, and an encoded one: never sent
    assert.equal((await send('GET', '/api/agents/agent-2/board')).status, 403)
    for (const p of ['/api/agents', '/api/agents/agent-1', '/api/agents/agent-1/%74asks', '/api/sessions']) assert.equal((await send('GET', p)).status, 404, p)
    assert.equal((await send('POST', '/api/agents/agent-1/chat', { message: 'x' })).status, 404)
    assert.equal(host.calls.length, 0)
    // The host's own words reach the command; a refused token is a clear failure, never a success
    host.answer = { status: 403, data: { error: 'forbidden', message: 'no fast voice' } }
    const refused = await send('POST', '/api/calls', { caller: 'agent:agent-1', callee: 'person:p1' })
    assert.deepEqual([refused.status, (await refused.json()).message], [403, 'no fast voice'])
    host.answer = null; host.status = 401
    assert.equal((await send('GET', '/api/people')).status, 503)
  } finally { restore() }
  noLeak()
})

test('a picture from a device is saved on this machine, and the answer names that file', async () => {
  try {
    host.answer = { status: 200, data: { ok: true, value: { path: '/host/only/x.jpg' }, capture: { name: '../../x.jpg', data: Buffer.from('JPEG').toString('base64') } } }
    const r = await (await post('/api/agents/agent-1/devices/d1/invoke', { capability: 'camera.snapshot' })).json()
    assert.equal(r.value.path, path.join(tmp, '.aimaestro', 'device-captures', 'x.jpg'))
    assert.equal(fs.readFileSync(r.value.path, 'utf8'), 'JPEG')
    assert.equal(r.capture, undefined)
  } finally { restore() }
})

test('a file from the chat is saved on this machine, never over another, and only with the bearer', async (t) => {
  t.after(restore)
  const up = (name, body, headers = { Authorization: `Bearer ${AGENT_TOKEN}` }) =>
    fetch(`${base}/api/upload?name=${encodeURIComponent(name)}`, { method: 'POST', headers, body })
  const dir = path.join(tmp, '.aimaestro', 'uploads', 'agent-1')
  const bytes = crypto.randomBytes(3 * 1024 * 1024) // over the JSON limit
  const first = await up('shot.png', bytes)
  assert.equal(first.status, 201)
  assert.deepEqual(await first.json(), { path: path.join(dir, 'shot.png') })
  assert.ok(fs.readFileSync(path.join(dir, 'shot.png')).equals(bytes))
  assert.equal((await (await up('shot.png', 'two')).json()).path, path.join(dir, 'shot_2.png'))
  assert.equal((await (await up('../../evil "x".txt', 'x')).json()).path, path.join(dir, '_.._evil__x_.txt'))
  assert.equal((await up('', 'x')).status, 400)
  assert.equal((await up('empty.txt', '')).status, 400)
  assert.equal((await up('big.bin', Buffer.alloc(25 * 1024 * 1024 + 1))).status, 413)
  assert.equal((await up('shot.png', 'x', { Authorization: 'Bearer wrong', 'X-Forwarded-For': '10.0.0.9' })).status, 401) // from outside this machine
  assert.deepEqual(fs.readdirSync(dir).sort(), ['_.._evil__x_.txt', 'shot.png', 'shot_2.png'])
})
