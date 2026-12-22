'use strict'
// Run: node --test agent-container/agent-server-canvas.test.js   (after `npm install` in agent-container)
// The remote-agent canvas routes: the agent's own canvas folder only, never a link, with limits.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { createAgentServer } = require('./agent-server')

const TOKEN = 'test-token-' + Math.random().toString(36).slice(2)
const auth = { Authorization: `Bearer ${TOKEN}`, 'X-Forwarded-For': '203.0.113.7' }
let tmp, home, canvas, server, base

const write = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body) }

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-canvas-test-')))
  home = path.join(tmp, 'home')
  canvas = path.join(home, '.aimaestro', 'agents', 'bob', 'canvas')
  write(path.join(canvas, 'reports', 'sales.html'), '<meta name="aap:tags" content="report, weekly"><p>sales</p>')
  write(path.join(canvas, 'form.a2ui.json'), '{"tags":["form"],"messages":[]}')
  write(path.join(canvas, 'notes.txt'), 'not a page')
  write(path.join(canvas, 'huge.html'), 'x'.repeat(8 * 1024 * 1024 + 1))
  write(path.join(home, 'secret.html'), 'outside')
  write(path.join(home, 'elsewhere', 'other.html'), 'outside too')
  write(path.join(home, '.aimaestro', 'agents', 'eve', 'canvas', 'eve.html'), 'another agent')
  fs.symlinkSync(path.join(home, 'secret.html'), path.join(canvas, 'link.html'))
  fs.symlinkSync(path.join(home, 'elsewhere'), path.join(canvas, 'linkdir'))
  server = await createAgentServer({ port: 0, agentId: 'bob', sessionName: 'aim-canvas-test', workspace: tmp, token: TOKEN, ampDir: path.join(tmp, 'amp'), home })
  base = `http://127.0.0.1:${(await server.listen(0)).port}`
})

after(async () => {
  await server.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const get = (p, headers = auth) => fetch(base + p, { headers })
const post = (p, body, headers = auth) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
const file = (f) => get(`/api/canvas?file=${encodeURIComponent(f)}`)
const record = (more = {}) => ({ id: crypto.randomUUID(), timestamp: new Date().toISOString(), canvasFile: 'reports/sales.html', action: 'approve', ...more })

test('the canvas routes refuse off loopback without the token', async () => {
  const off = { 'X-Forwarded-For': '203.0.113.7' }
  for (const p of ['/api/canvas', '/api/canvas?file=reports/sales.html', '/api/canvas/interactions']) assert.equal((await get(p, off)).status, 401, p)
  assert.equal((await post('/api/canvas/interactions', record(), off)).status, 401)
})

test('the list has the pages with their tags, and no link', async () => {
  const { files } = await (await get('/api/canvas')).json()
  assert.deepEqual(files.map((f) => f.path).sort(), ['form.a2ui.json', 'huge.html', 'reports/sales.html'])
  assert.deepEqual(files.find((f) => f.path === 'reports/sales.html').tags.map((t) => t.trim()), ['report', 'weekly'])
  assert.deepEqual(files.find((f) => f.path === 'form.a2ui.json').tags, ['form'])
})

test('a page is served as bytes, never as a page', async () => {
  const res = await file('reports/sales.html')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/octet-stream')
  assert.match(await res.text(), /sales/)
})

test('paths out of the folder, links, other files and large pages are refused', async () => {
  for (const [f, status] of [
    ['../../eve/canvas/eve.html', 400], [path.join(home, 'secret.html'), 400], ['notes.txt', 400], ['', 400],
    ['link.html', 403], ['linkdir/other.html', 403], ['nope.html', 404], ['huge.html', 413],
  ]) assert.equal((await file(f)).status, status, f)
})

test('an interaction is saved in the agent\'s folder, once, and listed newest first', async () => {
  const one = record({ timestamp: '2026-01-01T00:00:00.000Z' })
  const two = record({ timestamp: '2026-01-02T00:00:00.000Z' })
  for (const r of [one, two]) {
    const res = await post('/api/canvas/interactions', r)
    assert.equal(res.status, 201)
    assert.deepEqual(JSON.parse(fs.readFileSync((await res.json()).path, 'utf8')), r)
  }
  assert.equal((await post('/api/canvas/interactions', one)).status, 409)
  const { interactions } = await (await get('/api/canvas/interactions?limit=1')).json()
  assert.deepEqual(interactions.map((i) => i.id), [two.id])
  assert.equal((await post('/api/canvas/interactions', record({ id: '../x' }))).status, 400)
  assert.equal((await post('/api/canvas/interactions', record({ timestamp: '../../x' }))).status, 400)
  assert.equal((await post('/api/canvas/interactions', record({ data: { t: 'x'.repeat(70_000) } }))).status, 413)
})

test('a canvas folder that is a link serves and takes nothing', async () => {
  const kept = canvas + '.kept'
  fs.renameSync(canvas, kept)
  fs.symlinkSync(path.join(home, 'elsewhere'), canvas)
  try {
    assert.equal((await get('/api/canvas')).status, 403)
    assert.equal((await file('other.html')).status, 403)
    assert.equal((await post('/api/canvas/interactions', record())).status, 403)
    assert.deepEqual(fs.readdirSync(path.join(home, 'elsewhere')), ['other.html'])
  } finally {
    fs.unlinkSync(canvas)
    fs.renameSync(kept, canvas)
  }
})

test('no canvas folder yet is an empty list', async () => {
  const kept = canvas + '.kept'
  fs.renameSync(canvas, kept)
  try {
    assert.deepEqual(await (await get('/api/canvas')).json(), { files: [], truncated: false })
    assert.equal((await file('reports/sales.html')).status, 404)
  } finally {
    fs.renameSync(kept, canvas)
  }
})
