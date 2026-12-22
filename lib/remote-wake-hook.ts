/**
 * F163: ask the platform that runs a remote agent's VM to wake it when a message is queued for it
 * (docs/design/remote-agent-wake-hook.md).
 *
 * A message to a remote agent goes to its relay queue and the agent pulls it while its VM runs. When the platform
 * has suspended the VM, nothing pulls. This module is the one place that decides to call the platform's hook:
 * `maybeWakeRemote`, called after a queue write (services/amp-service.ts queueForRemoteAgent) and by the 5-minute
 * inbox poll for a remote agent with a non-empty queue (lib/agent.ts, decision 4).
 *
 * Off unless configured: ~/.aimaestro/remote-wake.json `{ "url", "runtimeId" }` and the vault entry
 * AIM_REMOTE_WAKE_TOKEN (loaded at start by lib/service-secrets.ts). The URL comes only from that file, never from
 * a message, a request or the registry. The call carries `{"agent_id"}` and nothing else; redirects are not
 * followed, so the token goes to that one address only. The token is never logged.
 *
 * Throttle: `handOverDue`/`recordWake` per message (lib/wake-state.ts), one call in flight per agent and a 3-minute
 * cooldown after a 202 (decision 1), the platform's 429 as the only rate limit (decision 3). A 403 reads the vault
 * again once (decision 2), then stops every call for an hour.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { serviceSecret, reloadServiceSecret, REMOTE_WAKE_KEY } from '@/lib/service-secrets'
import { handOverDue, recordWake, baselineMessage, MAX_HANDOFFS } from '@/lib/wake-state'
import { applyContentSecurity } from '@/lib/content-security'
import { classifyHost, isRemoteAgent } from '@/lib/remote-agent-client'
import { isLocalAgent } from '@/lib/hosts-config'
import { redactSecrets } from '@/lib/secret-vault.mjs'
import { HEARTBEAT_LIVE_MS } from '@/lib/agent-runtime-kind.mjs'
import { agentActivity } from '@/services/shared-state'
import type { Agent } from '@/types/agent'
import type { AMPPendingMessage } from '@/lib/types/amp'

export const AGENT_COOLDOWN_MS = 3 * 60_000
export const CALL_TIMEOUT_MS = 10_000
/** Waits before the retries after a 503, another 5xx, a timeout or a network error; then the hand-off gives up */
export const RETRY_BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000]
/** A 429 without Retry-After: the platform's limit is a sliding minute */
export const RATE_LIMIT_WAIT_MS = 60_000
export const MAX_RETRY_AFTER_MS = 10 * 60_000
/** After a 403 (every agent) or a 404 (that agent) */
export const STOP_MS = 60 * 60_000

export type WakeDeps = {
  fetch?: typeof fetch
  vault?: Parameters<typeof reloadServiceSecret>[1]
  heartbeatOf?: (agentId: string) => number | undefined
  wakeAgent?: (agentId: string, params: { startProgram: boolean }) => Promise<{ status: number; data?: unknown }>
  sleep?: (ms: number) => Promise<void>
}

export type RemoteWakeConfig =
  | { ok: true; endpoint: string; token: string }
  | { ok: false; off: boolean; problem: string }

interface LastResult { agentId: string; agentName: string; at: number; outcome: string; level: 'pass' | 'warn' | 'fail' }
interface State {
  inFlight: Set<string>
  acceptedAt: Map<string, number>
  agentStopUntil: Map<string, number>
  tokenStopUntil: number
  results: Map<string, LastResult>
}
// One state per process: server.mjs (tsx) and Next load their own copy of this module (as lib/wake-state.ts)
const g = globalThis as { __aimRemoteWake?: State }
const st = (): State => (g.__aimRemoteWake ??= { inFlight: new Set(), acceptedAt: new Map(), agentStopUntil: new Map(), tokenStopUntil: 0, results: new Map() })

export function __resetRemoteWake(): void { delete g.__aimRemoteWake }

export const remoteWakeFile = () => path.join(os.homedir(), '.aimaestro', 'remote-wake.json')

/** The hook's address and token, or why it is off. Read on every use: deleting the file turns it off */
export function remoteWakeConfig(): RemoteWakeConfig {
  let raw: string
  try { raw = fs.readFileSync(remoteWakeFile(), 'utf8') } catch { return { ok: false, off: true, problem: 'not configured' } }
  let cfg: { url?: unknown; runtimeId?: unknown }
  try { cfg = JSON.parse(raw) } catch { return { ok: false, off: false, problem: `${remoteWakeFile()} is not valid JSON` } }
  if (typeof cfg?.runtimeId !== 'string' || !cfg.runtimeId.trim()) return { ok: false, off: false, problem: `${remoteWakeFile()} has no runtimeId` }
  let u: URL
  try { u = new URL(String(cfg.url ?? '')) } catch { return { ok: false, off: false, problem: `${remoteWakeFile()} has no valid url` } }
  const cls = classifyHost(u.hostname)
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.search || u.hash) {
    return { ok: false, off: false, problem: 'the url must be http(s), with no credentials, query or fragment' }
  }
  if (cls === 'blocked') return { ok: false, off: false, problem: 'the url points at a link-local or cloud metadata address' }
  if (u.protocol === 'http:' && cls !== 'local') return { ok: false, off: false, problem: 'the url must use https:// outside the local network' }
  const token = serviceSecret(REMOTE_WAKE_KEY)
  if (!token) return { ok: false, off: false, problem: `the vault has no ${REMOTE_WAKE_KEY}` }
  const base = u.toString().replace(/\/+$/, '')
  return { ok: true, endpoint: `${base}/internal/v1/runtimes/${encodeURIComponent(cfg.runtimeId.trim())}/wake-agent`, token }
}

const label = (a: Pick<Agent, 'id' | 'name'>) => `${a.name || '?'} (${a.id})`
const log = (level: 'info' | 'warn' | 'error', text: string) =>
  (level === 'info' ? console.log : level === 'warn' ? console.warn : console.error)(`[RemoteWake] ${text}`)

function setResult(agent: Pick<Agent, 'id' | 'name'>, outcome: string, level: LastResult['level']) {
  st().results.set(agent.id, { agentId: agent.id, agentName: agent.name, at: Date.now(), outcome, level })
}

/** Injection flags as deliver() computes them for the same trust (lib/message-delivery.ts) */
function injectionCategories(m: AMPPendingMessage): string[] {
  if (m.payload?.type === 'encrypted') return []
  const trust = m.verification?.trust ?? (m.sender_public_key ? 'verified' : 'untrusted')
  const { flags } = applyContentSecurity({ type: m.payload?.type, message: String(m.payload?.message ?? '') }, trust)
  return [...new Set(flags.map(f => f.category))]
}

/**
 * The one decision "wake this remote agent for these queued messages". Fire and forget: the call and its retries
 * run in the background; the return value says what was decided (for logs and tests). Never throws.
 */
export function maybeWakeRemote(
  agent: Agent | null | undefined, messages: AMPPendingMessage[], reason: 'message' | 'poll', deps: WakeDeps = {},
): string {
  try {
    if (!agent || !isRemoteAgent(agent) || !isLocalAgent(agent) || agent.deletedAt) return 'skipped: not a remote agent of this host'
    if (!agent.preferences?.wakeOnMessage) return 'skipped: no wakeOnMessage'
    if (!messages.length) return 'skipped: nothing queued'
    const cfg = remoteWakeConfig()
    if (!cfg.ok) return `skipped: ${cfg.problem}`

    // A restart forgets every heartbeat: until one beat interval has passed, a VM that is up looks asleep
    if (reason === 'poll' && process.uptime() * 1000 < HEARTBEAT_LIVE_MS) return 'skipped: heartbeats not known yet'
    const pending = messages.filter(m => handOverDue(agent.id, m.id))
    const due = pending.filter(m => {
      const cats = injectionCategories(m)
      if (!cats.length) return true
      // Logged once: marked used up, so the poll does not report it again every 5 minutes
      log('warn', `${label(agent)} message ${m.id}: skipped: injection flags (${cats.join(', ')})`)
      baselineMessage(agent.id, m.id, MAX_HANDOFFS)
      return false
    })
    if (!due.length) return pending.length ? 'skipped: injection flags' : 'skipped: already handed over'
    const ids = due.map(m => m.id).join(', ')

    const s = st(), now = Date.now()
    if (s.inFlight.has(agent.id) || now - (s.acceptedAt.get(agent.id) ?? -Infinity) < AGENT_COOLDOWN_MS) {
      log('info', `${label(agent)} ${reason} ${ids}: skipped: cooldown`)
      return 'skipped: cooldown'
    }
    const beat = (deps.heartbeatOf ?? (id => agentActivity.get(id)))(agent.id)
    const live = !!beat && now - beat < HEARTBEAT_LIVE_MS
    if (live && agent.deployment?.cloud?.status !== 'stopped') {
      log('info', `${label(agent)} ${reason} ${ids}: skipped: live`)
      return 'skipped: live'
    }
    if (!live) {
      const stopped = now < s.tokenStopUntil ? 'token refused (403) within the hour'
        : now < (s.agentStopUntil.get(agent.id) ?? 0) ? 'not an agent of this runtime (404) within the hour' : null
      if (stopped) {
        log('info', `${label(agent)} ${reason} ${ids}: skipped: ${stopped}`)
        return `skipped: ${stopped}`
      }
    }

    for (const m of due) recordWake(agent.id, m.id, now)
    s.inFlight.add(agent.id)
    // A running VM whose program is hibernated: the platform only starts VMs, so AI Maestro wakes it (F073)
    const job = live ? wakeThroughAgentServer(agent, deps) : handOff(agent, cfg, deps)
    job.catch(err => log('error', `${label(agent)}: ${redactSecrets((err as Error)?.message)}`)).finally(() => s.inFlight.delete(agent.id))
    log('info', `${label(agent)} ${reason} ${ids}: ${live ? 'waking its program through the agent server' : 'calling the hook'}`)
    return live ? 'wakeAgent' : 'calling'
  } catch (err) {
    log('error', `${agent ? label(agent) : '?'}: ${redactSecrets((err as Error)?.message)}`)
    return 'skipped: error'
  }
}

/**
 * A remote agent's machine is up and says that mail it fetched waits because no program runs (its heartbeat's
 * `report.waiting`). Mail from an outside provider never passes this host's queue, so nothing else would start the
 * program. Same switch, cooldown and per-message limit as above, counted apart from a hand-off to the platform for
 * the same message: that one started the machine. The platform's hook is not needed.
 */
export function wakeForFetchedMail(agent: Agent, waiting: unknown, deps: WakeDeps = {}): string {
  const ids = Array.isArray(waiting) ? waiting.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)).slice(0, 10) : []
  if (!ids.length) return 'skipped: nothing waits'
  if (!isRemoteAgent(agent) || !isLocalAgent(agent) || agent.deletedAt) return 'skipped: not a remote agent of this host'
  if (!agent.preferences?.wakeOnMessage) return 'skipped: no wakeOnMessage'
  const due = ids.map(id => `fetched-${id}`).filter(k => handOverDue(agent.id, k))
  if (!due.length) return 'skipped: already handed over'
  const s = st(), now = Date.now()
  if (s.inFlight.has(agent.id) || now - (s.acceptedAt.get(agent.id) ?? -Infinity) < AGENT_COOLDOWN_MS) return 'skipped: cooldown'
  for (const k of due) recordWake(agent.id, k, now)
  s.inFlight.add(agent.id)
  log('info', `${label(agent)}: ${due.length} fetched message(s) wait with no program running: waking it`)
  wakeThroughAgentServer(agent, deps)
    .catch(err => log('error', `${label(agent)}: ${redactSecrets((err as Error)?.message)}`)).finally(() => s.inFlight.delete(agent.id))
  return 'wakeAgent'
}

async function wakeThroughAgentServer(agent: Agent, deps: WakeDeps) {
  const wake = deps.wakeAgent ?? (await import('@/services/agents-core-service')).wakeAgent
  const r = await wake(agent.id, { startProgram: true })
  const woke = r.status === 200 && (r.data as { woken?: boolean } | undefined)?.woken
  if (woke) st().acceptedAt.set(agent.id, Date.now())
  log(woke ? 'info' : 'warn', `${label(agent)}: wakeAgent ${woke ? 'woke it' : `did not (${r.status})`}`)
}

function retryAfterMs(h: string | null): number {
  if (!h) return RATE_LIMIT_WAIT_MS
  const secs = Number(h)
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(h) - Date.now()
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : RATE_LIMIT_WAIT_MS
}

async function handOff(agent: Agent, cfg: { endpoint: string; token: string }, deps: WakeDeps) {
  const doFetch = deps.fetch ?? fetch
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const heartbeatOf = deps.heartbeatOf ?? ((id: string) => agentActivity.get(id))
  const s = st()
  let token = cfg.token, reloaded = false
  for (let retry = 0; ; ) {
    let status = -1, wait: number | null = null, outcome: string
    try {
      const res = await doFetch(cfg.endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: agent.id }),
        redirect: 'manual',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      })
      status = res.status
      res.body?.cancel().catch(() => {})
      if (status === 429) wait = retryAfterMs(res.headers.get('retry-after'))
      else if (status >= 500) wait = RETRY_BACKOFF_MS[retry] ?? 0
      outcome = `${status}`
    } catch (err) {
      wait = RETRY_BACKOFF_MS[retry] ?? 0
      outcome = `network error: ${redactSecrets((err as Error)?.message)}`
    }

    if (status >= 200 && status < 300) {
      s.acceptedAt.set(agent.id, Date.now())
      // The token works again: an older 403 on another agent no longer describes the hook
      for (const [id, r] of s.results) if (r.outcome.startsWith('403')) s.results.delete(id)
      setResult(agent, `${status}`, 'pass')
      return log('info', `${label(agent)}: ${status} accepted`)
    }
    if (status === 403 && !reloaded) {
      reloaded = true
      const fresh = await reloadServiceSecret(REMOTE_WAKE_KEY, deps.vault)
      if (fresh && fresh !== token) {
        token = fresh
        log('warn', `${label(agent)}: 403, the vault holds a new token; retrying once`)
        continue
      }
    }
    if (status === 403) {
      s.tokenStopUntil = Date.now() + STOP_MS
      setResult(agent, '403 token refused', 'fail')
      return log('error', `${label(agent)}: 403 stopped: the token is wrong or revoked; no call for any agent for 1 hour`)
    }
    if (status === 404) {
      s.agentStopUntil.set(agent.id, Date.now() + STOP_MS)
      setResult(agent, '404 not an agent of this runtime', 'fail')
      return log('error', `${label(agent)}: 404 stopped: not an agent of this runtime; not called again for 1 hour`)
    }
    if (wait === null) {
      // Other 4xx, a 3xx (redirect: 'manual' hands it back unfollowed) or an opaque redirect (status 0)
      const what = status < 200 || (status >= 300 && status < 400) ? `${status} redirect not followed` : `${status}`
      setResult(agent, what, 'fail')
      return log('error', `${label(agent)}: ${what}, stopped`)
    }
    if (retry >= RETRY_BACKOFF_MS.length) {
      setResult(agent, `gave up after ${outcome}`, 'warn')
      return log('warn', `${label(agent)}: ${outcome}, gave up after ${retry} retries; the message stays queued`)
    }
    log('warn', `${label(agent)}: ${outcome} retry in ${Math.round(wait / 1000)}s`)
    await sleep(wait)
    retry++
    const beat = heartbeatOf(agent.id)
    if (beat && Date.now() - beat < HEARTBEAT_LIVE_MS) return log('info', `${label(agent)}: its heartbeat came back, no retry`)
    if (Date.now() < s.tokenStopUntil) return log('warn', `${label(agent)}: the token was refused (403) meanwhile, no retry`)
  }
}

/** For the Doctor: whether it is on, and the latest result per agent (in memory, empty after a restart) */
export function remoteWakeStatus(): { config: RemoteWakeConfig; results: LastResult[] } {
  const config = remoteWakeConfig()
  return {
    config: config.ok ? { ...config, token: '[set]' } : config,
    results: [...st().results.values()].sort((a, b) => b.at - a.at),
  }
}
