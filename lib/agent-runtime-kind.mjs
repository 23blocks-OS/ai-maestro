/**
 * How an agent is running right now, beyond tmux. AI Maestro knew only tmux: an agent running outside
 * tmux (its own terminal or app) or as a streaming SDK session looked asleep, so restore woke a second
 * copy in tmux reading the same mail (Dahlia, 2026-10-30). Plain ESM: server.mjs and the services use it.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { hookStateFilePath, resolveJsonlPathForDir } from './chat-transcript.mjs'
import { hasStreamSession } from './streaming-bridge.mjs'

/** A Claude session seen this recently, and not ended, counts as still running */
export const OUTSIDE_LIVE_MS = 12 * 60 * 60 * 1000

/**
 * Is the agent's own Claude session running outside tmux? From the hook's state for its folder: the
 * session the hook saw last there is the agent's own (its claudeSessionId), it has not ended, it was
 * active recently, and the Claude process that ran the hook is alive. A state without that process id
 * (written by a hook older than 0.106.37) never counts. The folder is shared by several agents, so the session id is what makes it this agent.
 */
export function runningOutsideTmux(agent, { now = Date.now() } = {}) {
  const dir = agent?.workingDirectory || agent?.sessions?.[0]?.workingDirectory
  if (!agent?.claudeSessionId || !dir) return false
  try {
    const s = JSON.parse(fs.readFileSync(hookStateFilePath(dir), 'utf8'))
    if (s.sessionId !== agent.claudeSessionId) return false
    if (s.lastEvent === 'SessionEnd' || s.status === 'ended') return false
    const at = Date.parse(s.updatedAt)
    if (!Number.isFinite(at) || now - at >= OUTSIDE_LIVE_MS) return false
    // A crash or a reboot writes no SessionEnd: the Claude process the hook recorded must still be alive.
    // shortcut: a reused pid after a reboot reads as alive; within 12 hours only, acceptable until the hook records a start time
    return isAlive(s.pid)
  } catch {
    return false
  }
}

/** Is a process with this id running? EPERM means it runs as another user. */
export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/** A live streaming (Agent SDK) session for this agent, keyed by id or name as /stream-chat does */
export function runningAsStream(agent) {
  return !!agent && (hasStreamSession(agent.id) || (!!agent.name && hasStreamSession(agent.name)))
}

/**
 * The agent's runtime: 'terminal' (a tmux session with its exact name), 'streaming', 'outside'
 * (its own terminal or app), or null when nothing is running. `tmuxLive` comes from the caller,
 * which already knows its tmux sessions.
 */
export function runtimeOf(agent, { tmuxLive = false, now = Date.now() } = {}) {
  if (tmuxLive) return 'terminal'
  if (runningAsStream(agent)) return 'streaming'
  if (runningOutsideTmux(agent, { now })) return 'outside'
  return null
}

/** A hook heartbeat this recent with no tmux or stream means a Claude session running elsewhere */
export const HEARTBEAT_LIVE_MS = 120 * 1000

/** A remote agent's server beats every 60 s: two missed beats mean its machine is gone or suspended (F158) */
export const REMOTE_HEARTBEAT_LIVE_MS = 90 * 1000

/**
 * The one "is it running, and how" for the listings (agents and sessions): runtimeOf, with a fresh hook
 * heartbeat as one more sign of a session outside AI Maestro. An agent with a runtime is online. A remote agent
 * is 'terminal' (its session in its machine) or null, by its heartbeat alone.
 * @param {any} agent
 * @param {{ tmuxLive?: boolean, heartbeatTs?: number, now?: number }} [opts]
 */
export function liveRuntime(agent, { tmuxLive = false, heartbeatTs, now = Date.now() } = {}) {
  const remote = isRemoteDeployment(agent)
  const fresh = !!heartbeatTs && now - heartbeatTs < (remote ? REMOTE_HEARTBEAT_LIVE_MS : HEARTBEAT_LIVE_MS)
  // A remote agent runs in its own tmux session in its machine, which /term reaches (server.mjs cloud dispatch).
  // Its agent server beats every 60 s while the machine is up, a hibernated agent too: a fresh beat counts unless
  // deployment.cloud.status is 'stopped'. hibernateAgent and deregister store 'stopped' and wakeAgent 'running'; a new agent has
  // none (an agent created before that rule was stored with 'stopped' and reads offline until one Wake).
  if (remote) return fresh && agent.deployment.cloud.status !== 'stopped' ? 'terminal' : null
  return runtimeOf(agent, { tmuxLive, now }) ?? (fresh ? 'outside' : null)
}

/** deployment.cloud.provider 'remote': an agent in another machine (lib/remote-agent-client.ts isRemoteAgent) */
export function isRemoteDeployment(agent) {
  return agent?.deployment?.type === 'cloud' && agent.deployment.cloud?.provider === 'remote'
}

/**
 * The one lifecycle verdict every view renders: 'running', 'hibernated' (ran in AI Maestro before),
 * 'stopped-outside' (last ran in its own terminal or app) or 'never-run'.
 * @param {any} agent
 * @param {'terminal'|'streaming'|'outside'|null} runtime from liveRuntime
 */
export function lifecycleOf(agent, runtime) {
  if (runtime) return 'running'
  const last = agent?.lastRuntime ?? ((agent?.sessions || []).length > 0 ? 'terminal' : null)
  // A remote agent never runs outside: an 'outside' it has stored was recorded while its heartbeat read as one
  if (last === 'outside' && isRemoteDeployment(agent)) return 'hibernated'
  return last === 'outside' ? 'stopped-outside' : last ? 'hibernated' : 'never-run'
}

/**
 * May this mode start now? Null when it may, else why not, for the person. One rule for the terminal wake,
 * session creation and the streaming socket: never a second process beside one already running the agent.
 * @param {any} agent
 * @param {'terminal'|'streaming'} mode
 * @param {{ tmuxLive?: boolean }} [opts] whether the agent's tmux session is live (the caller knows its tmux)
 */
export function canStart(agent, mode, { tmuxLive = false } = {}) {
  const name = agent?.name || agent?.alias || 'The agent'
  const now = runtimeOf(agent, { tmuxLive })
  if (now === 'outside') return `${name} is running outside AI Maestro (its own terminal or app). Close that session first.`
  if (mode === 'terminal' && now === 'streaming') return `${name} is running as a streaming session. Switch it to terminal mode instead, which stops the stream first.`
  if (mode === 'streaming' && now === 'terminal') return `${name} is running in its terminal. Switch it to streaming mode, which stops the terminal first.`
  return null
}

/**
 * How the agent last ran, whether it runs now or not: what runs now, else what was last seen, else what its
 * setup says. `runtime` alone cannot tell a stopped outside agent from a hibernated one (#792).
 * shortcut: an outside agent that stopped before this was recorded reads as 'terminal' until it next runs.
 * @param {any} agent
 * @param {'terminal'|'streaming'|'outside'|null} [runtime] what runs now
 */
export function lastRuntimeOf(agent, runtime = null) {
  const last = runtime ?? agent?.lastRuntime ?? agent?.runtimeMode ?? ((agent?.sessions || []).length > 0 ? 'terminal' : null)
  // A remote agent runs in its own tmux session; an 'outside' it has stored came from its heartbeat
  return last === 'outside' && isRemoteDeployment(agent) ? 'terminal' : last
}

/** A conversation written to this recently may still be live somewhere: never resume it */
export const RESUME_QUIET_MS = 10 * 60 * 1000

/**
 * The conversation a new streaming session may resume: the agent's own (its claudeSessionId), never the
 * newest file in a folder other agents share. Null when there is none, when that conversation is live
 * outside tmux, or when it was written to recently (a second process on one conversation corrupts it).
 * @param {any} agent
 * @param {{ now?: number, dir?: string | null, switchedAt?: string }} [opts]
 */
export function resumableSessionId(agent, { now = Date.now(), dir: cwd, switchedAt } = {}) {
  const id = agent?.claudeSessionId
  // The folder the SDK runs in decides where its conversation files are
  const dir = cwd || agent?.workingDirectory || agent?.sessions?.[0]?.workingDirectory
  if (!id || !dir || !/^[A-Za-z0-9-]+$/.test(id)) return null
  if (runningOutsideTmux(agent, { now })) return null
  const newest = resolveJsonlPathForDir(dir)
  if (!newest) return null
  const file = path.join(path.dirname(newest.path), `${id}.jsonl`)
  try {
    const mtime = fs.statSync(file).mtimeMs
    // A mode switch confirmed the previous process stopped: a file not written since is safe to resume
    const switched = Date.parse(switchedAt || '')
    if (Number.isFinite(switched) && mtime <= switched) return id
    return now - mtime < RESUME_QUIET_MS ? null : id
  } catch {
    return null
  }
}

/**
 * One start at a time per agent, across the terminal wake and the streaming socket (same process). Each
 * checks that the other mode is not running and then starts its own; without the lock both checks can pass
 * at the same instant and both start. Returns false when another start holds it.
 */
const starting = globalThis._agentStarting || (globalThis._agentStarting = new Set())
export function claimStart(agentId) {
  if (!agentId || starting.has(agentId)) return false
  starting.add(agentId)
  return true
}
export function releaseStart(agentId) {
  starting.delete(agentId)
}

/**
 * The Claude Code programs running on this machine, from the record each one keeps in ~/.claude/sessions/<pid>.json.
 * Only live processes; SDK sessions (AI Maestro's own parts, such as a speaking side) are left out.
 */
export function liveClaudeSessions({ dir = path.join(os.homedir(), '.claude', 'sessions'), alive = isAlive } = {}) {
  const out = []
  let files = []
  try { files = fs.readdirSync(dir) } catch { return out }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
      if (typeof s.cwd !== 'string' || s.entrypoint === 'sdk-ts' || !alive(s.pid)) continue
      out.push({ pid: s.pid, cwd: path.resolve(s.cwd), tmux: typeof s.tmux === 'string' ? s.tmux.split(':')[0] : null })
    } catch { /* a record being written, or not one of ours */ }
  }
  return out
}

/**
 * The Claude programs running in the agent's folder. More than one means a second Claude acts as this agent: the
 * messaging scripts find the agent from the folder, so it reads the same mailbox (2026-11-30).
 */
export function claudesInFolder(agent, sessions) {
  const dir = agent?.workingDirectory || agent?.sessions?.[0]?.workingDirectory
  if (!dir) return []
  const folder = path.resolve(dir)
  return sessions.filter(s => s.cwd === folder)
}

/** Where a Claude program runs, for people: its tmux session, or a terminal AI Maestro does not manage */
export const whereClaudeRuns = (s) => s.tmux ? `tmux session ${s.tmux}` : 'a terminal outside AI Maestro'
