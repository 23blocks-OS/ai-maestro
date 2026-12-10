'use strict'
// Run: node --test agent-container/agent-server.test.js   (after `npm install` in agent-container)
//
// Loopback needs no token by design, so the tests reach the server the way the host does: from a non-loopback
// address of this machine when it has one, and always through a proxy header (X-Forwarded-For), which turns the
// loopback allowance off.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const os = require('os')
const WebSocket = require('ws')
const { createAgentServer } = require('./agent-server')

// A private tmux server name: nothing here may reach the default server
const SOCKET = `aim-agent-test-${process.pid}-a`
const TOKEN = 'test-token-' + Math.random().toString(36).slice(2)
const lanAddress = Object.values(os.networkInterfaces()).flat()
  .find((i) => i && i.family === 'IPv4' && !i.internal)?.address

let server, port
const PROXIED = { 'X-Forwarded-For': '203.0.113.7' }
const auth = (t = TOKEN) => ({ Authorization: `Bearer ${t}` })

before(async () => {
  server = await createAgentServer({ port: 0, agentId: 'test-agent', sessionName: 'aim-test-' + process.pid, workspace: os.tmpdir(), token: TOKEN, tmuxSocket: SOCKET })
  port = (await server.listen(0)).port
})
after(async () => {
  await server.close()
  try { require('child_process').execFileSync('tmux', ['-L', SOCKET, 'kill-server'], { stdio: 'ignore' }) } catch {}
})

/** Each way of reaching the server from off loopback */
const routes = () => [
  { name: 'proxied', host: '127.0.0.1', headers: PROXIED },
  ...(lanAddress ? [{ name: `from ${lanAddress}`, host: lanAddress, headers: {} }] : []),
]

const get = (host, p, headers = {}) => fetch(`http://${host}:${port}${p}`, { headers })

function upgrade(host, headers) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${host}:${port}/term`, { headers })
    ws.on('unexpected-response', (_req, res) => { resolve({ status: res.statusCode }); ws.terminate() })
    ws.on('message', (m) => { resolve({ status: 101, first: JSON.parse(m.toString()) }); ws.close() })
    ws.on('error', () => {})
  })
}

test('with a token the server listens beyond loopback', () => {
  assert.equal(server.httpServer.address().address, '0.0.0.0')
})

test('without a token the server listens on loopback only', async () => {
  const s = await createAgentServer({ port: 0, agentId: 'x', sessionName: 'x', workspace: os.tmpdir(), token: '', tmuxSocket: SOCKET })
  try { assert.equal((await s.listen(0)).address, '127.0.0.1') } finally { await s.close() }
})

test('/health is open and says only ok', async () => {
  for (const r of routes()) {
    const res = await get(r.host, '/health', r.headers)
    assert.equal(res.status, 200, r.name)
    assert.deepEqual(await res.json(), { status: 'ok' }, r.name)
  }
})

test('off loopback: no token is refused', async () => {
  for (const r of routes()) {
    assert.equal((await get(r.host, '/', r.headers)).status, 401, r.name)
    assert.equal((await upgrade(r.host, r.headers)).status, 401, r.name)
  }
})

test('off loopback: a wrong token is refused', async () => {
  for (const r of routes()) {
    for (const h of [auth('wrong'), auth(TOKEN + 'x'), { Authorization: TOKEN }]) {
      assert.equal((await get(r.host, '/', { ...r.headers, ...h })).status, 401, r.name)
      assert.equal((await upgrade(r.host, { ...r.headers, ...h })).status, 401, r.name)
    }
  }
})

test('off loopback: the right token is accepted', async () => {
  for (const r of routes()) {
    assert.equal((await get(r.host, '/', { ...r.headers, ...auth() })).status, 200, r.name)
    const ws = await upgrade(r.host, { ...r.headers, ...auth() })
    assert.equal(ws.status, 101, r.name)
    assert.equal(ws.first.type, 'connected')
  }
})

test('an Origin from another site is refused, even with the right token', async () => {
  for (const r of routes()) {
    const res = await upgrade(r.host, { ...r.headers, ...auth(), Origin: 'https://evil.example' })
    assert.equal(res.status, 403, r.name)
  }
  assert.equal((await upgrade('127.0.0.1', { Origin: 'https://evil.example' })).status, 403, 'loopback too')
})

test('an Origin of the dashboard on this machine is accepted', async () => {
  const res = await upgrade('127.0.0.1', { ...PROXIED, ...auth(), Origin: 'http://localhost:23000' })
  assert.equal(res.status, 101)
})

test('loopback without a proxy header needs no token (the token is optional on loopback)', async () => {
  assert.equal((await get('127.0.0.1', '/')).status, 200)
  assert.equal((await upgrade('127.0.0.1', {})).status, 101)
})

test('a path other than /term is not upgraded', async () => {
  const res = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/other`, { headers: auth() })
    ws.on('unexpected-response', (_q, r) => { resolve(r.statusCode); ws.terminate() })
    ws.on('open', () => { resolve(101); ws.close() })
    ws.on('error', () => {})
  })
  assert.equal(res, 404)
})
