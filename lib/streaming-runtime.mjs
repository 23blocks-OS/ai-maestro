/**
 * Streaming Runtime — per-agent Claude Agent SDK sessions (stream-json mode).
 *
 * One persistent SDK-driven `claude` session per agent, kept alive across
 * client (re)connects. Drives the Agent SDK's streaming-input `query()` so we
 * get, on the user's subscription:
 *   - persistent context across turns (one long-lived session)
 *   - `--resume` of the agent's latest conversation (continuity with terminal mode)
 *   - `canUseTool` permission callbacks (rendered as cards in the browser)
 *
 * The WebSocket layer (server.mjs /stream-chat) attaches clients to a session,
 * pushes user turns, relays permission decisions, and receives the buffered +
 * live event stream. This module owns the SDK lifecycle; server.mjs owns transport.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { AUTH_VARS, credentialEnv, prepareConfigDir, HEADLESS_TOKEN_FILE, headlessTokenFileAllowed, loginReachable } from './agent-credential-env.mjs'

const IDLE_MS = 15 * 60 * 1000   // kill a session 15 min after the last client leaves
const BUFFER_MAX = 5000          // cap buffered events (older drop)
const PERMISSION_TIMEOUT_MS = 5 * 60 * 1000  // auto-deny a permission after 5 min unanswered

// A permission or question goes through canUseTool, so the hook never sends its "needs you"
// notification: report it the way the hook does, so status, the sidebar and the push see it.
function reportActivity(agentId, agentName, status) {
  const port = process.env.PORT || 23000
  fetch(`http://localhost:${port}/api/sessions/activity/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionName: agentName, agentId, status, hookStatus: status }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => { /* status is best effort; the hook still reports turn start and end */ })
}

// The profile's session cost comes from the status line, which a stream has no: report the cost every
// turn's result carries. Model and context still come from the transcript the stream writes.
function reportCost(agentId, sessionId, cost) {
  const port = process.env.PORT || 23000
  fetch(`http://localhost:${port}/api/agents/${encodeURIComponent(agentId)}/status-snapshot`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...(sessionId ? { sessionId } : {}), cost }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => { /* best effort, like the status line's own report */ })
}

// agentKey -> Session
// Backed by globalThis so the raw-ESM copy imported by server.mjs and the
// Next-bundled copy imported by the delivery/service layer share ONE map
// (same pattern as shared-state-bridge.mjs). Without this, an AMP message
// routed through a Next API route could never find the live SDK session that
// server.mjs created. See lib/streaming-bridge.mjs for the reader side.
const sessions = globalThis._streamSessions || (globalThis._streamSessions = new Map())

// agentId -> the agent's own credential as env vars, read from the vault (#65 for SDK sessions)
const credentialEnvs = globalThis._aimCredentialEnvs || (globalThis._aimCredentialEnvs = new Map())
const credentialRef = (c) => [c?.kind, c?.secret, c?.dir, c?.baseUrl, c?.model].join('|')
// Which sign-in each stream used, logged once per agent and source (names only, never a value)
const signInLogged = globalThis._aimSignInLogged || (globalThis._aimSignInLogged = new Set())
function logSignIn(agentName, source) {
  const key = `${agentName}|${source}`
  if (signInLogged.has(key)) return
  signInLogged.add(key)
  console.log(`[Credential] ${agentName || 'stream'}: signs in with ${source}`)
}

/** True when the agent signs in with its own credential, not this computer's login */
export function hasOwnCredential(credential) {
  return !!credential?.kind && credential.kind !== 'host-login'
}

/**
 * Read the agent's credential into env vars (lib/agent-credential-env.mjs, the same mapping as the terminal
 * launcher) and keep it for buildEnv; a config folder also gets the AI Maestro hook and skills. Never throws; false
 * when it could not be read (the session then uses this computer's login).
 */
export async function loadAgentCredential(agentId, credential, getSecret, prepare = prepareConfigDir) {
  if (!agentId || !hasOwnCredential(credential)) return false
  const ref = credentialRef(credential)
  if (credentialEnvs.get(agentId)?.ref === ref) return true
  try {
    let secret
    if (credential.kind === 'config-dir') {
      if (!credential.dir || !fs.existsSync(credential.dir)) return false
      const failed = await prepare(credential.dir)
      if (failed.length) console.warn(`[Credential] ${agentId}: could not ${failed.join(' or ')} in ${credential.dir} (messages and status may not reach this agent)`)
    } else if (credential.secret) {
      const read = getSecret || (await import('./secret-vault.mjs')).getSecret
      secret = await read(credential.secret)
    }
    const env = credentialEnv(credential, secret)
    if (!env) return false
    credentialEnvs.set(agentId, { ref, env })
    return true
  } catch (err) {
    console.warn(`[Credential] could not read the credential of ${agentId}: ${err?.message || err}`)
    return false
  }
}

/** Is the agent's own credential loaded for its current setting? */
export function credentialReady(agentId, credential) {
  return !hasOwnCredential(credential) || credentialEnvs.get(agentId)?.ref === credentialRef(credential)
}

/** Build a clean env for the SDK subprocess. With the agent's own credential loaded (loadAgentCredential), only
 *  that; otherwise this computer's login. The headless token file is used only when the login is out of reach
 *  (a macOS process outside the login session cannot read the Keychain): a stale file must not override a working login. */
export function buildEnv(agentId, agentName, credential, { tokenFileAllowed = headlessTokenFileAllowed, tokenFile = HEADLESS_TOKEN_FILE } = {}) {
  const env = { ...process.env }
  delete env.ANTHROPIC_API_KEY
  const own = hasOwnCredential(credential) && credentialEnvs.get(agentId)
  if (own && own.ref === credentialRef(credential)) {
    for (const v of AUTH_VARS) delete env[v]
    Object.assign(env, own.env)
    logSignIn(agentName, `${credential.kind} ${own.env.AIM_CREDENTIAL_REF}`)
  } else if (env.CLAUDE_CODE_OAUTH_TOKEN) {
    logSignIn(agentName, 'the CLAUDE_CODE_OAUTH_TOKEN of the server environment')
  } else if (tokenFileAllowed() && fs.existsSync(tokenFile)) {
    try {
      const t = fs.readFileSync(tokenFile, 'utf-8').trim()
      if (t) { env.CLAUDE_CODE_OAUTH_TOKEN = t; logSignIn(agentName, tokenFile) }
    } catch { /* ignore */ }
  } else {
    logSignIn(agentName, "the computer's own login")
  }
  // The hook and the AMP scripts read AIM_AGENT_ID / AIM_AGENT_NAME / AMP_DIR; without them a stream
  // session fell back to the folder and could take another agent's identity there
  if (agentId) {
    env.AIMAESTRO_AGENT_ID = env.AIM_AGENT_ID = agentId
    env.AMP_DIR = path.join(os.homedir(), '.agent-messaging', 'agents', agentId)
  }
  if (agentName) env.AIMAESTRO_AGENT_NAME = env.AIM_AGENT_NAME = agentName
  return env
}

/** Exported so the question/permission flows can be tested directly. */
export class Session {
  constructor(agentKey, opts) {
    this.agentKey = agentKey
    this.cwd = opts.cwd
    this.agentId = opts.agentId || null
    this.agentName = opts.agentName || null
    this.hasToken = false
    this.clients = new Set()
    this.events = []          // buffered envelope strings for replay
    this.pending = new Map()  // requestId -> { resolve, timer } for permissions
    this.idleTimer = null
    this.closed = false
    this.exited = false
    this._waitingReported = false
    this._report = opts.reportActivity || reportActivity
    this._reportCost = opts.reportCost || reportCost

    // streaming-input queue + waker (push user turns into the live session)
    this._queue = []
    this._waker = null

    const env = buildEnv(this.agentId, this.agentName, opts.credential)
    // Signed in: its own credential or a token, or the computer's login is in reach (the UI warns otherwise)
    this.hasToken = !!(env.CLAUDE_CODE_OAUTH_TOKEN || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CONFIG_DIR) || loginReachable()

    const options = {
      cwd: this.cwd,
      env,
      includePartialMessages: true,     // token-by-token deltas
      settingSources: ['project', 'user', 'local'],  // load CLAUDE.md, skills, allow-rules
      // The agent's own mode (lib/launch-command streamLaunchSettings); 'default': safe tools auto-approve, risky ones → canUseTool
      permissionMode: opts.permissionMode || 'default',
      canUseTool: (toolName, input, ctx) => this._onCanUseTool(toolName, input, ctx),
    }
    if (options.permissionMode === 'bypassPermissions') options.allowDangerouslySkipPermissions = true
    if (opts.model) options.model = opts.model
    if (opts.resumeSessionId) options.resume = opts.resumeSessionId

    this._query = query({ prompt: this._input(), options })
    this._consume()
  }

  async *_input() {
    while (!this.closed) {
      while (this._queue.length > 0) yield this._queue.shift()
      if (this.closed) return
      await new Promise((r) => { this._waker = r })
    }
  }

  /** Push a user turn into the live SDK session. */
  push(text) {
    if (this.closed) return
    this._queue.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '' })
    this._waker?.()
    // mirror the user turn to clients + buffer (SDK stdout doesn't echo input)
    this._emit({ type: 'stream:user', text })
  }

  /**
   * Permission callback — forward to clients, await the user's decision.
   *
   * AskUserQuestion arrives through this SAME callback but needs a different
   * answer shape. A permission wants allow/deny; a question wants the user's
   * choices echoed back inside updatedInput:
   *
   *   { behavior: 'allow', updatedInput: { questions, answers: { "<q>": "<label>" } } }
   *
   * Answering it as a plain "allow" returns the input unchanged with no
   * `answers` key, so Claude receives no answer at all and the turn stalls. That
   * branch simply did not exist here — permissions were handled, questions were
   * not.
   */
  _onCanUseTool(toolName, input, ctx) {
    if (toolName === 'AskUserQuestion') return this._onAskUserQuestion(input)
    return new Promise((resolve) => {
      const requestId = `perm_${Date.now()}_${this.pending.size}_${Math.floor(performance.now())}`
      const timer = setTimeout(() => {
        if (this.pending.has(requestId)) {
          this.pending.delete(requestId)
          this._syncWaiting()
          this._emit({ type: 'stream:permission-resolved', requestId, decision: 'timeout' })
          resolve({ behavior: 'deny', message: 'Permission request timed out with no response.' })
        }
      }, PERMISSION_TIMEOUT_MS)
      this.pending.set(requestId, { resolve, input, timer })
      this._syncWaiting()
      // Surface the request as a card. Include the suggestion options the SDK
      // offers (ctx.suggestions) when present.
      this._emit({
        type: 'stream:permission',
        requestId,
        toolName,
        input,
        suggestions: (ctx && ctx.suggestions) || null,
      })
    })
  }

  /** Surface a question as its own card and wait for real answers. */
  _onAskUserQuestion(input) {
    return new Promise((resolve) => {
      const requestId = `ask_${Date.now()}_${this.pending.size}_${Math.floor(performance.now())}`
      const timer = setTimeout(() => {
        if (this.pending.has(requestId)) {
          this.pending.delete(requestId)
          this._syncWaiting()
          this._emit({ type: 'stream:question-resolved', requestId, decision: 'timeout' })
          // Not a denial: the user simply did not answer in time. Tell Claude
          // that plainly so it can proceed or ask again, rather than reading a
          // refusal it never received.
          resolve({
            behavior: 'allow',
            updatedInput: { ...input, response: 'The user did not answer in time.' },
          })
        }
      }, PERMISSION_TIMEOUT_MS)
      this.pending.set(requestId, { resolve, input, timer, kind: 'question' })
      this._syncWaiting()
      this._emit({
        type: 'stream:question',
        requestId,
        questions: input.questions || [],
      })
    })
  }

  /**
   * Client answered a question card.
   *
   * `answers` maps question TEXT to the chosen option label, an array of labels
   * for multi-select, or the user's own words — free text is a first-class
   * answer, not a fallback. `freeform` is for "none of these, let me just talk to
   * you": it goes back as `response`, which Claude renders as "The user
   * responded: …" instead of a per-question answer list.
   */
  resolveQuestion(requestId, answers, freeform) {
    const p = this.pending.get(requestId)
    if (!p || p.kind !== 'question') return
    clearTimeout(p.timer)
    this.pending.delete(requestId)
    this._syncWaiting()
    this._emit({ type: 'stream:question-resolved', requestId, decision: 'answered' })

    const updatedInput = { questions: p.input.questions || [] }
    if (answers && Object.keys(answers).length > 0) updatedInput.answers = answers
    if (freeform) updatedInput.response = freeform
    p.resolve({ behavior: 'allow', updatedInput })
  }

  /** Client answered a permission card. decision: 'allow' | 'allow-always' | 'deny'. */
  resolvePermission(requestId, decision, message) {
    const p = this.pending.get(requestId)
    if (!p || p.kind === 'question') return
    clearTimeout(p.timer)
    this.pending.delete(requestId)
    this._syncWaiting()
    this._emit({ type: 'stream:permission-resolved', requestId, decision })
    if (decision === 'allow' || decision === 'allow-always') {
      const result = { behavior: 'allow', updatedInput: p.input }
      // 'allow-always' could add a permission suggestion here later
      p.resolve(result)
    } else {
      p.resolve({ behavior: 'deny', message: message || 'Denied by the user.' })
    }
  }

  /** Needs you while any permission or question is open; working again once all are answered. */
  _syncWaiting() {
    const waiting = this.pending.size > 0
    if (waiting === this._waitingReported || !this.agentName) return
    this._waitingReported = waiting
    this._report(this.agentId, this.agentName, waiting ? 'permission_request' : 'active')
  }

  _onSdkMessage(msg) {
    if (msg?.type === 'result' && this.agentId && typeof msg.total_cost_usd === 'number' && msg.total_cost_usd >= 0) {
      this._reportCost(this.agentId, msg.session_id, msg.total_cost_usd)
    }
  }

  async _consume() {
    try {
      for await (const msg of this._query) {
        // Forward every SDK message to the client as a stream:event (the
        // renderer already understands system/stream_event/assistant/result).
        this._emit({ type: 'stream:event', event: msg })
        this._onSdkMessage(msg)
      }
    } catch (err) {
      this._emit({ type: 'stream:error', error: String(err && err.message || err) })
    } finally {
      this.exited = true
      this._emit({ type: 'stream:exit' })
    }
  }

  /** Buffer + broadcast an envelope object to all attached clients. */
  _emit(obj) {
    const s = JSON.stringify(obj)
    this.events.push(s)
    if (this.events.length > BUFFER_MAX) this.events.shift()
    this.clients.forEach((ws) => { if (ws.readyState === 1) { try { ws.send(s) } catch { /* gone */ } } })
  }

  attach(ws) {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
    this.clients.add(ws)
    // ready + full replay so a returning client rebuilds the conversation
    if (ws.readyState === 1) {
      try {
        ws.send(JSON.stringify({ type: 'stream:ready', cwd: this.cwd, hasToken: this.hasToken, resumed: this.events.length > 0 }))
        for (const e of this.events) ws.send(e)
        ws.send(JSON.stringify({ type: 'stream:replay-done' }))
      } catch { /* gone */ }
    }
  }

  detach(ws) {
    this.clients.delete(ws)
    if (this.clients.size === 0 && !this.idleTimer && !this.exited) {
      this.idleTimer = setTimeout(() => destroy(this.agentKey), IDLE_MS)
    }
  }

  close() {
    this.closed = true
    this._waker?.()
    // deny any dangling permission requests
    for (const [, p] of this.pending) { clearTimeout(p.timer); try { p.resolve({ behavior: 'deny', message: 'Session closed.' }) } catch { /* ignore */ } }
    this.pending.clear()
    // interrupt() and return() answer with promises: a query already closing rejects them, which try/catch alone
    // does not catch (an unhandled rejection on every stop)
    for (const end of ['interrupt', 'return']) {
      try { Promise.resolve(this._query?.[end]?.()).catch(() => {}) } catch { /* ignore */ }
    }
  }
}

/** Get or create the streaming session for an agent. */
export function getOrCreateStreamSession(agentKey, opts) {
  let s = sessions.get(agentKey)
  if (s && s.exited) { destroy(agentKey); s = null }
  if (!s) {
    s = new Session(agentKey, opts)
    sessions.set(agentKey, s)
    console.log(`[StreamRuntime] Started SDK session for ${agentKey} in ${opts.cwd} (resume: ${opts.resumeSessionId ? opts.resumeSessionId.slice(0, 8) : 'none'}, token: ${s.hasToken})`)
  }
  return s
}

export function getStreamSession(agentKey) {
  return sessions.get(agentKey) || null
}

/** Destroy a session (kill the SDK subprocess + drop from the map). */
export function destroy(agentKey) {
  const s = sessions.get(agentKey)
  if (!s) return
  console.log(`[StreamRuntime] Destroying SDK session for ${agentKey}`)
  s.close()
  sessions.delete(agentKey)
}

/** For shutdown: close everything. */
export function destroyAllStreamSessions() {
  for (const k of Array.from(sessions.keys())) destroy(k)
}
