'use client'

import { serverText } from '@/lib/server-text'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { ArrowLeft, Globe, Loader2, AlertCircle, RefreshCw, FlaskConical, Search, ChevronRight, Activity, ListChecks, Share2, History, Box, LayoutGrid, Network } from 'lucide-react'
import { useHosts } from '@/hooks/useHosts'
import { usePeople } from '@/hooks/usePeople'
import { managerName } from '@/lib/manager-links'
import { useAgents } from '@/hooks/useAgents'
import { useOrgs } from '@/hooks/useOrgs'
import { useSessionActivity } from '@/hooks/useSessionActivity'
import { useExperiment } from '@/hooks/useExperiment'
import { useWorldEvents, type WorldEventView } from '@/hooks/useWorldEvents'
import { useWorldHistory } from '@/hooks/useWorldHistory'
import { useWorldTeams } from '@/hooks/useWorldTeams'
import { useOpenTasks } from '@/hooks/useOpenTasks'
import { VersionChecker } from '@/components/VersionChecker'
import { PRESENCE_STYLE, type AgentPresence } from '@/lib/agent-presence'
import { agentDisplay } from '@/lib/organization'
import { groupAgents, isSandboxAgent, type WorldGroupMode } from '@/lib/world/grouping'
import type { WorldAway, WorldFigure, WorldLens } from '@/components/world/WorldScene'
import { splitAway } from '@/lib/world/stage'
import { ZONE_MODES, bestZoneMode, zoneAgents, type ZoneMode } from '@/lib/world/zones'
import {
  eventsBetween, eventsWithin, idByName, liftTies, outsideTies, reportTies, talkTies, taskTies, tiesAmong, waitingOnYou, workByAgent,
  type AgentTie,
} from '@/lib/world/relations'
import { AgentPanel, ManagersPanel, ReplayBar, TeamsList, TiesList, WaitingList, type ManagerRow, type NoManagerRow, type PairRow, type Partner, type ReplayState } from '@/components/world/WorldPanels'
import { suggestManager, wouldLoop } from '@/lib/agent-manager'
import { getAgentBaseUrl } from '@/lib/agent-utils'
import { PULSE_MS, type WorldPulse } from '@/lib/world/pulse'
import Minimap from '@/components/world/Minimap'
import OfficeView from '@/components/world/OfficeView'
import { useT, msg, rich } from '@/lib/i18n'

// The 3D scene is client-only and code-split, like Zoom's heavy views
const WorldScene = dynamic(() => import('@/components/world/WorldScene'), {
  ssr: false,
  loading: () => (
    <div className="flex h-full items-center justify-center">
      <Loader2 className="h-8 w-8 animate-spin text-teal-500" />
    </div>
  ),
})

// Org first: a company's agents live on several machines, so an org is one island and the hosts
// are only where its agents happen to run. "By location" is the other cut. (The org + host mode
// stays in lib/world/grouping.ts; it is no longer offered, because an org spans locations.)
const MODES: Array<{ id: WorldGroupMode; label: string; title: string }> = [
  { id: 'org', label: msg('By org'), title: msg('One island per organization, whatever machines its agents run on') },
  { id: 'host', label: msg('By location'), title: msg('One island per host: where the agents run') },
]

type StatusFilter = 'all' | AgentPresence
const FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: msg('All') },
  { id: 'needs-you', label: msg('Needs you') },
  { id: 'working', label: msg('Working') },
  { id: 'ready', label: msg('Ready') },
  { id: 'offline', label: msg('Offline') },
]

const LENSES: Array<{ id: WorldLens; label: string; title: string; icon: typeof Activity }> = [
  { id: 'status', label: msg('Status'), title: msg('Who is working, ready, waiting for you or offline'), icon: Activity },
  { id: 'work', label: msg('Work'), title: msg("What is on each agent's plate, and what is waiting on you"), icon: ListChecks },
  { id: 'relations', label: msg('Relations'), title: msg('Who works with whom: messages and shared cards'), icon: Share2 },
  { id: 'reports', label: msg('Reports'), title: msg("Who reports to whom: each agent's manager, person or agent"), icon: Network },
]

const localDate = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

type Renderer = '3d' | '2d'
const RENDERER_KEY = 'aim-world-renderer'

/** WebGL available? Without it the 3D map cannot draw, so the office is the way in */
function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch {
    return false
  }
}

/** The saved choice; with none, the 2D office on a phone or without WebGL, the 3D map otherwise */
function initialRenderer(): Renderer {
  try {
    const saved = localStorage.getItem(RENDERER_KEY)
    if (saved === '2d' || saved === '3d') return saved
  } catch { /* storage blocked: fall through to the default */ }
  return window.innerWidth < 640 || !webglAvailable() ? '2d' : '3d'
}

const PRESENCE_RANK: Record<AgentPresence, number> = { 'needs-you': 0, working: 1, ready: 2, unknown: 3, offline: 4 }

/**
 * World: every host / org as an island and its agents as figures on it.
 * Same data as Zoom and Org (useAgents across hosts, org records, the shared
 * presenceOf) — this page only groups it (lib/world/grouping.ts) and draws it.
 */
function WorldContent() {
  const t = useT()
  const { hosts } = useHosts()
  // The People directory of every host: managers are stored as person ids
  const { people: directory } = usePeople(hosts)
  const people = useMemo(() => directory.map(p => ({ id: p.id, displayName: p.displayName, email: p.email })), [directory])
  const { agents: allAgents, loading, error, refreshAgents } = useAgents()
  const { orgs: records } = useOrgs(hosts)
  const { presenceOf } = useSessionActivity()
  const [mode, setMode] = useState<WorldGroupMode>('org')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  // Three levels: the overview, an island (its buildings), a building (its agents)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [selectedBuildingKey, setSelectedBuildingKey] = useState<string | null>(null)
  const [lens, setLens] = useState<WorldLens>('status')
  // Which picture of the world: the 3D map or the 2D office (null until the saved choice is read)
  const [renderer, setRendererState] = useState<Renderer | null>(null)
  useEffect(() => { setRendererState(initialRenderer()) }, [])
  const setRenderer = (r: Renderer) => {
    setRendererState(r)
    try { localStorage.setItem(RENDERER_KEY, r) } catch { /* the choice just is not remembered */ }
  }
  // A team lit up: everyone else dims
  const [teamId, setTeamId] = useState<string | null>(null)
  // How far back the relations lens looks, in hours
  const [spanH, setSpanH] = useState(24)
  const [replay, setReplay] = useState<ReplayState | null>(null)
  const [replayRange, setReplayRange] = useState(6)
  const [replayEvents, setReplayEvents] = useState<WorldEventView[]>([])
  const cursorRef = useRef(0)
  const today = localDate()

  const orgNames = useMemo(() => {
    const newest = new Map<string, { name: string; updatedAt: string }>()
    for (const r of records) {
      const prev = newest.get(r.id)
      if (!prev || r.updatedAt > prev.updatedAt) newest.set(r.id, { name: r.name, updatedAt: r.updatedAt })
    }
    return Object.fromEntries([...newest].map(([id, r]) => [id, r.name]))
  }, [records])

  // Test and probe sessions (org:sandbox) are not part of the world
  const agents = useMemo(() => allAgents.filter(a => !isSandboxAgent(a)), [allAgents])
  const hiddenCount = allAgents.length - agents.length

  const agentById = useMemo(() => new Map(agents.map(a => [a.id, a])), [agents])

  const groups = useMemo(
    () => groupAgents(agents, mode, {
      hosts,
      orgNames,
      presenceOf: a => presenceOf(agentById.get(a.id) ?? a),
    }),
    [agents, mode, hosts, orgNames, agentById, presenceOf],
  )

  const selected = groups.find(g => g.key === selectedKey) || null
  const selectedBuilding = selected?.buildings.find(b => b.key === selectedBuildingKey) || null
  const selectIsland = (key: string | null) => { setSelectedKey(key); setSelectedBuildingKey(null); setSelectedAgentId(null) }
  const selectBuilding = (key: string) => { setSelectedBuildingKey(key); setSelectedAgentId(null) }
  // One step up: a building to its island, an island to the overview
  const goBack = () => { if (selectedBuildingKey) { setSelectedBuildingKey(null); setSelectedAgentId(null) } else selectIsland(null) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target instanceof HTMLInputElement)) return
      if (selectedBuildingKey) { setSelectedBuildingKey(null); setSelectedAgentId(null) } else if (selectedKey) selectIsland(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey, selectedBuildingKey])
  // The open card belongs to the building you are in: leave it (or regroup) and it closes
  const openAgentId = selectedBuilding?.agents.some(a => a.id === selectedAgentId) ? selectedAgentId : null
  const openAgent = openAgentId ? agentById.get(openAgentId) ?? null : null

  const panelAgents = useMemo(() => {
    if (!selectedBuilding) return []
    return selectedBuilding.agents
      .map(a => ({ agent: agentById.get(a.id) ?? a, presence: presenceOf(agentById.get(a.id) ?? a) }))
      .sort((x, y) => PRESENCE_RANK[x.presence] - PRESENCE_RANK[y.presence]
        || agentDisplay(x.agent).localeCompare(agentDisplay(y.agent)))
  }, [selectedBuilding, agentById, presenceOf])

  // Search and status filter: they narrow what the list shows and dim the islands with no match;
  // the counts stay the true ones.
  const q = query.trim().toLowerCase()
  const matches = useMemo(() => {
    const out: Array<{ agent: (typeof agents)[number]; presence: AgentPresence; groupKey: string }> = []
    for (const g of groups) {
      for (const a of g.agents) {
        const agent = agentById.get(a.id) ?? a
        const presence = presenceOf(agent)
        if (filter !== 'all' && presence !== filter) continue
        if (q && !`${agentDisplay(agent)} ${agent.name ?? ''} ${g.label} ${agent.hostName ?? ''}`.toLowerCase().includes(q)) continue
        out.push({ agent: agent as (typeof agents)[number], presence, groupKey: g.key })
      }
    }
    return out
  }, [groups, agentById, presenceOf, filter, q])
  const filtering = filter !== 'all' || q !== ''

  // Teams, and the work on every host
  const allTeams = useWorldTeams(hosts, true)
  // Only teams with at least two agents you can see (a team of hidden test agents is not part of the world), the biggest first
  const teams = useMemo(
    () => allTeams
      .map(t => ({ ...t, agentIds: t.agentIds.filter(id => agentById.has(id)) }))
      .filter(t => t.agentIds.length >= 2)
      // Two teams with the same name and the same people are one (leftovers of a test run are common)
      .filter((t, i, all) => all.findIndex(o => o.name === t.name && [...o.agentIds].sort().join() === [...t.agentIds].sort().join()) === i)
      .sort((a, b) => b.agentIds.length - a.agentIds.length || a.name.localeCompare(b.name)),
    [allTeams, agentById],
  )
  const team = teams.find(t => t.id === teamId) ?? null
  const { cards: openCards } = useOpenTasks(hosts)
  const visibleCards = useMemo(() => openCards.filter(c => agentById.has(c.assigneeAgentId || c.agentId)), [openCards, agentById])
  const work = useMemo(() => workByAgent(visibleCards, today), [visibleCards, today])
  const waiting = useMemo(() => waitingOnYou(visibleCards), [visibleCards])

  // The spotlight: who is lit up. A search or status filter, a team, or both (their overlap); null = everyone.
  // Islands, buildings and people outside it dim, so the part of the world you asked about stands out.
  const spotlight = useMemo(() => {
    let ids: Set<string> | null = filtering ? new Set(matches.map(m => m.agent.id)) : null
    if (team) {
      const members = new Set(team.agentIds)
      ids = ids ? new Set([...ids].filter(id => members.has(id))) : members
    }
    return ids
  }, [filtering, matches, team])
  const spotlightKeys = useMemo(() => {
    if (!spotlight) return null
    const keys = new Set<string>()
    for (const g of groups) if (g.agents.some(a => spotlight.has(a.id))) keys.add(g.key)
    return keys
  }, [spotlight, groups])
  // With an island selected every other island dims, so the one you are looking at stands out;
  // with a spotlight and nothing selected, the islands with nobody in it dim instead.
  const dimmed = useMemo(() => {
    if (selectedKey) return new Set(groups.filter(g => g.key !== selectedKey).map(g => g.key))
    if (spotlightKeys) return new Set(groups.filter(g => !spotlightKeys.has(g.key)).map(g => g.key))
    return undefined
  }, [selectedKey, spotlightKeys, groups])
  const dimmedBuildings = useMemo(() => {
    if (!spotlight || !selected) return undefined
    return new Set(selected.buildings.filter(b => !b.agents.some(a => spotlight.has(a.id))).map(b => b.key))
  }, [spotlight, selected])

  // A crowded room folds its offline agents into a lounge (33 of 54 are away in our biggest one); the toggle,
  // a "Offline" filter, or opening an away agent from the list puts them back
  const [awayOpen, setAwayOpen] = useState(false)
  useEffect(() => { setAwayOpen(false) }, [selectedBuildingKey, mode])
  const allFigures: WorldFigure[] = useMemo(
    () => (selectedBuilding
      ? selectedBuilding.agents.map(a => ({ id: a.id, presence: presenceOf(agentById.get(a.id) ?? a), dim: spotlight ? !spotlight.has(a.id) : false }))
      : []),
    [selectedBuilding, agentById, presenceOf, spotlight],
  )
  const openIsAway = !!selectedAgentId && allFigures.some(f => f.id === selectedAgentId && f.presence === 'offline')
  const split = useMemo(() => splitAway(allFigures, awayOpen || filter === 'offline' || openIsAway), [allFigures, awayOpen, filter, openIsAway])
  const figures = split.shown
  const away: WorldAway | undefined = split.away.length >= 1 && (split.folded || awayOpen)
    ? { count: split.away.length, expanded: !split.folded, onToggle: () => setAwayOpen(o => !o) }
    : undefined

  // Live messages: each delivery plays as a pulse between the two agents' islands, and the last few
  // are listed. Keys come from the agents' own island, so it follows whatever grouping is on.
  const liveEvents = useWorldEvents(true)
  // In a replay the pulses come from the past, played back; otherwise they are live
  const events = replay ? replayEvents : liveEvents
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (events.length === 0) return
    const timer = setInterval(() => setTick(t => t + 1), 400)
    const stop = setTimeout(() => clearInterval(timer), PULSE_MS + 600)
    return () => { clearInterval(timer); clearTimeout(stop) }
  }, [events])
  const groupOfAgent = useMemo(() => {
    const m = new Map<string, string>()
    for (const g of groups) for (const a of g.agents) m.set(a.id, g.key)
    return m
  }, [groups])
  const buildingOfAgent = useMemo(() => {
    const m = new Map<string, string>()
    for (const g of groups) for (const b of g.buildings) for (const a of b.agents) m.set(a.id, b.key)
    return m
  }, [groups])
  const groupOfName = useMemo(() => {
    const m = new Map<string, string>()
    for (const a of agents) {
      const key = groupOfAgent.get(a.id)
      if (!key) continue
      for (const n of [a.name, a.alias]) if (n) m.set(n.toLowerCase(), key)
    }
    return m
  }, [agents, groupOfAgent])
  const pulses: WorldPulse[] = useMemo(() => {
    void tick
    const now = Date.now()
    const out: WorldPulse[] = []
    for (const e of events) {
      if (now - e.seenAt > PULSE_MS) continue
      const from = groupOfName.get(e.from.toLowerCase())
      const to = groupOfAgent.get(e.toAgentId)
      if (from && to) out.push({ id: e.id, from, to, t0: e.seenAt })
    }
    // A fast replay can deliver hundreds at once: the latest few are enough to read
    return out.slice(-14)
  }, [events, groupOfName, groupOfAgent, tick])
  const nameOfAgent = useMemo(() => new Map(agents.map(a => [a.id, agentDisplay(a)])), [agents])
  // What floats over a selected agent (in a headset there is no side panel to read)
  const labelOfAgent = useMemo(
    () => new Map(agents.map(a => [a.id, `${agentDisplay(a)} · ${t(PRESENCE_STYLE[presenceOf(a)].label)}`])),
    [agents, presenceOf, t],
  )
  const recent = useMemo(() => [...events].reverse().slice(0, 6), [events])

  // ---- Relations: who messages whom (the last day of deliveries) and who shares cards ----
  const history = useWorldHistory(true)
  const byName = useMemo(() => idByName(agents), [agents])

  // Rooms inside a crowded room: by manager, who works together, role or team. Until a choice is made, a room of
  // 24 or more people takes the first of those that puts most of them in a named room (none if none does); a
  // choice is remembered in this browser.
  const [zoneChoice, setZoneChoice] = useState<ZoneMode | 'auto'>('auto')
  useEffect(() => {
    try {
      const v = localStorage.getItem('aim-world-zones')
      if (v === 'none' || v === 'manager' || v === 'together' || v === 'role' || v === 'team') setZoneChoice(v)
    } catch { /* storage blocked: stay on auto */ }
  }, [])
  const pickZones = (m: ZoneMode | 'auto') => {
    setZoneChoice(m)
    try { if (m === 'auto') localStorage.removeItem('aim-world-zones'); else localStorage.setItem('aim-world-zones', m) } catch { /* the choice is just not remembered */ }
  }
  // Messages between agents in the last day, for "together" (the history the relations lens reads)
  const talk24 = useMemo(
    () => talkTies(eventsWithin(history.events, Date.now(), 24 * 3_600_000), byName),
    [history.events, byName],
  )
  const zoneAgentsIn = useMemo(
    () => figures.map(f => { const a = agentById.get(f.id); return { id: f.id, tags: a?.tags, humanManager: a?.humanManager, managerAgentId: a?.managerAgentId } }),
    [figures, agentById],
  )
  const zoneCtx = useMemo(() => ({ teams, talk: talk24, nameOf: (id: string) => nameOfAgent.get(id) ?? id.slice(0, 8) }), [teams, talk24, nameOfAgent])
  const zoneMode: ZoneMode = zoneChoice !== 'auto'
    ? zoneChoice
    : (selectedBuilding && figures.length >= 24 ? bestZoneMode(zoneAgentsIn, zoneCtx) : 'none')
  const zones = useMemo(
    () => (!selectedBuilding || zoneMode === 'none' ? [] : zoneAgents(zoneAgentsIn, zoneMode, zoneCtx)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t: the rooms' names are in the language shown
    [selectedBuilding, zoneMode, zoneAgentsIn, zoneCtx, t],
  )
  // Minute resolution: during a replay the clock moves every tick, the ties only need to follow it by the minute
  const untilMinute = replay ? Math.floor(replay.cursor / 60_000) : null
  const allTies: AgentTie[] = useMemo(() => {
    const until = untilMinute !== null ? (untilMinute + 1) * 60_000 : Date.now()
    const talk = talkTies(eventsWithin(history.events, until, spanH * 3_600_000), byName)
    const resolve = (ref: string) => (agentById.has(ref) ? ref : byName.get(ref.toLowerCase()))
    const all = lens === 'reports' ? reportTies(agents, id => agentById.has(id)) : [...talk, ...taskTies(visibleCards, resolve)]
    // With a team (or a search) lit up, the relations are the ones that touch it
    return spotlight ? all.filter(t => spotlight.has(t.a) || spotlight.has(t.b)) : all
  }, [history.events, spanH, untilMinute, byName, visibleCards, agentById, spotlight, lens, agents])
  const islandLift = useMemo(() => liftTies(allTies, groupOfAgent), [allTies, groupOfAgent])
  const buildingLift = useMemo(() => {
    if (!selected) return { arcs: [], within: new Map<string, number>() }
    const here = new Map<string, string>()
    for (const [id, building] of buildingOfAgent) if (groupOfAgent.get(id) === selected.key) here.set(id, building)
    return liftTies(allTies, here)
  }, [allTies, selected, buildingOfAgent, groupOfAgent])
  const agentTies = useMemo(
    () => (selectedBuilding ? tiesAmong(allTies, new Set(selectedBuilding.agents.map(a => a.id))) : []),
    [allTies, selectedBuilding],
  )
  const sceneTies = useMemo(
    () => ({ islandArcs: islandLift.arcs, buildingArcs: buildingLift.arcs, agentTies }),
    [islandLift, buildingLift, agentTies],
  )
  const placeOfAgent = useCallback((id: string) => {
    const g = groups.find(x => x.key === groupOfAgent.get(id))
    const b = g?.buildings.find(x => x.key === buildingOfAgent.get(id))
    return g ? `${g.label}${b ? ` › ${b.label}` : ''}` : ''
  }, [groups, groupOfAgent, buildingOfAgent])
  const pairRows: PairRow[] = useMemo(() => {
    const m = new Map<string, PairRow>()
    for (const t of allTies) {
      const key = `${t.a}|${t.b}`
      const row = m.get(key) || { key, a: t.a, b: t.b, aName: nameOfAgent.get(t.a) ?? t.a.slice(0, 8), bName: nameOfAgent.get(t.b) ?? t.b.slice(0, 8), aPlace: placeOfAgent(t.a), bPlace: placeOfAgent(t.b), talk: 0, task: 0 }
      if (t.kind === 'talk') row.talk += t.weight
      else row.task += t.weight
      m.set(key, row)
    }
    return [...m.values()].sort((x, y) => (y.talk + y.task) - (x.talk + x.task)).slice(0, 8)
  }, [allTies, nameOfAgent, placeOfAgent])
  // ---- Managers: who each agent reports to (a person, an agent, or both) ----
  const managerOf = useCallback((id: string) => agentById.get(id)?.managerAgentId?.toLowerCase(), [agentById])
  const manages = useMemo(() => {
    const m = new Map<string, number>()
    for (const a of agents) {
      const mid = a.managerAgentId?.toLowerCase()
      if (mid && agentById.has(mid)) m.set(mid, (m.get(mid) || 0) + 1)
    }
    return m
  }, [agents, agentById])
  const noManagerAgents = useMemo(() => agents.filter(a => !a.humanManager && !a.managerAgentId), [agents])
  const suggestionOf = useCallback((a: (typeof agents)[number]) => suggestManager(a, agents, people), [agents, people])
  const suggestionLabel = useCallback((a: (typeof agents)[number]) => {
    const sg = suggestionOf(a)
    if (!sg) return null
    return sg.managerAgentId ? t('{name} (agent)', { name: nameOfAgent.get(sg.managerAgentId) ?? t('an agent') }) : t('{name} (person)', { name: managerName(sg.humanManager, people) })
  }, [suggestionOf, nameOfAgent, people, t])
  const agentManagerRows: ManagerRow[] = useMemo(
    () => [...manages].map(([id, count]) => ({ key: id, id, label: nameOfAgent.get(id) ?? id.slice(0, 8), count })).sort((a, b) => b.count - a.count),
    [manages, nameOfAgent],
  )
  const humanManagerRows: ManagerRow[] = useMemo(() => {
    const m = new Map<string, number>()
    for (const a of agents) if (a.humanManager) m.set(a.humanManager, (m.get(a.humanManager) || 0) + 1)
    return [...m].map(([value, count]) => ({ key: value, label: managerName(value, people) ?? value, count })).sort((a, b) => b.count - a.count)
  }, [agents, people])
  const noManagerRows: NoManagerRow[] = useMemo(
    () => noManagerAgents.map(a => ({ id: a.id, name: nameOfAgent.get(a.id) ?? a.id.slice(0, 8), place: placeOfAgent(a.id), suggestion: suggestionLabel(a) })),
    [noManagerAgents, nameOfAgent, placeOfAgent, suggestionLabel],
  )
  // Saving goes to the agent's own host (it may not be this one); the agent list refreshes after
  const saveManager = async (agentId: string, patch: { humanManager?: string | null; managerAgentId?: string | null }): Promise<string | null> => {
    const a = agentById.get(agentId)
    if (!a) return t('That agent is not in the list any more')
    if (patch.managerAgentId && wouldLoop(agentId, patch.managerAgentId.toLowerCase(), managerOf)) return t('That would make a loop of managers')
    try {
      const res = await fetch(`${getAgentBaseUrl(a)}/api/agents/${agentId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        return data?.error || t('Could not save ({status})', { status: res.status })
      }
      await refreshAgents()
      return null
    } catch {
      return t("Could not reach that agent's host")
    }
  }
  const [applying, setApplying] = useState(false)
  const [applyNote, setApplyNote] = useState<string | null>(null)
  const applyAllSuggestions = async () => {
    setApplying(true)
    let ok = 0, failed = 0
    for (const a of noManagerAgents) {
      const sg = suggestionOf(a)
      if (!sg) continue
      const err = await saveManager(a.id, { ...(sg.humanManager ? { humanManager: sg.humanManager } : {}), ...(sg.managerAgentId ? { managerAgentId: sg.managerAgentId } : {}) })
      if (err) failed++
      else ok++
    }
    setApplying(false)
    setApplyNote(failed ? t('{ok} set, {failed} could not be saved.', { ok, failed }) : t('{ok} set.', { ok }))
  }

  const groupLabel = useMemo(() => new Map(groups.map(g => [g.key, g.label])), [groups])
  const arcRows = useMemo(
    () => islandLift.arcs.slice(0, 5).map(a => ({ key: `${a.from}|${a.to}`, label: `${groupLabel.get(a.from) ?? a.from} ↔ ${groupLabel.get(a.to) ?? a.to}`, weight: a.weight })),
    [islandLift, groupLabel],
  )
  const partnersOf = (id: string): Partner[] => {
    const m = new Map<string, Partner>()
    for (const t of allTies) {
      if (t.a !== id && t.b !== id) continue
      const other = t.a === id ? t.b : t.a
      const row = m.get(other) || { id: other, name: nameOfAgent.get(other) ?? other.slice(0, 8), talk: 0, task: 0 }
      if (t.kind === 'talk') row.talk += t.weight
      else row.task += t.weight
      m.set(other, row)
    }
    return [...m.values()].sort((x, y) => (y.talk + y.task) - (x.talk + x.task))
  }
  const outside = useMemo(
    () => outsideTies(allTies, new Set(selectedBuilding?.agents.map(a => a.id) ?? [])),
    [allTies, selectedBuilding],
  )

  // Fly to an agent from anywhere: its island, its building, its card
  const goToAgent = (id: string) => {
    const gk = groupOfAgent.get(id)
    if (!gk) return
    setSelectedKey(gk)
    setSelectedBuildingKey(buildingOfAgent.get(id) ?? null)
    setSelectedAgentId(id)
  }

  // ---- Replay: the last hours of messages played back as pulses ----
  const startReplay = (hours = replayRange, speed = replay?.speed ?? 360) => {
    const start = Date.now() - hours * 3_600_000
    cursorRef.current = start
    setReplayEvents([])
    setReplay({ playing: true, cursor: start, start, speed })
  }
  useEffect(() => {
    if (!replay?.playing) return
    let last = Date.now()
    const speed = replay.speed
    const timer = setInterval(() => {
      const now = Date.now()
      const from = cursorRef.current
      const to = Math.min(now, from + (now - last) * speed)
      last = now
      cursorRef.current = to
      const fresh = eventsBetween(history.events, from, to)
      if (fresh.length) setReplayEvents(prev => [...prev, ...fresh.map(e => ({ ...e, seenAt: now }))].slice(-30))
      setReplay(r => (r ? { ...r, cursor: to, playing: to < now } : r))
    }, 200)
    return () => clearInterval(timer)
  }, [replay?.playing, replay?.speed, history.events])
  const replayCount = useMemo(
    () => (replay ? history.events.filter(e => e.ts >= replay.start).length : 0),
    [history.events, replay],
  )

  const needsYouKeys = useMemo(() => groups.filter(g => g.counts.needsYou > 0).map(g => g.key), [groups])
  const jumpToNeedsYou = () => {
    if (needsYouKeys.length === 0) return
    const i = selectedKey ? needsYouKeys.indexOf(selectedKey) : -1
    selectIsland(needsYouKeys[(i + 1) % needsYouKeys.length])
  }

  const countsText = (c: { working: number; ready: number; offline: number }) => [t('{n} working', { n: c.working }), t.n(c.ready, '{n} ready', '{n} ready'), t.n(c.offline, '{n} offline', '{n} offline')]
  const openCardsText = (n: number) => t.n(n, '{n} open cards', '{n} open cards')
  // The mode in a sentence ("4 rooms by team")
  const zoneWord = (m: ZoneMode) => ({ none: '', manager: t('manager||rooms by'), together: t('together||rooms by'), role: t('role||rooms by'), team: t('team||rooms by') })[m]

  const offlineHosts = hosts.filter(h => h.enabled === false)

  return (
    <div className="flex h-screen flex-col bg-gray-950 text-gray-100">
      <header className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-800 px-4 py-2.5">
        <Link href="/" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-800 hover:text-gray-200" aria-label={t('Back to the dashboard')}>
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <Globe className="h-4 w-4 text-teal-400" />
        <h1 className="text-sm font-medium">{t('World')}</h1>
        <span className="hidden text-xs text-gray-500 sm:inline">{t('hosts and orgs as islands, agents as figures')}</span>
        <div className="flex-1" />
        <span className="hidden whitespace-nowrap text-xs text-gray-400 sm:inline">{[t.n(agents.length, '{n} agents', '{n} agents'), t.n(groups.length, '{n} islands', '{n} islands'), ...(hiddenCount > 0 ? [t.n(hiddenCount, '{n} test hidden', '{n} test hidden')] : [])].join(' · ')}</span>
        {needsYouKeys.length > 0 && (
          <button onClick={jumpToNeedsYou} className="flex items-center gap-1 rounded-full bg-orange-500/15 px-2.5 py-1 text-xs text-orange-400 hover:bg-orange-500/25" title={t('Fly to the next island with an agent waiting for you')}>
            {t.n(groups.reduce((n, g) => n + g.counts.needsYou, 0), '{n} need you', '{n} need you')}{' '}<ChevronRight className="h-3 w-3" />
          </button>
        )}
        <div className="flex gap-1" role="group" aria-label={t('How the world is drawn')}>
          {([['3d', t('3D map'), Box, t('Fly around the fleet in 3D (needs WebGL; VR in a headset)')], ['2d', t('2D office'), LayoutGrid, t('A simple animated floor plan: light, works everywhere, including a phone')]] as const).map(([id, label, Icon, title]) => (
            <button
              key={id}
              onClick={() => setRenderer(id)}
              title={title}
              aria-pressed={renderer === id}
              className={`flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs ${renderer === id ? 'bg-violet-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
            >
              <Icon className="h-3 w-3" />{label}
            </button>
          ))}
        </div>
        <div className="flex gap-1" role="group" aria-label={t('What the world shows')}>
          {LENSES.map(l => (
            <button
              key={l.id}
              onClick={() => setLens(l.id)}
              title={t(l.title)}
              aria-pressed={lens === l.id}
              className={`flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs ${lens === l.id ? 'bg-sky-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
            >
              <l.icon className="h-3 w-3" />{t(l.label)}
            </button>
          ))}
        </div>
        <button
          onClick={() => (replay ? setReplay(null) : startReplay())}
          title={t('Play the last hours of messages back as pulses')}
          aria-pressed={!!replay}
          className={`flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs ${replay ? 'bg-amber-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
        >
          <History className="h-3 w-3" />{t('Replay')}
        </button>
        <div className="flex gap-1" role="group" aria-label={t('Group islands by')}>
          {MODES.map(m => (
            <button
              key={m.id}
              onClick={() => { setMode(m.id); selectIsland(null) }}
              title={t(m.title)}
              className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs ${mode === m.id ? 'bg-teal-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
            >
              {t(m.label)}
            </button>
          ))}
        </div>
        <button onClick={refreshAgents} className="rounded-lg p-2 text-gray-400 transition-colors hover:bg-gray-800 hover:text-white" title={t('Refresh agents')}>
          <RefreshCw className="h-4 w-4" />
        </button>
      </header>

      {offlineHosts.length > 0 && (
        <div className="border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
          {t('Offline: {hosts} — their islands are dark.', { hosts: offlineHosts.map(h => h.name || h.id).join(', ') })}
        </div>
      )}

      {loading && agents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-teal-500" />
        </div>
      ) : error && agents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="text-center">
            <AlertCircle className="mx-auto mb-4 h-12 w-12 text-red-500" />
            <p className="mb-4 text-gray-400">{serverText(error.message)}</p>
            <button onClick={refreshAgents} className="rounded-lg bg-teal-600 px-4 py-2 text-white transition-colors hover:bg-teal-700">{t('Try Again')}</button>
          </div>
        </div>
      ) : agents.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-gray-500">
          {t('No agents yet. Start an agent from the dashboard and its island appears here.')}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="relative min-h-[320px] flex-1" data-pulses={pulses.length}>
            {renderer === null ? (
              <div className="flex h-full items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-teal-500" /></div>
            ) : renderer === '2d' ? (
              <OfficeView groups={groups} selectedKey={selectedKey} selectedBuildingKey={selectedBuilding?.key ?? null} onSelect={selectIsland} onSelectBuilding={selectBuilding} figures={figures} dimmed={dimmed} dimmedBuildings={dimmedBuildings} pulses={pulses}
                lens={lens} work={work} ties={sceneTies} away={away} manages={manages} zones={zones}
                selectedAgentId={openAgentId} onSelectAgent={setSelectedAgentId} names={labelOfAgent}
                onBack={goBack} />
            ) : (
              <>
              <WorldScene groups={groups} selectedKey={selectedKey} selectedBuildingKey={selectedBuilding?.key ?? null} onSelect={selectIsland} onSelectBuilding={selectBuilding} figures={figures} dimmed={dimmed} dimmedBuildings={dimmedBuildings} pulses={pulses}
                lens={lens} work={work} ties={sceneTies} away={away} manages={manages} zones={zones}
                selectedAgentId={openAgentId} onSelectAgent={setSelectedAgentId} names={labelOfAgent}
                onBack={goBack} />
              <Minimap groups={groups} selectedKey={selectedKey} onSelect={selectIsland} />
              </>
            )}
            {replay && (
              <ReplayBar
                replay={replay}
                rangeH={replayRange}
                count={replayCount}
                loaded={history.loaded}
                onRange={h => { setReplayRange(h); startReplay(h) }}
                onToggle={() => {
                  if (replay.playing) setReplay({ ...replay, playing: false })
                  else if (replay.cursor >= Date.now() - 1500) startReplay()
                  else setReplay({ ...replay, playing: true })
                }}
                onSeek={t => { cursorRef.current = t; setReplayEvents([]); setReplay({ ...replay, cursor: t }) }}
                onSpeed={speed => setReplay({ ...replay, speed })}
                onClose={() => setReplay(null)}
              />
            )}
          </div>

          <aside className="w-full flex-shrink-0 overflow-y-auto border-t border-gray-800 lg:w-96 lg:border-l lg:border-t-0">
            <div className="space-y-2 border-b border-gray-800 px-4 py-3">
              <label className="relative block">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-500" />
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={t('Search an agent, org or host')}
                  aria-label={t('Search agents')}
                  className="w-full rounded-lg border border-gray-800 bg-gray-900 py-1.5 pl-8 pr-3 text-sm text-gray-100 placeholder-gray-600 focus:border-teal-600 focus:outline-none"
                />
              </label>
              <div className="flex flex-wrap gap-1" role="group" aria-label={t('Filter by status')}>
                {FILTERS.map(f => (
                  <button
                    key={f.id}
                    onClick={() => setFilter(f.id)}
                    className={`rounded-full px-2.5 py-0.5 text-xs ${filter === f.id ? 'bg-teal-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
                  >
                    {t(f.label)}
                  </button>
                ))}
              </div>
            </div>
            {team && (
              <div className="flex items-center gap-2 border-b border-gray-800 bg-teal-900/20 px-4 py-2 text-xs text-teal-200">
                <span className="min-w-0 flex-1 truncate">{rich(t.n(team.agentIds.length, 'Team {team} lit up · {n} agents', 'Team {team} lit up · {n} agents'), { team: <strong>{team.name}</strong> })}</span>
                <a href={`${team.hostBase}/team-meeting?meeting=new&team=${encodeURIComponent(team.id)}`} target="_blank" rel="noopener noreferrer"
                  className="rounded bg-teal-600 px-2 py-0.5 text-white hover:bg-teal-700">{t('Meet')}</a>
                <button onClick={() => setTeamId(null)} className="rounded px-1.5 py-0.5 text-gray-400 hover:bg-gray-800">{t('Clear')}</button>
              </div>
            )}
            {filtering && !selected ? (
              <ul className="divide-y divide-gray-800/60">
                {matches.length === 0 && <li className="px-4 py-6 text-center text-sm text-gray-500">{t('No agent matches.')}</li>}
                {matches.slice(0, 200).map(({ agent, presence, groupKey }) => (
                  <li key={agent.id}>
                    <button onClick={() => { setSelectedKey(groupKey); setSelectedBuildingKey(buildingOfAgent.get(agent.id) ?? null); setSelectedAgentId(agent.id) }} className="flex w-full items-center gap-2.5 px-4 py-2 text-left hover:bg-gray-900">
                      <span className={`h-2.5 w-2.5 flex-shrink-0 rounded-full ${PRESENCE_STYLE[presence].dot}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-gray-100">{agentDisplay(agent)}</span>
                        <span className="block truncate text-xs text-gray-500">{groups.find(g => g.key === groupKey)?.label} · {agent.hostName || agent.hostId}</span>
                      </span>
                      <span className={`text-xs ${PRESENCE_STYLE[presence].text}`}>{t(PRESENCE_STYLE[presence].label)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : !selected ? (
              <>
              <WaitingList cards={waiting} nameOf={id => nameOfAgent.get(id) ?? id.slice(0, 8)} placeOf={placeOfAgent} today={today} onGo={goToAgent} limit={lens === 'work' ? undefined : 4} />
              {lens === 'reports' && (
                <ManagersPanel agentManagers={agentManagerRows} humanManagers={humanManagerRows} noManager={noManagerRows} total={agents.length}
                  onGo={goToAgent} onApplyAll={applyAllSuggestions} applying={applying} note={applyNote} />
              )}
              {lens === 'relations' && (
                <>
                  <TeamsList teams={teams} activeId={teamId} onPick={setTeamId} />
                  <TiesList pairs={pairRows} arcs={arcRows} spanH={spanH} onSpan={setSpanH} onGo={goToAgent} />
                </>
              )}
              {recent.length > 0 && (
                <div className="border-b border-gray-800 px-4 py-2.5">
                  <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">{replay ? t('Replay') : t('Live messages')}</p>
                  <ul className="space-y-0.5">
                    {recent.map(e => (
                      <li key={e.id} className="truncate text-xs text-gray-400">
                        <span className="text-amber-400">●</span> {e.from} → {nameOfAgent.get(e.toAgentId) ?? e.toAgentId.slice(0, 8)}
                        <span className="text-gray-600"> · {replay ? new Date(e.ts).toLocaleTimeString(t.locale(), { hour: '2-digit', minute: '2-digit' }) : t('{n}s ago', { n: Math.max(0, Math.round((Date.now() - e.ts) / 1000)) })}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <ul className="divide-y divide-gray-800/60">
                {groups.map(g => (
                  <li key={g.key}>
                    <button onClick={() => selectIsland(g.key)} className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-gray-900">
                      <span className={`h-2.5 w-2.5 flex-shrink-0 rounded-full ${g.offline ? 'bg-gray-600' : g.counts.needsYou > 0 ? 'bg-orange-500' : 'bg-teal-500'}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-gray-100">{g.label}</span>
                        <span className="block text-xs text-gray-500">
                          {[...countsText(g.counts), ...(lens === 'work' ? [openCardsText(g.agents.reduce((n, a) => n + (work.get(a.id)?.open ?? 0), 0))] : []), ...(g.offline ? [t('host offline')] : g.offlineHostIds.length > 0 ? [t.n(g.offlineHostIds.length, '{n} host offline', '{n} hosts offline')] : [])].join(' · ')}
                        </span>
                      </span>
                      {g.counts.needsYou > 0 && (
                        <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-xs text-orange-400">{t.n(g.counts.needsYou, '{n} needs you', '{n} need you')}</span>
                      )}
                      <span className="text-xs text-gray-500">{g.counts.total}</span>
                    </button>
                  </li>
                ))}
              </ul>
              </>
            ) : !selectedBuilding ? (
              <div>
                <div className="flex items-center gap-2 border-b border-gray-800 px-4 py-3">
                  <button onClick={goBack} className="rounded-lg p-1 text-gray-400 hover:bg-gray-800 hover:text-gray-200" aria-label={t('Back to all islands')}>
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-medium">{selected.label}</h2>
                    <p className="text-xs text-gray-500">
                      {[t.n(selected.buildings.length, '{n} building', '{n} buildings'), t.n(selected.counts.total, '{n} agents', '{n} agents'), t('{n} working', { n: selected.counts.working }), t.n(selected.counts.needsYou, '{n} needs you', '{n} needs you'), ...(selected.offline ? [t('host offline')] : [])].join(' · ')}
                    </p>
                  </div>
                </div>
                <p className="px-4 pt-3 text-xs text-gray-500">
                  {selected.mode === 'org' ? t('One building per host this organization runs on. Click a building to go inside.') : t('One building per organization running on this host. Click a building to go inside.')}
                </p>
                <ul className="divide-y divide-gray-800/60">
                  {selected.buildings.map(b => (
                    <li key={b.key}>
                      <button onClick={() => selectBuilding(b.key)} className="flex w-full items-center gap-2 px-4 py-2.5 text-left hover:bg-gray-900">
                        <span className={`h-2.5 w-2.5 flex-shrink-0 rounded-full ${b.offline ? 'bg-gray-600' : b.counts.needsYou > 0 ? 'bg-orange-500' : 'bg-teal-500'}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-gray-100">{b.label}</span>
                          <span className="block text-xs text-gray-500">
                            {[...countsText(b.counts), ...(b.offline ? [t('host offline')] : [])].join(' · ')}
                          </span>
                        </span>
                        {b.counts.needsYou > 0 && (
                          <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-xs text-orange-400">{t.n(b.counts.needsYou, '{n} needs you', '{n} need you')}</span>
                        )}
                        <span className="text-xs text-gray-500">{b.counts.total}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2 border-b border-gray-800 px-4 py-3">
                  <button onClick={goBack} className="rounded-lg p-1 text-gray-400 hover:bg-gray-800 hover:text-gray-200" aria-label={t('Back to the island')}>
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <div className="min-w-0">
                    <p className="truncate text-[11px] text-gray-500">{selected.label} ›</p>
                    <h2 className="truncate text-sm font-medium">{selectedBuilding.label}</h2>
                    <p className="text-xs text-gray-500">
                      {[t.n(selectedBuilding.counts.total, '{n} agents', '{n} agents'), t('{n} working', { n: selectedBuilding.counts.working }), t.n(selectedBuilding.counts.needsYou, '{n} needs you', '{n} needs you'), t.n(selectedBuilding.counts.ready, '{n} ready', '{n} ready'), t.n(selectedBuilding.counts.offline, '{n} offline', '{n} offline'), ...(selectedBuilding.offline ? [t('host offline')] : [])].join(' · ')}
                    </p>
                  </div>
                </div>
                {selectedBuilding.agents.length >= 8 && (
                  <div className="flex flex-wrap items-center gap-1 border-b border-gray-800 px-4 py-2" role="group" aria-label={t('Rooms inside this building')}>
                    <span className="mr-1 text-[11px] uppercase tracking-wide text-gray-500">{t('Rooms by')}</span>
                    <button onClick={() => pickZones('auto')} title={t('Pick the grouping that fits this building best')} aria-pressed={zoneChoice === 'auto'}
                      className={`rounded-full px-2.5 py-0.5 text-xs ${zoneChoice === 'auto' ? 'bg-teal-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>{t('Auto')}</button>
                    {ZONE_MODES.map(m => (
                      <button key={m.id} onClick={() => pickZones(m.id)} title={t(m.title)} aria-pressed={zoneChoice === m.id}
                        className={`rounded-full px-2.5 py-0.5 text-xs ${zoneChoice === m.id ? 'bg-teal-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>{t(m.label)}</button>
                    ))}
                    <span className="ml-1 text-[11px] text-gray-600">
                      {zones.length > 0 ? zoneChoice === 'auto' ? t('{n} rooms by {mode}', { n: zones.length, mode: zoneWord(zoneMode) }) : t('{n} rooms', { n: zones.length }) : zoneChoice === 'auto' ? (figures.length >= 24 ? t('nothing splits it yet') : '') : zoneMode === 'none' ? '' : t('nothing to split by')}
                    </span>
                  </div>
                )}
                {openAgent && (
                  <AgentPanel
                    agent={openAgent}
                    name={agentDisplay(openAgent)}
                    presence={presenceOf(openAgent)}
                    place={`${selected?.label} › ${selectedBuilding?.label}`}
                    work={work.get(openAgent.id)}
                    cards={visibleCards.filter(c => (c.assigneeAgentId || c.agentId) === openAgent.id)}
                    partners={partnersOf(openAgent.id)}
                    teams={teams.filter(t => t.agentIds.includes(openAgent.id))}
                    today={today}
                    onClose={() => setSelectedAgentId(null)}
                    onGo={goToAgent}
                    onSpotlightTeam={setTeamId}
                    manager={{
                      view: {
                        humanManager: openAgent.humanManager,
                        humanManagerName: managerName(openAgent.humanManager, people),
                        people: people.map(p => ({ id: p.id, name: p.email ? `${p.displayName} · ${p.email}` : p.displayName })).sort((x, y) => x.name.localeCompare(y.name)),
                        manager: openAgent.managerAgentId ? { id: openAgent.managerAgentId, name: nameOfAgent.get(openAgent.managerAgentId.toLowerCase()) ?? t('an agent on another host') } : null,
                        reports: agents.filter(a => a.managerAgentId?.toLowerCase() === openAgent.id.toLowerCase()).map(a => ({ id: a.id, name: nameOfAgent.get(a.id) ?? a.id.slice(0, 8) })),
                        suggestion: (() => { const sg = suggestionOf(openAgent); return sg ? { ...sg, label: suggestionLabel(openAgent) ?? t('the suggestion') } : null })(),
                        choices: agents.filter(a => a.id !== openAgent.id).map(a => ({ id: a.id, name: `${nameOfAgent.get(a.id) ?? a.id.slice(0, 8)} · ${a.hostName || a.hostId}` })).sort((x, y) => x.name.localeCompare(y.name)),
                      },
                      onSave: patch => saveManager(openAgent.id, patch),
                    }}
                  />
                )}
                <ul className="divide-y divide-gray-800/60">
                  {panelAgents.map(({ agent, presence }) => (
                    <li key={agent.id}>
                      <button
                        onClick={() => setSelectedAgentId(agent.id)}
                        className={`flex w-full items-center gap-2.5 px-4 py-2 text-left hover:bg-gray-900 ${agent.id === openAgentId ? 'bg-gray-900' : ''}`}
                      >
                        <span className={`h-2.5 w-2.5 flex-shrink-0 rounded-full ${PRESENCE_STYLE[presence].dot}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-gray-100">{agentDisplay(agent)}</span>
                          <span className="block truncate text-xs text-gray-500">
                            {agent.hostName || agent.hostId}
                            {lens === 'work' && (work.get(agent.id)?.open ?? 0) > 0 ? t(' · {open} open', { open: work.get(agent.id)!.open }) + (work.get(agent.id)!.waitingOnYou ? t(' · {n} for you', { n: work.get(agent.id)!.waitingOnYou }) : '') : ''}
                            {lens === 'relations' && (outside.get(agent.id) ?? 0) > 0 ? t.n(outside.get(agent.id)!, ' · {n} link outside', ' · {n} links outside') : ''}
                          </span>
                        </span>
                        <span className={`text-xs ${PRESENCE_STYLE[presence].text}`}>{t(PRESENCE_STYLE[presence].label)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      )}
      <VersionChecker />
    </div>
  )
}

/**
 * World is a beta: the page opens only where Settings → Experiments turned it on.
 * The gate sits above WorldContent so a browser without the flag fetches nothing.
 */
export default function WorldPage() {
  const t = useT()
  const { enabled, ready } = useExperiment('world-view')

  if (!ready) {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-950">
        <Loader2 className="h-8 w-8 animate-spin text-teal-500" />
      </div>
    )
  }
  if (!enabled) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-gray-950 px-6 text-center text-gray-300">
        <FlaskConical className="h-10 w-10 text-purple-400" />
        <h1 className="text-lg font-medium text-gray-100">{t('World view is a beta')}</h1>
        <p className="max-w-md text-sm text-gray-400">
          {t('Turn it on in Settings → Experiments to see your hosts and organizations as islands, with their agents on them.')}
        </p>
        <div className="flex gap-2">
          <Link href="/settings" className="rounded-lg bg-purple-600 px-4 py-2 text-sm text-white transition-colors hover:bg-purple-700">{t('Open Settings')}</Link>
          <Link href="/" className="rounded-lg bg-gray-800 px-4 py-2 text-sm text-gray-200 transition-colors hover:bg-gray-700">{t('Back to the dashboard')}</Link>
        </div>
      </div>
    )
  }
  return <WorldContent />
}
