/**
 * The WebSockets of the real (headless) server: a temporary HOME, a random port, a tmux server of its own and a fake
 * second host on loopback. Skipped where tests/headless-smoke.test.ts is.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, execFileSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import http from 'http'
import net from 'net'
import path from 'path'
import WebSocket, { WebSocketServer } from 'ws'

const root = path.join(__dirname, '..')
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const skip = process.env.AIM_SKIP_HEADLESS_SMOKE === '1' || process.platform === 'win32' || !fs.existsSync(tsx)
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true } catch { return false } })()

const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`
const PEER_TOKEN = 'peer-access-token'

describe.skipIf(skip)('WebSockets of the real server', () => {
  let tmp: string, port: number, child: ChildProcess, exited = false, log = ''
  let peer: http.Server
  const peerUpgrades: { url: string; auth?: string }[] = []

  beforeAll(async () => {
    // /tmp: a tmux socket path must stay short
    tmp = fs.mkdtempSync('/tmp/aim-sock-')
    const home = path.join(tmp, 'home')
    const agents = path.join(home, '.aimaestro', 'agents')
    for (const d of [agents, path.join(home, 'work'), path.join(tmp, 'tmux')]) fs.mkdirSync(d, { recursive: true })

    // The other host asks for an access token
    peer = http.createServer((_q, r) => { r.statusCode = 404; r.end() })
    const peerWs = new WebSocketServer({ noServer: true })
    peer.on('upgrade', (q, s, h) => {
      peerUpgrades.push({ url: q.url!, auth: q.headers.authorization })
      if (q.headers.authorization !== `Bearer ${PEER_TOKEN}`) return s.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
      peerWs.handleUpgrade(q, s, h, ws => ws.send('hello from the other host'))
    })
    await new Promise<void>(ok => peer.listen(0, '127.0.0.1', ok))
    const peerPort = (peer.address() as net.AddressInfo).port
    fs.writeFileSync(path.join(home, '.aimaestro', 'hosts.json'), JSON.stringify({
      hosts: [{ id: 'other-host', name: 'Other', url: `http://127.0.0.1:${peerPort}`, enabled: true, token: PEER_TOKEN }],
    }))
    fs.writeFileSync(path.join(agents, 'registry.json'), JSON.stringify([
      { id: uuid(1), name: 'boxed', hostId: 'local', program: 'claude', workingDirectory: path.join(home, 'work'), sessions: [],
        deployment: { type: 'cloud', cloud: { provider: 'local-container', websocketUrl: `ws://127.0.0.1:${peerPort}/term` } } },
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
    while (!(await fetch(`http://127.0.0.1:${port}/api/config`).then(() => true, () => false))) {
      if (exited || Date.now() > end) throw new Error(`server did not start:\n${log.slice(-3000)}`)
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
    peer?.close()
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  }, 20_000)

  /** Opens a socket; `first` is sent the moment it opens. Collects frames until `done` says so, the close, or a timeout */
  function talk(url: string, first: unknown, done: (frames: any[]) => boolean, ms = 8000) {
    return new Promise<{ frames: any[]; code?: number; ws: WebSocket }>(resolve => {
      const frames: any[] = []
      const ws = new WebSocket(`ws://127.0.0.1:${port}${url}`)
      const t = setTimeout(() => resolve({ frames, ws }), ms)
      const finish = (code?: number) => { clearTimeout(t); resolve({ frames, code, ws }) }
      ws.on('open', () => { if (first) ws.send(JSON.stringify(first)) })
      ws.on('message', d => {
        let f: any
        try { f = JSON.parse(String(d)) } catch { f = String(d) }
        frames.push(f)
        if (done(frames)) finish()
      })
      ws.on('close', code => finish(code))
      ws.on('error', () => {})
    })
  }
  const has = (type: string) => (frames: any[]) => frames.some(f => f?.type === type)

  it('sends the access token of another host on its terminal and its chat', async () => {
    for (const q of ['', '&chatOnly=1']) {
      peerUpgrades.length = 0
      const { frames, ws } = await talk(`/term?name=faraway&host=other-host${q}`, null, f => f.includes('hello from the other host'))
      ws.close()
      const up = peerUpgrades.find(u => u.url.startsWith('/term'))
      expect(up?.auth).toBe(`Bearer ${PEER_TOKEN}`)
      expect(frames).toContain('hello from the other host')
      expect(JSON.stringify(frames)).not.toContain(PEER_TOKEN)
    }
    expect(log).not.toContain(PEER_TOKEN)
  }, 20_000)

  it('hears a frame sent the moment /v1/ws opens', async () => {
    const { frames, code } = await talk('/v1/ws', { type: 'auth', token: 'amp_live_sk_wrong' }, () => false)
    expect(frames).toEqual([{ type: 'error', error: 'unauthorized', message: 'Invalid API key' }])
    expect(code).toBe(4001)
  }, 15_000)

  it('refuses a stream for an agent that does not live on this computer', async () => {
    const { frames, code } = await talk(`/stream-chat?name=boxed`, null, () => false)
    expect(frames[0]).toMatchObject({ type: 'stream:error', code: 'runtime_conflict' })
    expect(frames[0].error).toContain('container')
    expect(code).toBe(1008)
  }, 15_000)

  it('says why the chat of a container agent cannot send, on both sockets', async () => {
    for (const q of ['&chatOnly=1', '']) {
      const { frames, ws } = await talk(`/term?name=boxed${q}`, { type: 'chat:send', message: 'hi' }, has('chat:error'))
      ws.close()
      expect(frames.find(f => f.type === 'chat:sendFailed'), q).toMatchObject({ message: 'hi', error: expect.stringContaining('container') })
      expect(frames.some(f => f.type === 'chat:sent')).toBe(false)
    }
  }, 20_000)

  it.skipIf(!hasTmux)('a chat opened before the terminal outlives it and follows the agent into the next one', async () => {
    const sock = path.join(tmp, 'tmux', `tmux-${process.getuid!()}`, 'default')
    fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 })
    const env = { ...process.env, TMUX: undefined } as unknown as NodeJS.ProcessEnv
    const start = () => execFileSync('tmux', ['-S', sock, '-f', '/dev/null', 'new-session', '-d', '-s', 'solo', '/bin/sh'], { env })
    start()
    // tmux names the new pane's program a moment later
    const program = () => execFileSync('tmux', ['-S', sock, 'display-message', '-p', '-t', 'solo', '#{pane_current_command}'], { env }).toString().trim()
    for (let i = 0; i < 50 && program() !== 'sh'; i++) await new Promise(r => setTimeout(r, 100))
    const chat = await talk('/term?name=solo&chatOnly=1', { type: 'chat:send', message: 'run me in no shell' }, has('chat:sendFailed'), 15_000)
    // A bare shell is still refused (chatPreflight)
    expect(chat.frames.find(f => f.type === 'chat:sendFailed'), `${program()} ${JSON.stringify(chat.frames).slice(0, 500)}`).toBeTruthy()

    for (let round = 0; round < 2; round++) {
      if (round) start()
      chat.frames.length = 0
      const term = await talk('/term?name=solo', null, has('history-complete'))
      const closed = new Promise<number>(ok => term.ws.on('close', c => ok(c)))
      // The quotes keep the word from the echo of the command; the chat hears what the terminal of a later session does
      term.ws.send(`printf '[1/4''18] step\\n'\r`)
      const end = Date.now() + 5000
      const activity = () => chat.frames.find(f => f.type === 'chat:activity' && f.data)
      while (!activity() && Date.now() < end) await new Promise(r => setTimeout(r, 50))
      expect(activity()?.data, `round ${round}`).toMatchObject({ label: 'Thinking' })
      term.ws.send('exit\r')
      expect(await closed).toBe(1000)
      expect(chat.ws.readyState).toBe(WebSocket.OPEN)
    }
    chat.ws.close()
  }, 60_000)
})
