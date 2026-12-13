'use strict'
// Run: node --test agent-container/agent-server-parts.test.js
// F162: the agent type's parts (a stand-in for the private Jarvis module) run in the agent's machine. No tmux session is started.

const { test, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { createAgentServer } = require('./agent-server')

const TOKEN = 'agent-token-' + crypto.randomBytes(6).toString('hex')
const HOST_TOKEN = 'host-token-' + crypto.randomBytes(6).toString('hex')
const ID = '11111111-2222-4333-8444-666666666666'
const SOCKET = `aim-parts-test-${process.pid}-${crypto.randomBytes(3).toString('hex')}`

let tmp, server, base
const host = { calls: [], agent: { id: ID, name: 'lola', type: 'jarvis', brain: { cerebellum: 'when-used' }, workingDirectory: '/host/folder' }, server: null, url: '' }

// A module as a host would load it: a manifest and createParts(host), using only host.agentParts
const MODULE = `
export async function createParts(host) {
  globalThis.__partsHost = host
  return {
    async handleReady(agent, turn) {
      globalThis.__turn = { agent, turn }
      globalThis.__said = await host.agentParts.say(agent.id, turn.deviceKey, 'hello')
      turn.fallback?.()
      return true
    },
    ensure(agent) { globalThis.__ensured = agent.id },
    async prepare() {},
  }
}
`

before(async () => {
  host.server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const send = (status, b) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)) }
      if (req.url !== `/api/agents/${ID}/parts` || req.method !== 'POST') return send(404, { error: 'not_found' })
      if (req.headers.authorization !== `Bearer ${HOST_TOKEN}`) return send(401, { error: 'unauthorized' })
      const { op, args } = JSON.parse(body)
      host.calls.push({ op, args })
      if (op === 'agent') return send(200, { value: { agent: host.agent, config: { model: 'acme-fast' } } })
      if (op === 'say') return send(200, { value: { played: true } })
      return send(200, { value: null })
    })
  })
  await new Promise((r) => host.server.listen(0, '127.0.0.1', r))
  host.url = `http://127.0.0.1:${host.server.address().port}`
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-parts-test-')))
  const mod = path.join(tmp, 'modules', 'acme-parts')
  fs.mkdirSync(mod, { recursive: true })
  fs.writeFileSync(path.join(mod, 'aimaestro-module.json'), JSON.stringify({ module: 1, name: 'acme-parts', entry: 'index.mjs', requires: { hostApi: 1 }, provides: { agentTypeParts: ['jarvis'] } }))
  fs.writeFileSync(path.join(mod, 'index.mjs'), MODULE)
  fs.mkdirSync(path.join(tmp, 'ws'))
  server = await createAgentServer({ port: 0, agentId: ID, sessionName: 'parts', workspace: path.join(tmp, 'ws'), token: TOKEN, hostUrl: host.url, hostToken: HOST_TOKEN, home: tmp, ampDir: path.join(tmp, 'amp'), modulesDir: path.join(tmp, 'modules'), tmuxSocket: SOCKET })
  base = `http://127.0.0.1:${(await server.listen(0)).port}`
})

after(async () => {
  await server.close()
  await new Promise((r) => host.server.close(r))
  fs.rmSync(tmp, { recursive: true, force: true })
})

beforeEach(() => { host.calls = [] })

const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, 'X-Forwarded-For': '203.0.113.7' }, body: JSON.stringify(body) })

test('a turn goes to the module here, in this machine\'s folder; its say and its fallback reach the host as this agent', async () => {
  const r = await post('/api/parts/turn', { deviceKey: 'k1', deviceName: 'kitchen', text: 'hola', source: 'voice', person: 'Ana', fallbackId: 'fb-12345678', extra: 'ignored' })
  assert.deepEqual(await r.json(), { taken: true })
  const { agent, turn } = globalThis.__turn
  assert.equal(agent.id, ID)
  assert.equal(agent.workingDirectory, path.join(tmp, 'ws'))
  assert.deepEqual({ ...turn, fallback: typeof turn.fallback }, { deviceKey: 'k1', deviceName: 'kitchen', text: 'hola', source: 'voice', person: 'Ana', fallback: 'function' })
  assert.deepEqual(globalThis.__said, { played: true })
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(host.calls.filter((c) => c.op !== 'agent'), [{ op: 'say', args: [ID, 'k1', 'hello'] }, { op: 'fallback', args: ['fb-12345678'] }])
  // The module gets the host API shape: version 1 and the agent parts, with the type's config from the host
  const h = globalThis.__partsHost
  assert.equal(h.apiVersion, 1)
  assert.deepEqual(h.agentParts.configFor(agent), { model: 'acme-fast' })
  assert.equal(h.agentParts.agentEnv.ready({ id: ID }), true)
  assert.equal(h.agentParts.agentEnv.env().AIMAESTRO_HOST_TOKEN, undefined)
})

test('ensure starts it; status says the parts run here', async () => {
  assert.deepEqual(await (await post('/api/parts/ensure', {})).json(), { ok: true })
  assert.equal(globalThis.__ensured, ID)
  const st = await (await fetch(`${base}/api/status`, { headers: { Authorization: `Bearer ${TOKEN}`, 'X-Forwarded-For': '203.0.113.7' } })).json()
  assert.ok(st.features.includes('parts'))
})

test('a turn without text is refused; the route needs the token', async () => {
  assert.equal((await post('/api/parts/turn', { deviceKey: 'k1' })).status, 400)
  const r = await fetch(`${base}/api/parts/turn`, { method: 'POST', headers: { 'X-Forwarded-For': '203.0.113.7' }, body: '{}' })
  assert.equal(r.status, 401)
})

test('findPartsModule: only a valid manifest whose entry stays in its folder', async () => {
  const { findPartsModule } = await import(path.join(__dirname, 'lib', 'parts-host.mjs'))
  const dir = path.join(tmp, 'other-modules')
  const write = (name, m) => { fs.mkdirSync(path.join(dir, name), { recursive: true }); fs.writeFileSync(path.join(dir, name, 'aimaestro-module.json'), JSON.stringify(m)) }
  write('a-escape', { module: 1, entry: '../x.mjs', requires: { hostApi: 1 }, provides: { agentTypeParts: ['jarvis'] } })
  write('b-old-api', { module: 1, entry: 'i.mjs', requires: { hostApi: 2 }, provides: { agentTypeParts: ['jarvis'] } })
  write('c-meetings', { module: 1, entry: 'i.mjs', requires: { hostApi: 1 }, provides: { routes: ['/meet'] } })
  assert.match(findPartsModule(dir).why, /no module/)
  write('d-good', { module: 1, name: 'good', entry: 'aimaestro/index.mjs', requires: { hostApi: 1 }, provides: { agentTypeParts: ['jarvis'] } })
  assert.deepEqual(findPartsModule(dir), { name: 'good', folder: path.join(dir, 'd-good'), entry: path.join(dir, 'd-good', 'aimaestro', 'index.mjs') })
  assert.match(findPartsModule(path.join(tmp, 'none')).why, /no modules folder/)
})
