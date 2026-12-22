/**
 * What an agent is doing, as one rule every view shares.
 *
 * Before this, each view picked its own colours and the same colour meant
 * different things: green was "working" in the sidebar and "ready for input" in
 * the chat; amber was "waiting" in the sidebar and "working" in the chat; the
 * sidebar also called an agent "waiting" when it had simply been idle for a
 * minute (Claude Code's idle_prompt notification), so "needs you" and "done,
 * holding" looked the same.
 *
 *   working    green, pulsing   a turn is running
 *   needs-you  orange, pulsing  it asked for approval or a question is open
 *   ready      yellow, steady   the turn finished; holding for the next task
 *   offline    grey             no session (hibernated or stopped)
 *
 * From the Claude Code hook: UserPromptSubmit/SessionStart → active;
 * PermissionRequest (tool approvals and AskUserQuestion) → permission_request;
 * Notification(permission_prompt) → waiting_for_input + permission_prompt;
 * Stop → idle; Notification(idle_prompt) → waiting_for_input + idle_prompt,
 * which is only "still idle after a minute", i.e. ready, not needs-you.
 */

/** What a view needs to know whether an agent runs: the server's verdict, or the session status from an older host */
import { msg } from '@/lib/i18n/languages'
export interface LifecycleSubject {
  lifecycle?: 'running' | 'hibernated' | 'stopped-outside' | 'never-run'
  session?: { status?: string } | null
  sessions?: Array<{ status?: string }> | null
}

/**
 * Is the agent running? The server's one verdict (`lifecycle`, from lib/agent-runtime-kind.mjs). A host older than
 * that field sends only the session status, read the old way. Views never decide this themselves.
 */
export function isRunning(agent: LifecycleSubject): boolean {
  if (agent.lifecycle) return agent.lifecycle === 'running'
  return agent.session?.status === 'online' || !!agent.sessions?.some(s => s.status === 'online')
}

/** Asleep in AI Maestro and can be woken (not stopped in its own terminal, not new) */
export function isHibernated(agent: LifecycleSubject): boolean {
  if (agent.lifecycle) return agent.lifecycle === 'hibernated'
  return !isRunning(agent) && (agent.sessions?.length ?? 0) > 0
}

/** Sort order for lists: running, then hibernated, then the rest */
export const statusRank = (agent: LifecycleSubject): number => isRunning(agent) ? 2 : isHibernated(agent) ? 1 : 0

export type AgentPresence = 'working' | 'needs-you' | 'ready' | 'offline' | 'unknown'

/** Hook notification types that mean the agent is blocked on the user */
const NEEDS_YOU_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog'])

/**
 * Does a hook status say anything about what the agent is doing right now?
 * 'ended' (SessionEnd: the CLI exited) and 'started' (a Codex/Gemini SessionStart,
 * whose semantics are unverified) deliberately claim nothing: they are written so a
 * stale 'active' or 'needs you' is overwritten, and every reader treats them as "no
 * hook report" and falls back to the terminal / transcript.
 */
export function claimsActivity(hookStatus?: string | null): boolean {
  return hookStatus !== 'ended' && hookStatus !== 'started'
}

/** Is this hook report the agent blocked on the user (not merely idle)? */
export function hookNeedsYou(hookStatus?: string | null, notificationType?: string | null): boolean {
  if (hookStatus === 'permission_request') return true
  if (hookStatus === 'waiting_for_input') return NEEDS_YOU_NOTIFICATIONS.has(notificationType || '')
  return false
}

/**
 * Any status word (a raw hook status, or the sidebar's own) → the sidebar
 * vocabulary 'active' | 'waiting' | 'idle'. Every broadcast goes through this:
 * the hook posted its raw word ('waiting_for_input'), the server rebroadcast it
 * verbatim, and the sidebar read an unknown word as "Ready" while the chat
 * header, which reads the hook state directly, said "Needs you".
 */
export function normalizeActivityStatus(status?: string | null, notificationType?: string | null): 'active' | 'waiting' | 'idle' {
  if (status === 'active' || status === 'working') return 'active'
  if (status === 'waiting') return 'waiting'
  if (hookNeedsYou(status, notificationType)) return 'waiting'
  return 'idle'
}

export function presenceFrom(opts: {
  online: boolean
  /** Sidebar activity: 'active' | 'waiting' | 'idle' */
  activity?: string | null
  hookStatus?: string | null
  notificationType?: string | null
}): AgentPresence {
  if (!opts.online) return 'offline'
  if (hookNeedsYou(opts.hookStatus, opts.notificationType)) return 'needs-you'
  // A raw hook word in the activity field (older broadcasts): read it as one
  if (opts.activity && !['active', 'waiting', 'idle'].includes(opts.activity)) {
    const n = normalizeActivityStatus(opts.activity, opts.notificationType)
    return n === 'active' ? 'working' : n === 'waiting' ? 'needs-you' : 'ready'
  }
  if (opts.activity === 'waiting') {
    // Older servers report idle_prompt as 'waiting'; only a real block is needs-you
    return opts.hookStatus || opts.notificationType ? 'ready' : 'needs-you'
  }
  if (opts.activity === 'active' || opts.hookStatus === 'active' || opts.hookStatus === 'working') return 'working'
  return 'ready'
}

export interface PresenceStyle {
  label: string
  /** Tooltip */
  title: string
  /** Dot classes */
  dot: string
  /** Text colour for the label */
  text: string
  /** Avatar ring colour */
  ring: string
  /** Bottom edge of the agent header, in the state colour */
  line: string
}

export const PRESENCE_STYLE: Record<AgentPresence, PresenceStyle> = {
  working: {
    label: msg('Working'),
    title: msg('Working: a turn is running'),
    dot: 'bg-emerald-500 ring-2 ring-emerald-500/30 animate-pulse',
    text: 'text-emerald-400',
    ring: 'ring-emerald-500/80',
    line: 'border-emerald-500',
  },
  'needs-you': {
    label: msg('Needs you'),
    title: msg('Needs you: waiting for your approval or answer'),
    dot: 'bg-orange-500 ring-2 ring-orange-500/40 animate-pulse',
    text: 'text-orange-400',
    ring: 'ring-orange-500/90',
    line: 'border-orange-500',
  },
  ready: {
    label: msg('Ready'),
    title: msg('Ready: finished, holding for the next task'),
    dot: 'bg-yellow-400 ring-2 ring-yellow-400/25',
    text: 'text-yellow-300',
    ring: 'ring-yellow-400/60',
    line: 'border-yellow-400',
  },
  offline: {
    label: msg('Offline'),
    title: msg('Offline: no session running'),
    dot: 'bg-gray-500 ring-2 ring-gray-500/30',
    text: 'text-gray-400',
    ring: 'ring-gray-600/40',
    line: 'border-gray-600',
  },
  // Its host cannot be reached: the last list is shown, but nothing is known about it now
  unknown: {
    label: msg('Unknown'),
    title: msg('Unknown: its host cannot be reached right now, or runs an older version'),
    dot: 'border border-dashed border-gray-500',
    text: 'text-gray-500',
    ring: 'ring-gray-600/30',
    line: 'border-gray-700',
  },
}

// ── The activity feed, per agent (server: services/sessions-service.ts getActivity) ──

export type SessionActivityStatus = 'active' | 'idle' | 'waiting'

export interface SessionActivityInfo {
  lastActivity: string
  status: SessionActivityStatus
  hookStatus?: string
  notificationType?: string
  /** Why the agent needs you: "startup blocked: ...", stopped after repeated crashes, or "not answering: ..." */
  blocked?: string
  /** Stuck for too long (F013, lib/stall-alarm.ts): since is ISO */
  stall?: { kind: 'needs-you' | 'working'; since: string }
}

export type SessionActivityMap = Record<string, SessionActivityInfo>

export interface PresenceSubject {
  id?: string
  name?: string
  alias?: string
  session?: { status?: string; tmuxSessionName?: string } | null
  sessions?: Array<{ status?: string }> | null
  lifecycle?: LifecycleSubject['lifecycle']
  /** Set by useAgents on agents of a host that cannot be reached (shown from its last list) */
  hostUnreachable?: boolean
  hostId?: string
}

export function lookupActivity(activity: SessionActivityMap, sessionName?: string | null, agentId?: string | null, hostId?: string | null): SessionActivityInfo | null {
  // An agent on another host is keyed `name@host` too, so one with the same name here cannot hide it
  return (sessionName && hostId ? activity[`${sessionName}@${hostId}`] : undefined)
    || (sessionName ? activity[sessionName] : undefined) || (agentId ? activity[agentId] : undefined) || null
}

/**
 * The one mapping from an agent to its status, used by every view. Whether it runs is the server's verdict
 * (isRunning). A bare { name, id } (no listing fields) is an open terminal or chat: what runs there is live.
 */
export function presenceFromActivity(activity: SessionActivityMap, agent: PresenceSubject): AgentPresence {
  if (agent.hostUnreachable) return 'unknown'
  const listed = agent.lifecycle !== undefined || agent.session !== undefined || agent.sessions !== undefined
  const online = listed ? isRunning(agent) : true
  const info = lookupActivity(activity, agent.name || agent.alias || agent.session?.tmuxSessionName, agent.id, agent.hostId)
  return presenceFrom({ online, activity: info?.status, hookStatus: info?.hookStatus, notificationType: info?.notificationType })
}

/** The stall alarm on an agent (F013), from the same feed; its own host decided it */
export function stallFromActivity(activity: SessionActivityMap, agent: PresenceSubject): SessionActivityInfo['stall'] {
  if (agent.hostUnreachable) return undefined
  return lookupActivity(activity, agent.name || agent.alias || agent.session?.tmuxSessionName, agent.id, agent.hostId)?.stall
}

/** Why an agent needs you when no hook says so (a blocked startup, a crash loop), from the same feed */
export function blockedFromActivity(activity: SessionActivityMap, agent: PresenceSubject): string | undefined {
  if (agent.hostUnreachable) return undefined
  return lookupActivity(activity, agent.name || agent.alias || agent.session?.tmuxSessionName, agent.id, agent.hostId)?.blocked || undefined
}

