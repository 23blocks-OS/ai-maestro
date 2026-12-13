/**
 * MCP restart watcher (per-agent MCP config, step 2; docs/design/per-agent-mcp-config.md "When it applies").
 *
 * When an agent's MCP servers change while its program runs, the program has the old set until it starts again
 * (`mcpApplied`, recorded at each start). Once a minute this restarts such an agent in the same conversation, only
 * when all of these hold:
 *   - the change is settled (no new change for DEBOUNCE_MS): several quick changes make one restart;
 *   - the program runs in AI Maestro (its terminal here, or a remote agent's machine). Offline or hibernated: it
 *     takes the set at its next wake. A session outside AI Maestro is not ours: its card only shows the notice;
 *   - its presence is Ready (the one status feed, getActivity) for the company's `readyMinutes`;
 *   - no approval of the agent is open, and no person typed at its terminal for `personMinutes`;
 *   - its pane, read under withPaneLock, shows no permission menu, no question and no unsent text (typingHold).
 * The times are the company's (`org:` tag -> organization record `mcpRestart`), else the defaults.
 */
import { loadAgents } from '@/lib/agent-registry'
import { isSelf } from '@/lib/hosts-config'
import { getOrg } from '@/lib/org-registry'
import { tagValues } from '@/lib/organization'
import { lookupActivity, presenceFrom } from '@/lib/agent-presence'
import { withPaneLock } from '@/lib/chat-verify.mjs'
import { typingHold } from '@/lib/typing-guard'
import { readQuarantine } from '@/lib/policy-approvals'
import { isRemoteAgent, remoteClientFor } from '@/lib/remote-agent-client'
import { getRuntime } from '@/lib/agent-runtime'
import { runtimeOf } from '@/lib/agent-runtime-kind.mjs'
import { remoteStateOf } from '@/services/shared-state'
import { mcpHash, mcpRestartPending } from '@/services/agent-mcp-service'
import type { SessionActivityInfo } from '@/services/sessions-service'
import { computeSessionName, type Agent } from '@/types/agent'

export const MCP_RESTART_DEFAULTS = { readyMinutes: 2, personMinutes: 10 }
/** A change must stand this long before it restarts anything: a module that writes three times makes one restart */
export const DEBOUNCE_MS = 30_000
/** After a failed restart, wait this long before trying again */
const RETRY_MS = 10 * 60_000
/** At most this many restarts a pass */
const MAX_PER_PASS = 3

export interface McpRestartDeps {
  activity: () => Promise<Record<string, SessionActivityInfo>>
  /** Its program runs in AI Maestro now (terminal here, or a remote agent's machine) */
  running: (agent: Agent) => Promise<boolean>
  /** A person typed at its terminal within `ms` */
  personWithin: (agent: Agent, ms: number) => Promise<boolean>
  openApproval: (agent: Agent) => boolean
  /** The pane with escapes (tmux -e); '' when it cannot be read */
  pane: (agent: Agent) => Promise<string>
  restart: (agentId: string) => Promise<{ status: number }>
  now: () => number
}

const g = globalThis as { _aimMcpPending?: Map<string, { hash: string; since: number; failedAt?: number }>; _aimMcpWatcher?: ReturnType<typeof setInterval> }
/** agent id -> the record hash first seen pending, since when, and the last failed restart */
const pending = (g._aimMcpPending ??= new Map())

/** The restart times for this agent's company, in ms */
export function restartTimes(agent: Pick<Agent, 'tags'>): { readyMs: number; personMs: number } {
  const org = tagValues(agent.tags, 'org')[0]
  const own = org ? getOrg(org)?.mcpRestart : undefined
  return {
    readyMs: (own?.readyMinutes ?? MCP_RESTART_DEFAULTS.readyMinutes) * 60_000,
    personMs: (own?.personMinutes ?? MCP_RESTART_DEFAULTS.personMinutes) * 60_000,
  }
}

const sessionOf = (agent: Agent) => computeSessionName(agent.name || agent.alias || '', 0)
/** The same lock keys the chat and the notices take (server.mjs, lib/remote-agent-chat) */
const lockKey = (agent: Agent) => isRemoteAgent(agent) ? `remote:${agent.id}` : sessionOf(agent)

const defaultDeps: McpRestartDeps = {
  activity: async () => (await import('@/services/sessions-service')).getActivity({ localOnly: true }),
  running: async agent => {
    if (isRemoteAgent(agent)) return !!remoteStateOf(agent.id, agent)
    const tmuxLive = await getRuntime().sessionExists(sessionOf(agent))
    // A stream restarts on reconnect (step 3); a session outside AI Maestro is not ours to restart
    return runtimeOf(agent, { tmuxLive }) === 'terminal'
  },
  personWithin: async (agent, ms) => {
    if (isRemoteAgent(agent)) {
      const r = (await remoteClientFor(agent).status()).restart
      return r?.state === 'held-person' || (typeof r?.typedMsAgo === 'number' && r.typedMsAgo < ms)
    }
    const at = (globalThis as { __aimPersonTypedAt?: Map<string, number> }).__aimPersonTypedAt?.get(sessionOf(agent))
    return !!at && Date.now() - at < ms
  },
  openApproval: agent => {
    try {
      const now = Date.now()
      return readQuarantine().entries.some(e => e.status === 'pending' && Date.parse(e.expires_at) > now &&
        [e.fromParty, e.toParty].some(p => p?.kind === 'agent' && p.id === agent.id))
    } catch { return true } // the store cannot be read: assume one is open
  },
  pane: async agent => isRemoteAgent(agent)
    ? remoteClientFor(agent).capture(60, { escapes: true }).catch(() => '')
    : getRuntime().capturePaneRaw(sessionOf(agent), 60),
  restart: async id => (await import('@/services/agents-core-service')).restartAgentResuming(id),
  now: () => Date.now(),
}

export type McpRestartOutcome = 'restarted' | 'restart-failed'

/** One pass. Returns what it did (for tests and the log) */
export async function checkMcpRestarts(deps: McpRestartDeps = defaultDeps): Promise<{ agent: string; did: McpRestartOutcome }[]> {
  const done: { agent: string; did: McpRestartOutcome }[] = []
  let activity: Record<string, SessionActivityInfo> | null = null
  const now = deps.now()
  const seen = new Set<string>()
  let full = false
  for (const agent of loadAgents()) {
    if (done.length >= MAX_PER_PASS) { full = true; break }
    if (agent.deletedAt || (agent.hostId && !isSelf(agent.hostId)) || !mcpRestartPending(agent)) continue
    const name = agent.name || agent.alias
    if (!name) continue
    seen.add(agent.id)
    // Debounce: a newer change starts the wait again
    const hash = mcpHash(agent.mcp?.servers)
    const p = pending.get(agent.id)
    if (!p || p.hash !== hash) { pending.set(agent.id, { hash, since: now }); continue }
    if (now - p.since < DEBOUNCE_MS || (p.failedAt && now - p.failedAt < RETRY_MS)) continue
    if (!(await deps.running(agent))) continue
    const { readyMs, personMs } = restartTimes(agent)
    activity ??= await deps.activity()
    const info = lookupActivity(activity, name, agent.id) as SessionActivityInfo | null
    if (!info || info.blocked) continue
    if (presenceFrom({ online: true, activity: info.status, hookStatus: info.hookStatus, notificationType: info.notificationType }) !== 'ready') continue
    const readySince = Date.parse(info.remote?.idleSince || info.lastActivity)
    if (!Number.isFinite(readySince) || now - readySince < readyMs) continue
    if (deps.openApproval(agent)) continue
    if (await deps.personWithin(agent, personMs).catch(() => true)) continue
    // The pane last, under its lock: no menu, no question, no unsent text. Unreadable: wait
    const clear = await withPaneLock(lockKey(agent), async () => {
      const pane = await deps.pane(agent).catch(() => '')
      return !!pane.trim() && typingHold(pane, agent.program) === null
    })
    if (!clear) continue
    const r = await deps.restart(agent.id)
    const ok = r.status === 200
    if (ok) pending.delete(agent.id)
    else pending.set(agent.id, { ...p, failedAt: now })
    console.log(`[MCP] ${name}'s MCP servers changed; ${ok ? 'restarted it at an idle moment, in the same conversation' : `the restart failed (${r.status}); trying again in ${RETRY_MS / 60_000} minutes`}`)
    done.push({ agent: name, did: ok ? 'restarted' : 'restart-failed' })
  }
  // An agent no longer pending (started again by a person, or the change undone) starts fresh next time
  if (!full) for (const id of pending.keys()) if (!seen.has(id)) pending.delete(id)
  return done
}

/** Started at server start; one pass a minute. Cheap: an agent whose record matches what it started with is skipped */
export function ensureMcpRestartWatcher(): void {
  if (g._aimMcpWatcher || process.env.VITEST) return
  let running = false
  g._aimMcpWatcher = setInterval(() => {
    if (running) return
    running = true
    checkMcpRestarts().catch(e => console.warn(`[MCP] restart check failed: ${e.message}`)).finally(() => { running = false })
  }, 60_000)
  g._aimMcpWatcher.unref?.()
}

/** For tests */
export function resetMcpRestartState(): void { pending.clear() }
