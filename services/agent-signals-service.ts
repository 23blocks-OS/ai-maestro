/**
 * The agent signals board (GET /api/agents/signals): every online agent on every host with its status, how busy it
 * is, unreachable hosts and recent message deliveries, in one answer. The board page (/signals), the sidebar panel
 * and the app read this; it replaces the board's own Node server (23blocks-OS/ai-maestro-visualization-experiments,
 * agent-signals/), which made four calls to AI Maestro and kept its own copy of the presence rule.
 *
 * Status comes from the one feed (getActivity) through presenceFromActivity, the function every dashboard view uses.
 * Every source has a time limit: on mini-lola the board's loop froze twice behind one request that never settled.
 */
import { getUnifiedAgents } from '@/services/agents-core-service'
import { getActivity } from '@/services/sessions-service'
import { getSnapshots } from '@/services/status-snapshots-service'
import { getWorldEvents } from '@/services/world-events-service'
import { getSelfHostId } from '@/lib/hosts-config'
import { presenceFromActivity, type AgentPresence, type SessionActivityMap } from '@/lib/agent-presence'
import { createSpendTracker, levelFromRate } from '@/lib/spend-rate.mjs'
import type { ServiceResult } from '@/services/service-errors'

export interface AgentSignals {
  generatedAt: number
  counts: { working: number; needsYou: number }
  /** Every online agent; the board draws only working and needs-you, and fades a line out when it turns ready */
  agents: Array<{ id: string; name: string; hostId: string; presence: AgentPresence; level?: number }>
  /** Hosts with agents that have not answered for DOWN_AFTER_MS */
  hostsDown: Array<{ id: string; since: number }>
  /** Message deliveries in the last EVENT_WINDOW_MS (a line jumps once per id) */
  events: Array<{ id: string; agentId: string; at: number }>
}

const AGENTS_EVERY_MS = 20_000 // the agent list changes rarely; status comes from the feed on every call
const AGENTS_STALE_MS = 90_000
const ACTIVITY_STALE_MS = 30_000
const DOWN_AFTER_MS = 45_000
const EVENT_WINDOW_MS = 20_000
const LIMIT_MS = 8_000
// Message events wait up to 2 s on a host that does not answer (an offline peer): the answer never waits for them
// longer than this, and uses the last list instead, so status reaches the board without that delay
const EVENTS_WAIT_MS = 50

type Unified = Extract<Awaited<ReturnType<typeof getUnifiedAgents>>['data'], { agents: unknown }>

interface SignalsState {
  unified: Unified | null
  unifiedAt: number
  unifiedOkAt: number
  activity: SessionActivityMap
  activityOkAt: number
  failSince: Map<string, number> // host id -> when it stopped answering (only hosts seen with agents)
  hadAgents: Set<string>
  spend: ReturnType<typeof createSpendTracker>
  events: AgentSignals['events']
  eventsFetch: Promise<void> | null
}
const g = globalThis as typeof globalThis & { _agentSignals?: SignalsState }
const state = (): SignalsState => (g._agentSignals ??= {
  unified: null, unifiedAt: -Infinity, unifiedOkAt: -Infinity, activity: {}, activityOkAt: -Infinity,
  failSince: new Map(), hadAgents: new Set(), spend: createSpendTracker(), events: [], eventsFetch: null,
})

/** Settles within ms, whatever the promise does */
export function limited<T>(p: Promise<T>, ms = LIMIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms) }),
  ])
}

async function refreshAgents(s: SignalsState, now: number) {
  if (now - s.unifiedAt < AGENTS_EVERY_MS) return
  s.unifiedAt = now
  try {
    const r = await limited(getUnifiedAgents({ query: null, includeOffline: false, timeout: 3000 }))
    if (!r.data || !('agents' in r.data) || !Array.isArray(r.data.agents)) return
    const data: Unified = r.data
    s.unified = data
    s.unifiedOkAt = now
    for (const h of data.hosts ?? []) {
      const id = h.host?.id
      if (!id) continue
      if (h.success) {
        if (h.agentCount > 0) s.hadAgents.add(id)
        s.failSince.delete(id)
      } else if (s.hadAgents.has(id) && !s.failSince.has(id)) s.failSince.set(id, now)
    }
  } catch (e) {
    console.warn('[agent-signals] agent list:', (e as Error).message) // keep the last list until it is stale
  }
}

async function refreshActivity(s: SignalsState, now: number) {
  try {
    s.activity = await limited(getActivity({ localOnly: false }))
    s.activityOkAt = now
  } catch (e) {
    console.warn('[agent-signals] activity:', (e as Error).message)
  }
  try {
    const snaps = getSnapshots({ now }) as Record<string, { cost?: number }>
    for (const [key, snap] of Object.entries(snaps)) if (typeof snap?.cost === 'number') s.spend.add(key, snap.cost, now)
    s.spend.forget(new Set(Object.keys(snaps)))
  } catch { /* spend is an extra: without it the waves swing as before */ }
}

/** The last message events, refreshed by one fetch at a time; waits for it only EVENTS_WAIT_MS */
async function recentEvents(s: SignalsState, now: number): Promise<AgentSignals['events']> {
  s.eventsFetch ??= limited(getWorldEvents({ since: now - EVENT_WINDOW_MS, localOnly: false, selfHostId: getSelfHostId() }), 3000)
    .then(r => { s.events = (r.data && 'events' in r.data ? r.data.events : []).map(e => ({ id: e.id, agentId: e.toAgentId, at: e.ts })) })
    .catch(() => { /* jumps are an extra: keep the last list */ })
    .finally(() => { s.eventsFetch = null })
  await limited(s.eventsFetch, EVENTS_WAIT_MS).catch(() => {})
  return s.events.filter(e => now - e.at <= EVENT_WINDOW_MS)
}

export async function getAgentSignals(now = Date.now()): Promise<ServiceResult<AgentSignals>> {
  const s = state()
  const [, , events] = await Promise.all([refreshAgents(s, now), refreshActivity(s, now), recentEvents(s, now)])
  const activity = now - s.activityOkAt <= ACTIVITY_STALE_MS ? s.activity : {}
  const selfId = getSelfHostId()
  const agents: AgentSignals['agents'] = []
  if (s.unified && now - s.unifiedOkAt <= AGENTS_STALE_MS) {
    for (const { agent, sourceHost } of s.unified.agents) {
      const hostId = sourceHost?.id || agent.hostId || selfId
      const presence = presenceFromActivity(activity, { ...agent, hostId: hostId === selfId ? undefined : hostId })
      if (presence === 'offline') continue
      const level = levelFromRate(s.spend.rate(agent.id, now) ?? s.spend.rate(agent.name, now))
      agents.push({ id: agent.id, name: agent.label || agent.name, hostId, presence, ...(level == null ? {} : { level }) })
    }
  }
  agents.sort((a, b) => a.name.localeCompare(b.name) || a.hostId.localeCompare(b.hostId))
  const hostsDown = [...s.failSince].filter(([, since]) => now - since >= DOWN_AFTER_MS)
    .map(([id, since]) => ({ id, since })).sort((a, b) => a.id.localeCompare(b.id))
  return {
    data: {
      generatedAt: now,
      counts: { working: agents.filter(a => a.presence === 'working').length, needsYou: agents.filter(a => a.presence === 'needs-you').length },
      agents, hostsDown, events,
    },
    status: 200,
  }
}
