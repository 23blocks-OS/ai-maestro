#!/usr/bin/env node
/**
 * Agent server
 *
 * Runs INSIDE an agent container next to the agent's tmux session and gives the AI Maestro host:
 *   - GET /term    the terminal WebSocket (node-pty bridge to tmux), unchanged protocol
 *   - GET /health  an open liveness probe that answers {"status":"ok"} and nothing else
 *
 * Access (the F058 model, lib/access-token.mjs): the network is the trust boundary, so a request from loopback needs
 * no token. Every other request needs `Authorization: Bearer <AGENT_TOKEN>`, compared in constant time
 * (sameToken). The server listens beyond loopback only when a token is configured; without one it binds
 * 127.0.0.1. Browsers are held to the dashboard's Origin on the WebSocket upgrade (lib/origin-guard.mjs).
 *
 * lib/access-token.mjs and lib/origin-guard.mjs are copies of the repository's lib/ files, because the image is
 * built from this folder; tests/agent-container-libs.test.ts fails when they drift.
 *
 * The file is also a module: require('./agent-server').createAgentServer(config) builds a server without starting
 * git configuration, tmux or the heartbeat (the tests use it).
 */

'use strict'

const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFile } = require('child_process')
const { WebSocketServer } = require('ws')

const HEARTBEAT_INTERVAL_MS = 60_000

let libs = null
async function loadLibs() {
  if (!libs) {
    const [access, origin] = await Promise.all([
      import(path.join(__dirname, 'lib', 'access-token.mjs')),
      import(path.join(__dirname, 'lib', 'origin-guard.mjs')),
    ])
    libs = { access, origin }
  }
  return libs
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: 15_000, ...opts }, (err, stdout) => {
      if (err) reject(err); else resolve(stdout)
    })
  })
}

/** AGENT_TOKEN, else the first line of AGENT_TOKEN_FILE. Empty means no token. */
function loadToken(env) {
  if (env.AGENT_TOKEN && env.AGENT_TOKEN.trim()) return env.AGENT_TOKEN.trim()
  if (env.AGENT_TOKEN_FILE) {
    const value = fs.readFileSync(env.AGENT_TOKEN_FILE, 'utf8').split('\n')[0].trim()
    if (value) return value
    throw new Error(`AGENT_TOKEN_FILE ${env.AGENT_TOKEN_FILE} is empty`)
  }
  return ''
}

function configFromEnv(env = process.env) {
  return {
    port: env.AGENT_PORT !== undefined ? Number(env.AGENT_PORT) : 23000,
    agentId: env.AGENT_ID || 'agent-' + Math.random().toString(36).substring(7),
    sessionName: env.TMUX_SESSION_NAME || 'agent-session',
    workspace: env.WORKSPACE || '/workspace',
    aiTool: env.AI_TOOL || '',
    token: loadToken(env),
    hostUrl: env.AIMAESTRO_HOST_URL || '',
    trustedOrigins: env.AIMAESTRO_TRUSTED_ORIGINS || '',
  }
}

const FORWARDED = ['x-forwarded-for', 'forwarded', 'x-real-ip']

async function createAgentServer(cfg) {
  const { access, origin } = await loadLibs()
  const SESSION_NAME = cfg.sessionName
  const token = cfg.token || ''

  // The dashboard's pages: this machine's names, the host's URL and any extra origins the operator trusts.
  const originGuard = origin.createOriginGuard({
    getContext: (() => {
      const ctx = {
        knownHostnames: origin.buildKnownHostnames({ hosts: cfg.hostUrl ? [{ url: cfg.hostUrl }] : [] }),
        trustedOrigins: origin.parseTrustedOrigins(cfg.trustedOrigins),
      }
      return () => ctx
    })(),
  })

  /**
   * Loopback with no proxy header passes (optional on loopback); anything else needs the bearer. This is the rule of
   * createAccessGate's check() without its transport rule: the host reaches a container through Docker's port
   * mapping, so its requests arrive from the bridge gateway over plain HTTP, and that check would refuse them.
   */
  function authorized(req) {
    const fromLoopback = access.isLoopback(req.socket.remoteAddress) && !FORWARDED.some((h) => req.headers[h])
    if (fromLoopback) return true
    if (!token) return false
    return access.sameToken(access.bearerOf(req.headers) || '', token)
  }

  const httpServer = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://agent.invalid')
    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ status: 'ok' }))
    }
    if (!originGuard.check(req).allow) {
      res.writeHead(403, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: 'cross-origin request refused' }))
    }
    if (!authorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: 'Unauthorized' }))
    }
    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      return res.end(`AI Maestro Agent: ${cfg.agentId}\n`)
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: 'Not found' }))
  })

  // ── Terminal WebSocket ──
  const wss = new WebSocketServer({ noServer: true })
  const refuse = (socket, status) =>
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)

  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://agent.invalid')
    if (pathname !== '/term') return refuse(socket, '404 Not Found')
    if (!originGuard.check(req, { upgrade: true }).allow) return refuse(socket, '403 Forbidden')
    if (!authorized(req)) return refuse(socket, '401 Unauthorized')
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })

  // Active PTY sessions (shared across multiple WebSocket clients)
  const sessions = new Map()

  async function capture() {
    const args = ['capture-pane', '-p', '-e', '-t', SESSION_NAME, '-S', '-50000']
    try { return await run('tmux', args) } catch { return run('tmux', args.filter((a) => a !== '-e')) }
  }

  function sendHistory(ws, label) {
    capture()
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
      // Defer PTY spawn until the client's first resize gives the real viewport size, so TUIs do not render at
      // 80x24 and then jump (broken-line wrap on first paint).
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
        }
        // 'set-logging' and unknown types: ignored (the container does not log yet)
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

  /** Listen beyond loopback only with a token; without one, 127.0.0.1. Resolves with the bound address. */
  function listen(port = cfg.port) {
    const host = token ? '0.0.0.0' : '127.0.0.1'
    if (!token) {
      console.warn('⚠ No AGENT_TOKEN or AGENT_TOKEN_FILE set: listening on 127.0.0.1 only. ' +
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

  return { httpServer, listen, close }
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

async function initializeTmuxSession(cfg) {
  try {
    await run('tmux', ['has-session', '-t', `=${cfg.sessionName}`])
    console.log(`✓ tmux session "${cfg.sessionName}" already exists`)
    return
  } catch { /* create it */ }
  try {
    await run('tmux', ['new-session', '-d', '-s', cfg.sessionName, '-c', cfg.workspace])
    console.log(`✓ Created tmux session: ${cfg.sessionName}`)
    // Prepend `unset CI` so the AI tool sees an interactive environment: the Dockerfile sets CI=true for its build,
    // and gemini-cli and Claude Code both degrade when they see it.
    if (cfg.aiTool) {
      await run('tmux', ['send-keys', '-t', cfg.sessionName, `unset CI && ${cfg.aiTool}`, 'C-m'])
      console.log(`✓ Started ${cfg.aiTool} in session (with CI unset)`)
    }
  } catch (err) {
    console.error(`✗ Failed to create tmux session:`, err.message)
  }
}

// Periodic heartbeat so the host's agent list reports this agent online (hasRecentHeartbeat). It carries the
// agent's token; the host's heartbeat route checks it for an agent that has one.
function startHeartbeat(cfg) {
  if (!cfg.hostUrl) {
    console.log(`ℹ AIMAESTRO_HOST_URL not set — heartbeat disabled`)
    return null
  }
  const url = `${cfg.hostUrl.replace(/\/$/, '')}/api/agents/${encodeURIComponent(cfg.agentId)}/heartbeat`
  const headers = { 'Content-Type': 'application/json' }
  if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`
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
  console.log(`AI Maestro agent server\n  Agent ID:  ${cfg.agentId}\n  Session:   ${cfg.sessionName}\n  Workspace: ${cfg.workspace}`)
  const server = await createAgentServer(cfg)
  const addr = await server.listen()
  console.log(`✓ Agent server listening on ${addr.address}:${addr.port} (${cfg.token ? 'token required off loopback' : 'loopback only'})`)
  await configureGit()
  await initializeTmuxSession(cfg)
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

module.exports = { createAgentServer, configFromEnv }
