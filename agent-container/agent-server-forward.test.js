'use strict'
// Run: node --test agent-container/agent-server-forward.test.js
// F162: the agent server forwards the agent's own calls (its skills) to its host. No tmux session is started.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { createAgentServer, startLine } = require('./agent-server')

const TOKEN = 'agent-token-' + crypto.randomBytes(6).toString('hex')
const HOST_TOKEN = 'host-token-' + crypto.randomBytes(6).toString('hex')
const ID = '11111111-2222-4333-8444-555555555555'
const SOCKET = `aim-forward-test-${process.pid}-${crypto.randomBytes(3).toString('hex')}`
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

let tmp, server, base
const host = { seen: [], server: null, url: '' }

before(async () => {
  host.server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      host.seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body })
      if (req.headers.authorization !== `Bearer ${HOST_TOKEN}`) { res.writeHead(401); return res.end() }
      if (req.url === `/api/agents/${ID}/devices/k1/snapshot`) { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(JPEG) }
      if (req.url === `/api/agents/${ID}/devices/k1/invoke`) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ ok: true, value: JSON.parse(body).capability === 'camera.snapshot' ? { mime: 'image/jpeg', path: '/host/only/pic.jpg' } : { said: true } }))
      }
      res.writeHead(418, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ path: req.url }))
    })
  })
  await new Promise((r) => host.server.listen(0, '127.0.0.1', r))
  host.url = `http://127.0.0.1:${host.server.address().port}`
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-forward-test-')))
  server = await createAgentServer({ port: 0, agentId: ID, ampAgentId: 'amp-id-1', sessionName: 'fwd', workspace: tmp, token: TOKEN, hostUrl: host.url, hostToken: HOST_TOKEN, home: tmp, ampDir: path.join(tmp, 'amp'), tmuxSocket: SOCKET })
  base = `http://127.0.0.1:${(await server.listen(0)).port}`
})

after(async () => {
  await server.close()
  await new Promise((r) => host.server.close(r))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('the agent\'s own call from its machine goes to the host with the host bearer, and the answer comes back', async () => {
  host.seen = []
  const r = await fetch(`${base}/api/agents/${ID}/memory/recall?q=lola&limit=3`)
  assert.equal(r.status, 418)
  assert.deepEqual(await r.json(), { path: `/api/agents/${ID}/memory/recall?q=lola&limit=3` })
  assert.equal(host.seen[0].auth, `Bearer ${HOST_TOKEN}`)
})

test('a POST keeps its body and type; the AMP id in the path becomes the registry id', async () => {
  host.seen = []
  const r = await fetch(`${base}/api/agents/amp-id-1/devices/k1/invoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ capability: 'speaker.say', args: { text: 'hi' } }) })
  assert.equal(r.status, 200)
  assert.deepEqual(await r.json(), { ok: true, value: { said: true } })
  assert.equal(host.seen[0].url, `/api/agents/${ID}/devices/k1/invoke`)
  assert.equal(host.seen[0].type, 'application/json')
  assert.deepEqual(JSON.parse(host.seen[0].body), { capability: 'speaker.say', args: { text: 'hi' } })
})

test('a picture lands in this machine, and the answer names that file', async () => {
  const r = await fetch(`${base}/api/agents/${ID}/devices/k1/invoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ capability: 'camera.snapshot', args: {} }) })
  const { value } = await r.json()
  assert.ok(value.path.startsWith(path.join(tmp, '.aimaestro', 'device-media')), value.path)
  assert.deepEqual(fs.readFileSync(value.path), JPEG)
  assert.equal(fs.statSync(value.path).mode & 0o777, 0o600)
})

test('another agent, another area, a climbing path and a caller off this machine are not forwarded', async () => {
  host.seen = []
  for (const p of [`/api/agents/someone-else/devices`, `/api/agents/${ID}`, `/api/agents/${ID}/wake`, `/api/agents/${ID}/devices/../../x/devices`, `/api/agents/${ID}/devices/%2e%2e/x`]) {
    const r = await fetch(base + p)
    assert.notEqual(r.status, 418, p)
  }
  // From another machine (a proxy header stands for it): the host's own token, still never forwarded
  const r = await fetch(`${base}/api/agents/${ID}/devices`, { headers: { Authorization: `Bearer ${TOKEN}`, 'X-Forwarded-For': '203.0.113.7' } })
  assert.equal(r.status, 404)
  assert.equal(host.seen.length, 0)
})

test('the start line points the skills at this server, never at a secret', () => {
  const line = startLine({ program: 'claude' }, false, require('./agent-server').identityEnv({ agentId: ID, hostUrl: host.url, hostToken: HOST_TOKEN, port: 23000 }))
  assert.match(line, /AIMAESTRO_API='?http:\/\/127\.0\.0\.1:23000'? /)
  assert.match(line, /AIMAESTRO_API_BASE='?http:\/\/127\.0\.0\.1:23000'? /)
  assert.ok(!line.includes(HOST_TOKEN))
  // Without a host, nothing to forward to: the skills keep their own default
  assert.doesNotMatch(startLine({ program: 'claude' }, false, require('./agent-server').identityEnv({ agentId: ID, port: 23000 })), /AIMAESTRO_API/)
})
