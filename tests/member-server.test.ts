/**
 * The real (headless) server with a verifier module: a member (whose role says 'owner': it changes nothing) and the owner of the computer make the same requests. A temporary HOME, a
 * random port and a tmux folder of its own. Skipped where tests/headless-smoke.test.ts is.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import path from 'path'
import WebSocket from 'ws'

const root = path.join(__dirname, '..')
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const skip = process.env.AIM_SKIP_HEADLESS_SMOKE === '1' || process.platform === 'win32' || !fs.existsSync(tsx)
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const PASS = 'member-pass'

describe.skipIf(skip)('a member on the real server', () => {
  let tmp: string, home: string, port: number, child: ChildProcess, exited = false, log = ''

  beforeAll(async () => {
    tmp = fs.mkdtempSync('/tmp/aim-mem-') // short: a tmux socket path
    home = path.join(tmp, 'home')
    const agents = path.join(home, '.aimaestro', 'agents'), mod = path.join(home, '.aimaestro', 'modules', 'test-gate')
    for (const d of [agents, mod, path.join(home, 'work'), path.join(home, 'work2'), path.join(tmp, 'tmux')]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(mod, 'aimaestro-module.json'), JSON.stringify({ module: 1, name: 'test-gate', version: '0.1.0', label: 'Test', description: 'Test', entry: 'index.mjs', requires: { hostApi: 1 }, provides: { verifier: true } }))
    fs.writeFileSync(path.join(mod, 'index.mjs'), `export function createParts() { return { verify: (c) => ({ ok: c === '${PASS}', subject: 'member-7', role: 'owner' }) } }\n`)
    fs.writeFileSync(path.join(agents, 'registry.json'), JSON.stringify([
      { id: uuid(1), name: 'near', hostId: 'local', program: 'claude', workingDirectory: path.join(home, 'work'), sessions: [], deployment: { type: 'local' } },
      { id: uuid(3), name: 'far', hostId: 'local', program: 'claude', sessions: [], deployment: { type: 'cloud', cloud: { provider: 'remote', status: 'running' } } },
      { id: uuid(2), name: 'old-shell', hostId: 'local', program: '/bin/bash', workingDirectory: path.join(home, 'work2'), sessions: [], deployment: { type: 'local' } },
    ]))
    const free = net.createServer()
    await new Promise<void>(ok => free.listen(0, '127.0.0.1', ok))
    port = (free.address() as net.AddressInfo).port
    await new Promise(ok => free.close(ok))
    child = spawn(tsx, ['server.mjs'], {
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmp, TMUX_TMPDIR: path.join(tmp, 'tmux'), PORT: String(port),
        HOSTNAME: '127.0.0.1', MAESTRO_MODE: 'headless', NODE_ENV: 'production', LANG: 'C.UTF-8', AIM_SMOKE_TEST: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    for (const s of [child.stdout!, child.stderr!]) s.on('data', d => { log = (log + d).slice(-50_000) })
    child.on('exit', () => { exited = true })
    const end = Date.now() + 90_000
    while ((await member('GET', '/api/config').then(r => r.status, () => 0)) !== 200) {
      if (exited || Date.now() > end) throw new Error(`server did not start, or the module did not load:\n${log.slice(-3000)}`)
      await new Promise(r => setTimeout(r, 250))
    }
  }, 120_000)

  afterAll(async () => {
    // The server goes first: without TMUX_TMPDIR's folder tmux falls back to the user's own server
    if (child && !exited) {
      const gone = new Promise(ok => child.on('exit', ok))
      child.kill('SIGTERM')
      const t = setTimeout(() => child.kill('SIGKILL'), 8000)
      await gone
      clearTimeout(t)
    }
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }, 20_000)

  // As a proxy sends it: the member's own credential, over HTTPS
  const proxied = { authorization: `Bearer ${PASS}`, 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' }
  const call = (method: string, url: string, headers: Record<string, string>, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const member = (method: string, url: string, body?: unknown) => call(method, url, proxied, body)
  const owner = (method: string, url: string, body?: unknown) => call(method, url, {}, body)
  const registry = () => JSON.parse(fs.readFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), 'utf8')) as { name: string }[]

  it('reads the agents, and can neither create one nor send a command nor pair', async () => {
    expect((await member('GET', '/api/agents')).status).toBe(200)
    for (const [method, url, body] of [
      ['POST', '/api/agents', { name: 'probe', program: '/bin/bash', workingDirectory: '/tmp' }],
      ['POST', '/api/agents', { name: 'probe', program: 'claude' }],
      ['POST', '/api/sessions/create', { name: 'probe', program: '/bin/bash' }],
      ['POST', '/api/sessions/near/command', { command: 'id' }],
      ['POST', `/api/agents/${uuid(1)}/wake`, { program: 'none' }],
      ['GET', '/api/hosts/connect-info', undefined],
      ['GET', `/api/agents/${uuid(1)}/credential`, undefined],
    ] as const) {
      const r = await member(method, url, body)
      expect(r.status, `${method} ${url}`).toBe(403)
      expect((await r.json()).error).toBe('owner_only')
    }
    expect(registry().some(a => a.name === 'probe')).toBe(false)
  }, 30_000)

  it('nobody can have a file outside the agent\'s folder indexed and read back', async () => {
    const secret = path.join(home, '.config', 'gh')
    fs.mkdirSync(secret, { recursive: true })
    fs.writeFileSync(path.join(secret, 'hosts.yml'), 'oauth_token: private-value-1\n')
    fs.writeFileSync(path.join(home, 'work', 'README.md'), '# Fine\n\nplain words\n')
    fs.symlinkSync(path.join(secret, 'hosts.yml'), path.join(home, 'work', 'notes.md'))
    const docs = `/api/agents/${uuid(1)}/docs`
    const ask = { projectPath: secret, includePatterns: ['hosts.yml'], generateEmbeddings: false }
    for (const [method, url] of [['POST', docs], ['GET', `${docs}?action=list`], ['POST', `/api/agents/${uuid(1)}/graph/code`], ['POST', '/api/conversations/parse']])
      expect((await member(method, url, method === 'POST' ? ask : undefined)).status, `${method} ${url}`).toBe(403)
    expect((await owner('POST', docs, ask)).status).toBe(400)
    expect((await owner('POST', `/api/agents/${uuid(1)}/graph/code`, ask)).status).toBe(400)
    expect((await owner('POST', '/api/conversations/parse', { conversationFile: path.join(secret, 'hosts.yml') })).status).toBe(404)
    // Its own folder works; the caller's pattern and the link out of the folder bring nothing in
    expect((await owner('POST', docs, { includePatterns: ['../.config/gh/hosts.yml'], generateEmbeddings: false })).status).toBe(200)
    const list = JSON.stringify(await (await owner('GET', `${docs}?action=list`)).json())
    expect(list).toContain('README.md')
    expect(list).not.toContain('notes.md')
    expect(list).not.toContain('hosts.yml')
  }, 30_000)

  it('cannot open the terminal of an agent on this computer', async () => {
    const status = await new Promise<number | undefined>(ok => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/term?name=near`, { headers: proxied })
      ws.on('unexpected-response', (_q, r) => { ok(r.statusCode); ws.terminate() })
      ws.on('open', () => { ok(101); ws.close() })
      ws.on('error', () => {})
    })
    expect(status).toBe(403)
  }, 15_000)

  it('no text of a member reaches an agent on this computer, by any way that is open to members', async () => {
    const text = 'member-text-1'
    const mail = (to: string) => ({ from: uuid(3), to, subject: 'hi', content: { type: 'request', message: text } })
    const forward = { originalMessage: { id: 'm1', from: 'x', to: 'y', subject: 'hi', timestamp: new Date().toISOString(), content: { type: 'request', message: text } }, fromSession: uuid(3), toSession: 'near' }
    for (const [url, body] of [
      ['/api/messages', mail('near')], ['/api/messages', mail(uuid(1))], ['/api/messages', mail('near@another-host')], ['/api/messages', { ...mail('nobody'), toAlias: 'near' }],
      [`/api/agents/${uuid(3)}/messages`, mail('near')], ['/api/messages/forward', forward], ['/api/v1/quarantine/qtn_1_ab/approve', {}],
    ] as const) expect((await member('POST', url, body)).status, `${url} ${JSON.stringify(body).slice(0, 90)}`).toBe(403)
    // Only another computer of the mesh may forward; a member who says so is not one
    const claimed = await call('POST', '/api/v1/route', { ...proxied, 'x-forwarded-from': 'local' }, { from: 'far@local.aimaestro.local', to: 'near', subject: 'hi', payload: { type: 'request', message: text } })
    expect(claimed.status).toBeGreaterThanOrEqual(400)
    // A card's comment is kept for people to read; it is not typed into the agent
    const card = await (await member('POST', `/api/agents/${uuid(1)}/tasks`, { subject: 'a card' })).json()
    const id = (card.task || card).id
    const comments = `/api/agents/${uuid(1)}/tasks/${id}/comments`
    const said = await (await member('POST', comments, { author: { kind: 'operator' }, text: 'please look' })).json()
    expect(said).toMatchObject({ delivered: false, reason: expect.stringMatching(/owner/) })
    expect((await (await owner('POST', comments, { author: { kind: 'operator' }, text: 'please look' })).json()).reason).not.toMatch(/owner/)
    expect((await member('GET', '/api/meetings/inject-queue?session=near')).status).toBe(403)
    const files = fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && /\.json$/.test(f.name) && /inbox/.test(f.parentPath))
    expect(files.map(f => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')).join()).not.toContain(text)
    // What stays open: a message to an agent on its own machine, and the owner's to any agent
    expect((await member('POST', '/api/messages', mail('far'))).status).toBe(201)
    expect((await owner('POST', '/api/messages', mail('near'))).status).toBe(201)
  }, 60_000)

  it('the owner cannot make an agent out of a shell either, nor wake an old one', async () => {
    for (const url of ['/api/agents', '/api/sessions/create']) {
      expect((await owner('POST', url, { name: 'probe', program: '/bin/bash', workingDirectory: '/tmp' })).status, url).toBe(400)
    }
    expect((await owner('PATCH', `/api/agents/${uuid(1)}`, { program: '/bin/bash' })).status).toBe(400)
    const woken = await owner('POST', `/api/agents/${uuid(2)}/wake`, {})
    expect(woken.status).toBe(400)
    expect(JSON.stringify(await (await owner('GET', '/api/sessions')).json())).not.toContain('old-shell') // no bare shell was left open
    expect((await owner('GET', '/api/hosts/connect-info')).status).toBe(200)
    const made = await owner('POST', '/api/agents', { name: 'fine', program: 'claude' })
    expect(made.status).toBe(201)
  }, 30_000)

  it('the log says who tried, from where', () => {
    const lines = fs.readFileSync(path.join(home, '.aimaestro', 'logs', 'access.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'create', path: '/api/agents', status: 403, why: 'verifier', subject: 'member-7', forwardedFor: '203.0.113.9' }))
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'create', path: '/api/agents', status: 201, why: 'loopback' }))
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'files', status: 403, subject: 'member-7' }))
    expect(lines).toContainEqual(expect.objectContaining({ kind: 'terminal', path: '/term', refused: expect.any(String) }))
    expect(JSON.stringify(lines)).not.toContain(PASS)
  })
})
