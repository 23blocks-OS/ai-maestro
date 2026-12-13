/**
 * Stall alarm (F013): tell a person when an agent is stuck, so a stall never waits for someone to open the dashboard.
 *
 * Two stalls, both read from the one status source (getActivity, through presenceFromActivity), never from a view:
 *   needs-you  the agent's status is Needs you (a question, a permission, a blocked startup, a crash loop) for
 *              `needsYouMinutes`, counted from the first pass that saw it;
 *   working    the status is Working but the feed has heard nothing from it (no hook report, no terminal output:
 *              its lastActivity) for `workingMinutes`. Claude Code reports each finished tool batch at least once a
 *              minute, so this is one tool or model call that has not come back. Keep it under the 15 minute hook
 *              TTL (lib/session-idle.ts): past that the feed itself stops saying Working.
 * A stalled agent gets one push (lib/push-expo.ts pushStall, the needs_you channel), again after REPEAT_MS, then no
 * more until it moves on. Moving on (any other status, or new activity while working) clears the alarm at once.
 * The alarm is shown on the agent's card: getActivity adds `stall` to its feed entry (stallOf), and the feed carries
 * it to other hosts over /mesh. It never acts on the agent.
 *
 * Multi-host: a host alarms only the agents it runs (its own registry, its own local feed), so an agent is alarmed
 * by exactly one host; the others see the alarm in the feed copy and send nothing.
 *
 * Runs on the server's minute tick (server.mjs, next to the webhook needs check).
 */
import { lookupActivity, presenceFromActivity, type SessionActivityMap } from '@/lib/agent-presence'
import { isSelf } from '@/lib/hosts-config'
import type { Agent } from '@/types/agent'

export type StallKind = 'needs-you' | 'working'
/** On the feed entry of a stalled agent: what kind, and since when (ISO) it has been in that state */
export interface Stall { kind: StallKind; since: string }

export const STALL_DEFAULTS = { needsYouMinutes: 15, workingMinutes: 10 }
/** After the first push, push again after these waits (the second, the third), then stay quiet until it moves on */
export const REPEAT_MS = [60 * 60_000, 4 * 60 * 60_000]

/** Minutes per kind, from AIM_STALL_NEEDS_YOU_MINUTES and AIM_STALL_WORKING_MINUTES; 0 turns that kind off */
export function stallThresholds(env: Record<string, string | undefined> = process.env): Record<StallKind, number> {
  const read = (v: string | undefined, d: number) => (v !== undefined && v.trim() !== '' && Number(v) >= 0 ? Number(v) : d)
  return {
    'needs-you': read(env.AIM_STALL_NEEDS_YOU_MINUTES, STALL_DEFAULTS.needsYouMinutes) * 60_000,
    working: read(env.AIM_STALL_WORKING_MINUTES, STALL_DEFAULTS.workingMinutes) * 60_000,
  }
}

export interface StallDeps {
  /** This host's agents, with the server's lifecycle verdict (listAgents) */
  agents: () => Promise<Agent[]>
  /** The status feed of this host only (getActivity({ localOnly: true })) */
  activity: () => Promise<SessionActivityMap>
  notify: (agentId: string, kind: StallKind, minutes: number) => void
  now: () => number
  env?: Record<string, string | undefined>
}

interface Tracked { kind: StallKind; since: number; sent: number; lastSent: number; alarmed: boolean }
const g = globalThis as { _aimStalls?: Map<string, Tracked> }
/** agent id -> its current stuck state. In memory: a restart counts needs-you from the first pass again */
const tracked = (g._aimStalls ??= new Map())

/** The alarm on this agent now, for its feed entry; undefined when it is not stalled */
export function stallOf(agentId: string): Stall | undefined {
  const s = tracked.get(agentId)
  return s?.alarmed ? { kind: s.kind, since: new Date(s.since).toISOString() } : undefined
}

/** One pass over this host's agents. Returns the pushes it sent (for tests and the log) */
export async function checkStalls(deps: StallDeps): Promise<{ agentId: string; kind: StallKind; minutes: number }[]> {
  const now = deps.now()
  const limits = stallThresholds(deps.env)
  const [agents, activity] = await Promise.all([deps.agents(), deps.activity()])
  const sent: { agentId: string; kind: StallKind; minutes: number }[] = []
  const seen = new Set<string>()
  for (const agent of agents) {
    // Another host's agent is that host's to alarm
    if (agent.deletedAt || (agent.hostId && !isSelf(agent.hostId))) continue
    // hostId undefined: the local entry, never a peer's copy of an agent with the same name
    const presence = presenceFromActivity(activity, { ...agent, hostId: undefined })
    const info = lookupActivity(activity, agent.name || agent.alias, agent.id)
    const prev = tracked.get(agent.id)
    let kind: StallKind | null = null, since = now
    if (presence === 'needs-you' && limits['needs-you'] > 0) {
      kind = 'needs-you'
      since = prev?.kind === 'needs-you' ? prev.since : now
    } else if (presence === 'working' && limits.working > 0) {
      const last = Date.parse(info?.lastActivity || '')
      if (Number.isFinite(last)) { kind = 'working'; since = Math.min(last, now) }
    }
    if (!kind) continue
    seen.add(agent.id)
    // New activity while working moves `since`: that is progress, the alarm starts over
    const s: Tracked = prev && prev.kind === kind && prev.since === since ? prev : { kind, since, sent: 0, lastSent: 0, alarmed: false }
    tracked.set(agent.id, s)
    s.alarmed = now - since >= limits[kind]
    if (!s.alarmed || s.sent > REPEAT_MS.length || (s.sent > 0 && now - s.lastSent < REPEAT_MS[s.sent - 1])) continue
    s.sent++
    s.lastSent = now
    const minutes = Math.floor((now - since) / 60_000)
    console.log(`[Stall] ${agent.name || agent.id}: ${kind === 'needs-you' ? 'waiting for a person' : 'no progress'} for ${minutes} min; told a person (${s.sent}/${REPEAT_MS.length + 1})`)
    deps.notify(agent.id, kind, minutes)
    sent.push({ agentId: agent.id, kind, minutes })
  }
  for (const id of tracked.keys()) if (!seen.has(id)) tracked.delete(id)
  return sent
}

const defaultDeps: StallDeps = {
  agents: async () => {
    const r = await (await import('@/services/agents-core-service')).listAgents()
    if (!r.data || !('agents' in r.data)) throw new Error('agents could not be listed')
    return r.data.agents
  },
  activity: async () => (await import('@/services/sessions-service')).getActivity({ localOnly: true }) as Promise<SessionActivityMap>,
  notify: (agentId, kind, minutes) => { import('@/lib/push-expo').then(m => m.pushStall(agentId, kind, minutes)).catch(() => { /* push is best effort */ }) },
  now: () => Date.now(),
}

let running = false
/** The minute tick (server.mjs). A pass still running skips this one */
export function stallTick(): void {
  if (running) return
  running = true
  checkStalls(defaultDeps).catch(e => console.warn(`[Stall] check failed: ${(e as Error).message}`)).finally(() => { running = false })
}

/** For tests */
export function resetStalls(): void { tracked.clear() }
