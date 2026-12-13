/**
 * MCP restart watcher (per-agent MCP config, step 2; docs/design/per-agent-mcp-config.md "When it applies").
 *
 * When an agent's MCP servers change while its program runs, the program has the old set until it starts again
 * (`mcpApplied`, recorded at each start). Once a minute this restarts such an agent in the same conversation, only
 * when all of these hold:
 *   - its program is Claude Code (the only one whose input box and working state the pane readers know; another
 *     program's card says "restart the agent to apply" and nothing restarts by itself);
 *   - the change is settled (no new change for DEBOUNCE_MS): several quick changes make one restart. The same target
 *     is never restarted twice within SUCCESS_BACKOFF_MS;
 *   - the program runs in AI Maestro (its terminal here, or a remote agent's machine). Offline or hibernated: it
 *     takes the set at its next wake. A session outside AI Maestro is not ours: its card only shows the notice;
 *   - its presence is Ready (the one status feed, getActivity, read fresh for each agent) for `readyMinutes`;
 *   - no approval of the agent is open, and no person typed at any of its terminals for `personMinutes`;
 *   - its pane shows no permission menu, no question, no unsent text (typingHold) and no running turn
 *     ("esc to interrupt").
 * All of it is checked once, then again under the pane lock right before the stop (restartAgentResuming `gate`),
 * so a chat send queued meanwhile runs after the stop. The times are the company's (`org:` tag -> organization
 * record `mcpRestart`), else the defaults. A restart that stopped the program but could not start it again is said
 * loudly, pushed to the person as needs-you, and shown on the card.
 */
import { loadAgents, getAgent, updateAgent } from '@/lib/agent-registry'
import { isSelf } from '@/lib/hosts-config'
import { getOrg } from '@/lib/org-registry'
import { tagValues } from '@/lib/organization'
import { lookupActivity, presenceFrom } from '@/lib/agent-presence'
import { typingHold, QUESTION_REASON } from '@/lib/typing-guard'
import { readQuarantine } from '@/lib/policy-approvals'
import { isRemoteAgent, remoteClientFor } from '@/lib/remote-agent-client'
import { getRuntime } from '@/lib/agent-runtime'
import { runtimeOf } from '@/lib/agent-runtime-kind.mjs'
import { matchProgramName } from '@/lib/program-names'
import { remoteStateOf } from '@/services/shared-state'
import { mcpHash, mcpRestartPending } from '@/services/agent-mcp-service'
import type { SessionActivityInfo } from '@/services/sessions-service'
import { computeSessionName, parseSessionName, type Agent } from '@/types/agent'

export const MCP_RESTART_DEFAULTS = { readyMinutes: 2, personMinutes: 10 }
/** A change must stand this long before it restarts anything: a module that writes three times makes one restart */
export const DEBOUNCE_MS = 30_000
/** Never restart one agent for the same target twice within this: a start that does not record the set must not loop */
export const SUCCESS_BACKOFF_MS = 30 * 60_000
/** After a failed restart, wait this long before trying again */
const RETRY_MS = 10 * 60_000
/** At most this many restarts a pass */
const MAX_PER_PASS = 3
/** Claude Code's footer while a turn runs; typingHold does not see a running turn */
const WORKING_RE = /esc to interrupt/i

export interface McpRestartDeps {
  /** The activity feed, read fresh at each call */
  activity: () => Promise<Record<string, SessionActivityInfo>>
  /** Its program runs in AI Maestro now (terminal here, or a remote agent's machine) */
  running: (agent: Agent) => Promise<boolean>
  /** A person typed at one of its terminals within `ms` */
  personWithin: (agent: Agent, ms: number) => Promise<boolean>
  openApproval: (agent: Agent) => boolean
  /** The pane with escapes (tmux -e); '' when it cannot be read */
  pane: (agent: Agent) => Promise<string>
  /** restartAgentResuming with the gate asked under the pane lock right before the stop */
  restart: (agentId: string, gate: () => Promise<string | null>) => Promise<{ status: number; stopped?: boolean; data?: unknown }>
  /** The person is told the agent needs them (it was stopped and did not start again) */
  notify: (agent: Agent) => void
  now: () => number
}

const g = globalThis as {
  _aimMcpPending?: Map<string, { hash: string; since: number; failedAt?: number }>
  _aimMcpRestarted?: Map<string, { hash: string; at: number }>
  _aimMcpWatcher?: ReturnType<typeof setInterval>
}
/** agent id -> the record hash first seen pending, since when, and the last failed restart */
const pending = (g._aimMcpPending ??= new Map())
/** agent id -> the target of its last successful restart, and when */
const restarted = (g._aimMcpRestarted ??= new Map())

/** The restart times for this agent's company, in ms */
export function restartTimes(agent: Pick<Agent, 'tags'>): { readyMs: number; personMs: number } {
  const org = tagValues(agent.tags, 'org')[0]
  const own = org ? getOrg(org)?.mcpRestart : undefined
  return {
    readyMs: (own?.readyMinutes ?? MCP_RESTART_DEFAULTS.readyMinutes) * 60_000,
    personMs: (own?.personMinutes ?? MCP_RESTART_DEFAULTS.personMinutes) * 60_000,
  }
}

/** Only Claude Code restarts by itself (see the header) */
export const autoRestarts = (agent: Pick<Agent, 'program'>): boolean => matchProgramName(agent.program)?.kind === 'claude'

const sessionOf = (agent: Agent) => computeSessionName(agent.name || agent.alias || '', 0)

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
    // Any of its sessions (name, name_1, ...): server.mjs notes each keystroke by session name
    const typed = (globalThis as { __aimPersonTypedAt?: Map<string, number> }).__aimPersonTypedAt
    const name = agent.name || agent.alias
    return [...(typed || [])].some(([session, at]) => parseSessionName(session).agentName === name && Date.now() - at < ms)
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
  restart: async (id, gate) => (await import('@/services/agents-core-service')).restartAgentResuming(id, { gate }),
  notify: agent => { import('@/lib/push-expo').then(m => m.pushNeedsYou(agent.id)).catch(() => { /* push is best effort */ }) },
  now: () => Date.now(),
}

/** Why this agent must not restart now, or null. Reads everything fresh: it runs again under the pane lock */
async function blocker(agent: Agent, deps: McpRestartDeps): Promise<string | null> {
  const name = agent.name || agent.alias || ''
  const { readyMs, personMs } = restartTimes(agent)
  const info = lookupActivity(await deps.activity(), name, agent.id) as SessionActivityInfo | null
  if (!info) return 'no status'
  if (info.blocked) return 'blocked'
  if (presenceFrom({ online: true, activity: info.status, hookStatus: info.hookStatus, notificationType: info.notificationType }) !== 'ready') return 'not ready'
  const readySince = Date.parse(info.remote?.idleSince || info.lastActivity)
  if (!Number.isFinite(readySince) || deps.now() - readySince < readyMs) return 'not ready long enough'
  if (deps.openApproval(agent)) return 'an approval is open'
  if (await deps.personWithin(agent, personMs).catch(() => true)) return 'a person is at its terminal'
  const pane = await deps.pane(agent).catch(() => '')
  if (!pane.trim()) return 'the pane cannot be read'
  if (WORKING_RE.test(pane.split('\n').filter(l => l.trim()).slice(-15).join('\n'))) return 'a turn is running'
  return typingHold(pane, agent.program)
}

/**
 * Why a person's "Restart now" must wait, or null: only what a restart would destroy (an open question, permission
 * menu or approval, a running turn, unsent text). Unlike the watcher there is no idle time and no typing clock: the
 * person asked. Asked under the pane lock right before the stop (restartAgentResuming `gate`).
 */
export async function personRestartBlocker(agent: Agent, deps: Pick<McpRestartDeps, 'activity' | 'openApproval' | 'pane'> = defaultDeps): Promise<string | null> {
  const info = lookupActivity(await deps.activity(), agent.name || agent.alias || '', agent.id) as SessionActivityInfo | null
  const presence = info && presenceFrom({ online: true, activity: info.status, hookStatus: info.hookStatus, notificationType: info.notificationType })
  if (presence === 'working') return 'a turn is running'
  if (presence === 'needs-you') return QUESTION_REASON
  if (deps.openApproval(agent)) return 'an approval is open'
  const pane = await deps.pane(agent).catch(() => '')
  if (!pane.trim()) return 'the pane cannot be read'
  if (WORKING_RE.test(pane.split('\n').filter(l => l.trim()).slice(-15).join('\n'))) return 'a turn is running'
  return typingHold(pane, agent.program)
}

export type McpRestartOutcome = 'restarted' | 'restart-failed' | 'stopped-not-started'

/** One pass. Returns what it did (for tests and the log) */
export async function checkMcpRestarts(deps: McpRestartDeps = defaultDeps): Promise<{ agent: string; did: McpRestartOutcome }[]> {
  const done: { agent: string; did: McpRestartOutcome }[] = []
  const now = deps.now()
  const seen = new Set<string>()
  let full = false
  for (const [id, r] of restarted) if (now - r.at >= SUCCESS_BACKOFF_MS) restarted.delete(id)
  for (const agent of loadAgents()) {
    if (done.length >= MAX_PER_PASS) { full = true; break }
    if (agent.deletedAt || (agent.hostId && !isSelf(agent.hostId)) || !mcpRestartPending(agent) || !autoRestarts(agent)) continue
    const name = agent.name || agent.alias
    if (!name) continue
    seen.add(agent.id)
    // Debounce: a newer change starts the wait again
    const hash = mcpHash(agent.mcp?.servers)
    const p = pending.get(agent.id)
    if (!p || p.hash !== hash) { pending.set(agent.id, { hash, since: now }); continue }
    if (now - p.since < DEBOUNCE_MS || (p.failedAt && now - p.failedAt < RETRY_MS)) continue
    if (restarted.get(agent.id)?.hash === hash) continue // restarted for this target already: the start did not take it
    if (!(await deps.running(agent))) continue
    if (await blocker(agent, deps)) continue
    // Again under the pane lock, right before the stop: a send queued meanwhile runs after it
    const r = await deps.restart(agent.id, () => blocker(getAgent(agent.id) || agent, deps))
    if (r.status === 409 && (r.data as { held?: string } | undefined)?.held) continue
    const ok = r.status === 200
    if (ok) { pending.delete(agent.id); restarted.set(agent.id, { hash, at: now }) }
    else pending.set(agent.id, { ...p, failedAt: now })
    if (!ok && r.stopped) {
      // Stopped and not started: offline now, and the watcher skips offline agents. Say it everywhere
      console.error(`[MCP] ${name} was stopped to load its changed MCP servers but did not start again (${r.status}); it is offline until someone wakes it`)
      const current = getAgent(agent.id)?.mcpApplied
      updateAgent(agent.id, { mcpApplied: { ...(current || { hash: mcpHash([]) }), restartFailed: new Date(now).toISOString() } } as Partial<Agent>)
      deps.notify(agent)
      done.push({ agent: name, did: 'stopped-not-started' })
      continue
    }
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
export function resetMcpRestartState(): void { pending.clear(); restarted.clear() }
