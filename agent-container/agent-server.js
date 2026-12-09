#!/usr/bin/env node
/**
 * Agent server
 *
 * Runs INSIDE an agent machine (a container or a microVM) next to the agent's tmux session. It gives the
 * AI Maestro host:
 *   1. GET  /term          the terminal WebSocket (node-pty bridge to tmux), unchanged protocol
 *   2. GET  /health        health and session state
 *   3. /api/*              the remote-agent API: input, capture, status, wake, hibernate, messages, transcripts
 *   4. GET  /healthz       an open liveness probe that says {"ok":true} and nothing else
 *
 * Authentication: every route except /healthz, and the WebSocket upgrade, require
 * `Authorization: Bearer <AGENT_TOKEN>`. Without a token configured the server binds 127.0.0.1 only.
 *
 * The file is also a module: require('./agent-server').createAgentServer(config) builds a server without
 * starting git configuration, tmux or the heartbeat (the tests use it).
 */

'use strict'

const http = require('http')
const fs = require('fs')
const fsp = require('fs/promises')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { execFile } = require('child_process')
const { WebSocketServer } = require('ws')

const VERSION = (() => {
  try { return require('./package.json').version } catch { return '0.0.0' }
})()

const HEARTBEAT_INTERVAL_MS = 60_000
const JSON_BODY_LIMIT = 1024 * 1024            // 1 MB on JSON routes
const TRANSCRIPT_FILE_LIMIT = 50 * 1024 * 1024 // 50 MB per transcript file
const TRANSCRIPT_LIST_LIMIT = 5000
const CAPTURE_LINES_DEFAULT = 200
const CAPTURE_LINES_MAX = 50000
const SUBMIT_DELAY_MS = 150
const MESSAGE_ID_RE = /^[A-Za-z0-9_.-]{1,128}$/
const SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'fish', 'ksh', 'tcsh', 'csh', 'login'])

// ── Program names ───────────────────────────────────────────────────────────
// Same mapping as lib/program-names.ts (matchProgramName / isNoProgramName). Paths to wrappers are not
// accepted here: a remote caller names a program, it does not choose a binary.
const PI_NAMES = new Set(['pi', 'pi-agent', 'pi-coding-agent'])
const COPILOT_NAMES = new Set(['copilot', 'copilot-cli', 'github-copilot', 'github-copilot-cli'])

function isNoProgramName(program) {
  const lower = (program || '').trim().toLowerCase()
  return lower === 'none' || lower === 'terminal'
}

function matchProgramName(program) {
  const lower = (program || '').trim().toLowerCase()
  if (!lower) return null
  if (lower.includes('claude')) return 'claude'
  if (lower.includes('codex')) return 'codex'
  if (lower.includes('aider')) return 'aider'
  if (lower.includes('cursor')) return 'cursor'
  if (lower.includes('gemini')) return 'gemini'
  if (lower.includes('opencode')) return 'opencode'
  if (lower.includes('openclaw')) return 'openclaw'
  if (lower.includes('grok')) return 'grok'
  const whole = lower.replace(/\s+/g, '-')
  if (PI_NAMES.has(whole)) return 'pi'
  if (COPILOT_NAMES.has(whole)) return 'copilot'
  return null
}

/** Single-quote one word for a POSIX shell. */
function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`
}

// ── Small helpers ───────────────────────────────────────────────────────────
function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: 15_000, ...opts }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err) } else resolve(stdout)
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) })
  res.end(data)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0)
    if (declared > JSON_BODY_LIMIT) return reject(new HttpError(413, 'Body too large'))
    const chunks = []
    let size = 0
    let failed = false
    req.on('data', (chunk) => {
      if (failed) return
      size += chunk.length
      if (size > JSON_BODY_LIMIT) {
        failed = true
        reject(new HttpError(413, 'Body too large'))
        req.resume()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (failed) return
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text.trim()) return resolve({})
      try { resolve(JSON.parse(text)) } catch { reject(new HttpError(400, 'Body is not valid JSON')) }
    })
    req.on('error', (err) => { if (!failed) { failed = true; reject(err) } })
  })
}

/** Read AGENT_TOKEN, or the first line of AGENT_TOKEN_FILE. Empty means no token. */
function loadToken(env) {
  if (env.AGENT_TOKEN && env.AGENT_TOKEN.trim()) return env.AGENT_TOKEN.trim()
  if (env.AGENT_TOKEN_FILE) {
    const value = fs.readFileSync(env.AGENT_TOKEN_FILE, 'utf8').trim()
    if (value) return value
    throw new Error(`AGENT_TOKEN_FILE ${env.AGENT_TOKEN_FILE} is empty`)
  }
  return ''
}

function configFromEnv(env = process.env) {
  const agentId = env.AGENT_ID || 'agent-' + Math.random().toString(36).substring(7)
  return {
    port: env.AGENT_PORT !== undefined ? Number(env.AGENT_PORT) : 23000,
    agentId,
    sessionName: env.TMUX_SESSION_NAME || 'agent-session',
    workspace: env.WORKSPACE || '/workspace',
    aiTool: env.AI_TOOL || '',
    token: loadToken(env),
    hostUrl: env.AIMAESTRO_HOST_URL || '',
    hostToken: env.AIMAESTRO_HOST_TOKEN || '',
    ampDir: env.AMP_DIR || path.join(os.homedir(), '.agent-messaging', 'agents', agentId),
    home: os.homedir(),
  }
}

// ── The server ──────────────────────────────────────────────────────────────
function createAgentServer(cfg) {
  const SESSION_NAME = cfg.sessionName
  const TARGET = `${SESSION_NAME}:0.0`
  const tokenDigest = cfg.token ? crypto.createHash('sha256').update(cfg.token).digest() : null
  const home = cfg.home || os.homedir()
  const transcriptRoots = [
    path.join(home, '.claude', 'projects'),
    path.join(home, '.codex', 'sessions'),
    path.join(home, '.gemini'),
  ]

  /**
   * Constant-time bearer check. Both sides are hashed first so the buffers always have equal length and
   * the comparison leaks nothing about the token's length. Without a configured token the server is bound
   * to loopback only and lets local callers in.
   */
  function authorized(req) {
    if (!tokenDigest) return true
    const header = req.headers['authorization'] || ''
    const m = /^Bearer\s+(.+)$/i.exec(header)
    if (!m) return false
    const given = crypto.createHash('sha256').update(m[1].trim()).digest()
    return crypto.timingSafeEqual(given, tokenDigest)
  }

  // ── tmux ──
  async function sessionExists() {
    try { await run('tmux', ['has-session', '-t', `=${SESSION_NAME}`]); return true } catch { return false }
  }

  async function paneInfo() {
    try {
      const out = await run('tmux', ['display-message', '-p', '-t', TARGET,
        '#{pane_current_command}\t#{session_activity}'])
      const [command, activity] = out.trim().split('\t')
      const name = (command || '').replace(/^-/, '')
      return {
        program: name || null,
        running: !!name && !SHELLS.has(name),
        lastActivity: activity ? new Date(Number(activity) * 1000).toISOString() : null,
      }
    } catch {
      return { program: null, running: false, lastActivity: null }
    }
  }

  async function capture(lines, withEscapes) {
    const args = ['capture-pane', '-p', '-J', '-t', TARGET, '-S', `-${lines}`]
    if (withEscapes) args.splice(1, 0, '-e')
    try { return await run('tmux', args) } catch (err) {
      if (withEscapes) return run('tmux', args.filter((a) => a !== '-e'))
      throw err
    }
  }

  async function sendText(text, { enter = true, literal = true } = {}) {
    if (text) await run('tmux', literal ? ['send-keys', '-t', TARGET, '-l', text] : ['send-keys', '-t', TARGET, text])
    if (enter) {
      if (text) await sleep(SUBMIT_DELAY_MS) // a TUI must see the text before the Enter
      await run('tmux', ['send-keys', '-t', TARGET, 'Enter'])
    }
  }

  async function createSession(cwd) {
    await run('tmux', ['new-session', '-d', '-s', SESSION_NAME, '-c', cwd || cfg.workspace])
  }

  // ── Notification, as lib/notification-service.ts formats it for a local agent ──
  function messageRef(id) {
    const alnum = (id || '').replace(/[^a-zA-Z0-9]/g, '')
    return alnum.slice(-8) || 'nomsgid'
  }
  function toSingleLine(text, max) {
    const flat = String(text).replace(/\s+/g, ' ').trim()
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
  }
  const ADDRESS_RE = /^[A-Za-z0-9._-]{1,128}@[A-Za-z0-9._:-]{1,255}$/
  function formatNotification(msg) {
    const env = msg.envelope
    const payload = msg.payload || {}
    const from = typeof env.from === 'string' ? env.from.trim() : ''
    const fromName = (msg.local && msg.local.from_name) || env.fromAlias || from.split('@')[0] || 'unknown'
    const sender = ADDRESS_RE.test(from) ? from : toSingleLine(fromName, 128)
    const priority = env.priority
    const priorityPrefix = priority === 'urgent' ? '🔴 [URGENT] ' : priority === 'high' ? '🟠 [HIGH] ' : ''
    const format = process.env.NOTIFICATION_FORMAT || '[MESSAGE] {subject} — from {from}'
    const line = format.replace('{from}', sender).replace('{subject}', toSingleLine(env.subject || '', 200))
    const body = typeof payload.message === 'string' ? payload.message
      : payload.message != null ? JSON.stringify(payload.message) : ''
    const tail = body ? ` — ${toSingleLine(body, 400)}` : ''
    return `${priorityPrefix}[#${messageRef(env.id)}] ${line}${tail}`
  }

  async function notifySession(msg) {
    if (process.env.NOTIFICATIONS_ENABLED === 'false') return { notified: false, reason: 'disabled' }
    const skip = (process.env.NOTIFICATION_SKIP_TYPES || 'system,heartbeat').split(',')
    const type = msg.payload && msg.payload.type
    if (type && skip.includes(type)) return { notified: false, reason: `skipped type ${type}` }
    if (!(await sessionExists())) return { notified: false, reason: 'no session' }
    const text = formatNotification(msg)
    // A program in the pane takes the text as a prompt; a bare shell would run it, so wrap it in echo.
    const { running } = await paneInfo()
    await sendText(running ? text : `echo ${shellQuote(text)}`)
    return { notified: true }
  }

  // ── Transcripts ──
  async function realRoots() {
    const out = []
    for (const r of transcriptRoots) {
      try { out.push(await fsp.realpath(r)) } catch { /* absent root */ }
    }
    return out
  }

  async function listTranscripts() {
    const files = []
    for (const root of transcriptRoots) {
      const stack = [root]
      while (stack.length && files.length < TRANSCRIPT_LIST_LIMIT) {
        const dir = stack.pop()
        let entries
        try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { continue }
        for (const e of entries) {
          const p = path.join(dir, e.name)
          if (e.isDirectory()) stack.push(p)            // symlinks are neither followed nor listed
          else if (e.isFile()) {
            try {
              const st = await fsp.stat(p)
              files.push({ path: path.relative(home, p), size: st.size, mtime: st.mtime.toISOString() })
            } catch { /* vanished */ }
            if (files.length >= TRANSCRIPT_LIST_LIMIT) break
          }
        }
      }
    }
    files.sort((a, b) => (a.mtime < b.mtime ? 1 : -1))
    return files
  }

  /** Resolve a HOME-relative path; null unless the real path stays inside a transcript root. */
  async function resolveTranscript(rel) {
    if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel)) return null
    if (rel.split(/[\\/]/).includes('..')) return null
    let real
    try { real = await fsp.realpath(path.join(home, rel)) } catch { return null }
    const roots = await realRoots()
    return roots.some((r) => real.startsWith(r + path.sep)) ? real : null
  }

  // ── Routes ──
  async function handle(req, res) {
    const url = new URL(req.url, 'http://agent.invalid')
    const route = `${req.method} ${url.pathname}`

    if (route === 'GET /healthz') return sendJson(res, 200, { ok: true })
    if (!authorized(req)) return sendJson(res, 401, { error: 'Unauthorized' })

    switch (route) {
      case 'GET /health': {
        const exists = await sessionExists()
        const info = exists ? await paneInfo() : { program: null, running: false }
        return sendJson(res, 200, {
          status: 'healthy',
          agentId: cfg.agentId,
          version: VERSION,
          session: { exists },
          program: { name: info.program, running: info.running },
        })
      }

      case 'GET /': {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        return res.end(`AI Maestro Agent: ${cfg.agentId}\n`)
      }

      case 'POST /api/input': {
        const body = await readJsonBody(req)
        if (typeof body.text !== 'string') throw new HttpError(400, 'text must be a string')
        if (!(await sessionExists())) throw new HttpError(409, 'No session')
        await sendText(body.text, { enter: body.enter !== false, literal: body.literal !== false })
        return sendJson(res, 200, { ok: true })
      }

      case 'GET /api/capture': {
        const n = Number(url.searchParams.get('lines') || CAPTURE_LINES_DEFAULT)
        const lines = Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 1), CAPTURE_LINES_MAX) : CAPTURE_LINES_DEFAULT
        if (!(await sessionExists())) throw new HttpError(409, 'No session')
        return sendJson(res, 200, { text: await capture(lines, false) })
      }

      case 'GET /api/status': {
        const exists = await sessionExists()
        const info = exists ? await paneInfo() : { program: null, running: false, lastActivity: null }
        return sendJson(res, 200, { session: exists, program: info.program, running: info.running, lastActivity: info.lastActivity })
      }

      case 'POST /api/wake': {
        const body = await readJsonBody(req)
        const name = typeof body.program === 'string' ? body.program : ''
        const none = isNoProgramName(name)
        const command = none ? null : matchProgramName(name)
        if (!none && !command) throw new HttpError(400, `Unknown program: ${toSingleLine(name, 64)}`)
        const args = body.args === undefined ? [] : body.args
        if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || /[\x00-\x1f\x7f]/.test(a))) {
          throw new HttpError(400, 'args must be an array of single-line strings')
        }
        let cwd = null
        if (body.cwd !== undefined) {
          if (typeof body.cwd !== 'string' || !path.isAbsolute(body.cwd)) throw new HttpError(400, 'cwd must be an absolute path')
          let st
          try { st = await fsp.stat(body.cwd) } catch { st = null }
          if (!st || !st.isDirectory()) throw new HttpError(400, 'cwd is not a directory')
          cwd = body.cwd
        }
        const existed = await sessionExists()
        if (!existed) await createSession(cwd)
        if (!command) return sendJson(res, 200, { started: !existed, program: 'none' })
        if ((await paneInfo()).running) return sendJson(res, 200, { started: false, program: command, reason: 'A program is already running' })
        // CI is unset so the program sees an interactive environment (the image sets CI=true for its build).
        const cd = existed && cwd ? `cd ${shellQuote(cwd)} && ` : ''
        const line = `${cd}unset CI && ${[command, ...args.map(shellQuote)].join(' ')}`
        await sendText(line)
        return sendJson(res, 200, { started: true, program: command })
      }

      case 'POST /api/hibernate': {
        if (!(await sessionExists())) return sendJson(res, 200, { stopped: false })
        for (const client of [...sessions.values()].flatMap((s) => [...s.clients])) client.close(1000, 'Hibernated')
        await run('tmux', ['kill-session', '-t', `=${SESSION_NAME}`])
        return sendJson(res, 200, { stopped: true })
      }

      case 'POST /api/messages': {
        const msg = await readJsonBody(req)
        const id = msg && msg.envelope && msg.envelope.id
        if (typeof id !== 'string' || !MESSAGE_ID_RE.test(id) || id.startsWith('.')) {
          throw new HttpError(400, 'envelope.id is missing or not a safe id')
        }
        const inbox = path.join(cfg.ampDir, 'messages', 'inbox')
        await fsp.mkdir(inbox, { recursive: true })
        const finalPath = path.join(inbox, `${id}.json`)
        const tmpPath = path.join(inbox, `.${id}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
        await fsp.writeFile(tmpPath, JSON.stringify(msg, null, 2), { mode: 0o600 })
        await fsp.rename(tmpPath, finalPath)
        let notified = false
        try { notified = (await notifySession(msg)).notified } catch (err) {
          console.error(`✗ Notification for ${id} failed: ${err.message}`)
        }
        return sendJson(res, 200, { delivered: true, id, notified })
      }

      case 'GET /api/transcripts':
        return sendJson(res, 200, await listTranscripts())

      case 'GET /api/transcripts/file': {
        const real = await resolveTranscript(url.searchParams.get('path'))
        if (!real) return sendJson(res, 404, { error: 'Not found' })
        const st = await fsp.stat(real)
        if (!st.isFile()) return sendJson(res, 404, { error: 'Not found' })
        if (st.size > TRANSCRIPT_FILE_LIMIT) return sendJson(res, 413, { error: 'File larger than 50 MB' })
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size })
        fs.createReadStream(real, { start: 0, end: Math.max(st.size - 1, 0) }).pipe(res)
        return
      }

      default:
        return sendJson(res, 404, { error: 'Not found' })
    }
  }

  const httpServer = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500
      if (status === 500) console.error(`✗ ${req.method} ${req.url}: ${err.message}`)
      if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Internal error' : err.message })
      else res.destroy()
    })
  })

  // ── Terminal WebSocket ──
  const wss = new WebSocketServer({ noServer: true })
  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://agent.invalid')
    if (pathname !== '/term') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    if (!authorized(req)) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  // Active PTY sessions (shared across multiple WebSocket clients)
  const sessions = new Map()

  function sendHistory(ws, label) {
    capture(50000, true)
      .then((stdout) => {
        if (stdout && ws.readyState === 1) {
          ws.send(stdout)
          console.log(`  ✓ Sent ${stdout.length} bytes of ${label} to client`)
        }
      })
      .catch((err) => console.error(`  ✗ Failed to capture pane:`, err.message))
  }

  wss.on('connection', (ws, req) => {
    console.log(`\n[${new Date().toISOString()}] New WebSocket connection from ${req.socket.remoteAddress}`)

    let ptyProcess = null
    const sessionKey = SESSION_NAME

    // Filled by the deferred-spawn block below for new sessions; null for reused sessions.
    // pendingInput buffers 'input' messages that arrive before the first 'resize' triggers spawn.
    // initFallbackTimer is cleared on close to avoid phantom-PTY leak if ws disconnects pre-spawn.
    let deferredSpawn = null
    let initFallbackTimer = null
    const pendingInput = []

    if (sessions.has(sessionKey)) {
      const sessionData = sessions.get(sessionKey)
      ptyProcess = sessionData.pty
      sessionData.clients.add(ws)
      console.log(`  → Reusing existing PTY; clients: ${sessionData.clients.size}`)
      sendHistory(ws, 'history')
    } else {
      // Defer PTY spawn until the client's first resize gives the real viewport size, so TUIs do not
      // render at 80x24 and then jump (broken-line wrap on first paint).
      const spawnPty = (cols, rows) => {
        if (sessions.has(sessionKey)) return  // already spawned by a sibling connect
        if (initFallbackTimer) { clearTimeout(initFallbackTimer); initFallbackTimer = null }
        console.log(`  → Spawning PTY at ${cols}x${rows}`)

        const pty = require('node-pty')
        ptyProcess = pty.spawn('tmux', ['attach-session', '-t', sessionKey], {
          name: 'xterm-256color', cols, rows, cwd: cfg.workspace, env: process.env,
        })
        sessions.set(sessionKey, { pty: ptyProcess, clients: new Set([ws]) })

        setTimeout(() => sendHistory(ws, 'initial content'), 150) // wait for tmux attach

        ptyProcess.onData((data) => {
          const sessionData = sessions.get(sessionKey)
          if (!sessionData) return
          sessionData.clients.forEach((client) => {
            if (client.readyState === 1) {
              try { client.send(data) } catch (err) { console.error(`  ✗ Error sending to client:`, err.message) }
            }
          })
        })

        ptyProcess.onExit(({ exitCode, signal }) => {
          console.log(`\n[${new Date().toISOString()}] PTY exited (code ${exitCode}, signal ${signal})`)
          const sessionData = sessions.get(sessionKey)
          if (sessionData) {
            sessionData.clients.forEach((client) => { if (client.readyState === 1) client.close(1000, 'PTY exited') })
          }
          sessions.delete(sessionKey)
        })

        if (pendingInput.length > 0) {
          pendingInput.forEach((chunk) => ptyProcess.write(chunk))
          pendingInput.length = 0
        }
      }

      // Fallback: legacy clients that never send resize get the historical 80x24.
      initFallbackTimer = setTimeout(() => spawnPty(80, 24), 500)
      deferredSpawn = spawnPty
    }

    ws.on('message', (message) => {
      let data
      try { data = JSON.parse(message.toString()) } catch { data = undefined }
      if (data && typeof data === 'object') {
        if (data.type === 'input' && typeof data.data === 'string') {
          if (ptyProcess) ptyProcess.write(data.data)
          else pendingInput.push(data.data)
        } else if (data.type === 'resize') {
          const cols = Number(data.cols), rows = Number(data.rows)
          if (!(cols > 0 && rows > 0)) return
          if (ptyProcess) ptyProcess.resize(cols, rows)
          else if (deferredSpawn) deferredSpawn(cols, rows)
        } else if (data.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }))
        } else if (data.type === 'set-logging') {
          // Logging control: not supported in the agent server yet.
        }
        return
      }
      // Not JSON: raw terminal input.
      const msgStr = message.toString()
      if (!ptyProcess) { pendingInput.push(msgStr); return }
      ptyProcess.write(msgStr)
    })

    ws.on('close', () => {
      if (initFallbackTimer) { clearTimeout(initFallbackTimer); initFallbackTimer = null }
      const sessionData = sessions.get(sessionKey)
      if (sessionData) {
        sessionData.clients.delete(ws)
        if (sessionData.clients.size === 0) {
          // No clients left: clean up after a 30 s grace period.
          setTimeout(() => {
            const current = sessions.get(sessionKey)
            if (current && current.clients.size === 0) {
              current.pty.kill()
              sessions.delete(sessionKey)
            }
          }, 30000)
        }
      }
    })

    ws.on('error', (error) => console.error(`WebSocket error:`, error.message))

    ws.send(JSON.stringify({ type: 'connected', agentId: cfg.agentId, sessionName: SESSION_NAME }))
  })

  /** Bind 0.0.0.0 only with a token; otherwise loopback. Resolves with the bound address. */
  function listen(port = cfg.port) {
    const host = tokenDigest ? '0.0.0.0' : '127.0.0.1'
    if (!tokenDigest) {
      console.warn('⚠ No AGENT_TOKEN or AGENT_TOKEN_FILE set: binding 127.0.0.1 only. ' +
        'The AI Maestro host cannot reach this agent until a token is configured.')
    }
    return new Promise((resolve, reject) => {
      httpServer.once('error', reject)
      httpServer.listen(port, host, () => resolve(httpServer.address()))
    })
  }

  function close() {
    sessions.forEach((s) => {
      s.clients.forEach((c) => c.close(1000, 'Server shutting down'))
      try { s.pty.kill() } catch { /* already gone */ }
    })
    sessions.clear()
    wss.clients.forEach((c) => c.terminate())
    return new Promise((resolve) => httpServer.close(() => resolve()))
  }

  return { httpServer, listen, close, sessionExists, createSession, sendText }
}

// ── Startup tasks (only when run as a program) ─────────────────────────────
async function configureGit() {
  try {
    const gitUserName = process.env.GIT_USER_NAME || 'AI Maestro Agent'
    const gitUserEmail = process.env.GIT_USER_EMAIL || 'agent@23blocks.com'
    const githubToken = process.env.GITHUB_TOKEN
    await run('git', ['config', '--global', 'user.name', gitUserName])
    await run('git', ['config', '--global', 'user.email', gitUserEmail])
    console.log(`✓ Configured git user: ${gitUserName} <${gitUserEmail}>`)
    if (githubToken) {
      await run('git', ['config', '--global', 'credential.helper', 'cache --timeout=86400'])
      await run('git', ['config', '--global', `url.https://${githubToken}@github.com/.insteadOf`, 'https://github.com/'])
      console.log(`✓ Configured GitHub authentication with token`)
    } else {
      console.log(`⚠ No GITHUB_TOKEN provided - git push will not work`)
    }
  } catch (err) {
    console.error(`✗ Failed to configure git:`, err.message)
  }
}

async function initializeTmuxSession(cfg, server) {
  if (await server.sessionExists()) {
    console.log(`✓ tmux session "${cfg.sessionName}" already exists`)
    return
  }
  try {
    await server.createSession()
    console.log(`✓ Created tmux session: ${cfg.sessionName}`)
    // CI is unset so the AI tool sees an interactive environment: the Dockerfile sets CI=true for its
    // build, and gemini-cli and Claude Code both degrade when they see it.
    if (cfg.aiTool) {
      await server.sendText(`unset CI && ${cfg.aiTool}`)
      console.log(`✓ Started ${cfg.aiTool} in session (with CI unset)`)
    }
  } catch (err) {
    console.error(`✗ Failed to create tmux session:`, err.message)
  }
}

// Periodic heartbeat so the host's agent list reports this agent online.
function startHeartbeat(cfg) {
  if (!cfg.hostUrl) {
    console.log(`ℹ AIMAESTRO_HOST_URL not set — heartbeat disabled`)
    return null
  }
  const url = `${cfg.hostUrl.replace(/\/$/, '')}/api/agents/${encodeURIComponent(cfg.agentId)}/heartbeat`
  const headers = { 'Content-Type': 'application/json' }
  if (cfg.hostToken) headers.Authorization = `Bearer ${cfg.hostToken}`
  else console.warn(`⚠ AIMAESTRO_HOST_TOKEN not set — heartbeat carries no credential`)
  console.log(`ℹ Heartbeat enabled: POST ${url} every ${HEARTBEAT_INTERVAL_MS / 1000}s`)
  let lastErrorMessage = null
  const beat = async () => {
    try {
      const res = await fetch(url, {
        method: 'POST', headers, body: JSON.stringify({ status: 'active' }), signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      if (lastErrorMessage) { console.log(`✓ Heartbeat recovered`); lastErrorMessage = null }
    } catch (err) {
      const msg = err.message || String(err)
      if (msg !== lastErrorMessage) { console.error(`✗ Heartbeat failed: ${msg}`); lastErrorMessage = msg }
    }
  }
  beat()
  return setInterval(beat, HEARTBEAT_INTERVAL_MS)
}

async function main() {
  const cfg = configFromEnv()
  console.log(`AI Maestro agent server ${VERSION}\n  Agent ID: ${cfg.agentId}\n  Session:  ${cfg.sessionName}\n  Workspace: ${cfg.workspace}`)
  const server = createAgentServer(cfg)
  const addr = await server.listen()
  console.log(`✓ Agent server listening on ${addr.address}:${addr.port} (auth: ${cfg.token ? 'bearer token' : 'none, loopback only'})`)
  await configureGit()
  await initializeTmuxSession(cfg, server)
  const heartbeatTimer = startHeartbeat(cfg)

  process.on('SIGTERM', async () => {
    console.log('\nReceived SIGTERM, shutting down gracefully...')
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    await server.close()
    process.exit(0)
  })
  process.on('SIGINT', () => process.exit(0))
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`✗ Agent server failed to start: ${err.message}`)
    process.exit(1)
  })
}

module.exports = { createAgentServer, configFromEnv, matchProgramName, isNoProgramName }
