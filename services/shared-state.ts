/**
 * Shared State Module (TypeScript)
 *
 * Replaces the 5 global.* bridges between server.mjs and API routes.
 *
 * Uses globalThis._sharedState so the same Maps/Sets are shared between:
 *   - server.mjs (imports shared-state-bridge.mjs)
 *   - API routes  (import this file via @/services/shared-state)
 *
 * Both sides reference the same globalThis objects.
 */

import type WebSocket from 'ws'
import { HEARTBEAT_LIVE_MS, liveRuntime } from '@/lib/agent-runtime-kind.mjs'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PTYSessionState {
  clients: Set<WebSocket>
  ptyProcess: any  // node-pty IPty
  logStream?: any
  lastActivity?: number
  cleanupTimer?: ReturnType<typeof setTimeout>
}

export interface StatusUpdate {
  type: 'status_update'
  sessionName: string
  agentId?: string
  status: string
  hookStatus?: string
  notificationType?: string
  timestamp: string
}

/**
 * Agent state as reported by the Claude Code hook.
 *
 * The hook fires on Stop / SessionStart / Notification and knows the agent's
 * real state, which nothing else on the server does: PTY activity only exists
 * while someone has the terminal open, and tmux's own activity timestamps were
 * measured stale by 25 minutes on a visibly working agent.
 *
 *   idle              — Stop fired and did not block: turn over, safe to inject
 *   active            — SessionStart, or a Stop that blocked to force an AMP read
 *   waiting_for_input — a Notification; check notificationType before injecting
 *   permission_request— a modal is up; typing would ANSWER IT. Never inject.
 */
export interface HookStatusState {
  status: string
  notificationType?: string
  /** 'active' only because background work runs; the turn is over (B056) */
  background?: number
  /** Why the last turn of a remote agent failed; an agent on this host has it in its state file */
  stopFailure?: string
  at: number
}

/** One feed of one peer host, as that host published it over /mesh (lib/mesh-sync.mjs) */
export interface PeerCopy<T = any> {
  items: Record<string, T>
  seq: number
  okAt: number
  connected: boolean
  version?: string
  /** Set while that peer speaks another mesh protocol: its version */
  oldVersion?: string
}
export interface PartStatus { status: 'active' | 'idle' | 'waiting'; at: number }
/** What a remote agent does, by its own machine (F151). idleSince only when idle; both times are this host's clock. */
export interface RemoteState { state: 'working' | 'waiting' | 'idle' | 'signed_out' | 'unknown'; idleSince: string | null; reportedAt: string }
export type PeerActivityCopy = PeerCopy<{ status: string; hookStatus?: string; notificationType?: string; lastActivity?: string }>

// ---------------------------------------------------------------------------
// Shared globalThis initialization
// ---------------------------------------------------------------------------

declare global {
  // eslint-disable-next-line no-var
  var _sharedState: {
    sessionActivity: Map<string, number>
    agentActivity: Map<string, number>
    terminalSessions: Map<string, PTYSessionState>
    statusSubscribers: Set<WebSocket>
    hookStatus: Map<string, HookStatusState>
    observedExpired: Map<string, { at: number; status: 'active' | 'idle' }>
    partStatus: Map<string, Map<string, PartStatus>>
    remoteStates: Map<string, RemoteState>
    peerActivity: Map<string, PeerActivityCopy>
    peerAgents: Map<string, PeerCopy>
    peerSessions: Map<string, PeerCopy>
    peerSnapshots: Map<string, PeerCopy>
    peerPeople: Map<string, PeerCopy>
    peerWorldEvents: Map<string, PeerCopy>
    peerFeeds: Map<string, Map<string, PeerCopy>>
  } | undefined
  // eslint-disable-next-line no-var
  var _meshNotify: (() => void) | undefined
  var _statusChanged: (() => void) | undefined
}

if (!globalThis._sharedState) {
  globalThis._sharedState = {
    sessionActivity: new Map<string, number>(),
    agentActivity: new Map<string, number>(),
    terminalSessions: new Map<string, PTYSessionState>(),
    statusSubscribers: new Set<WebSocket>(),
    hookStatus: new Map<string, HookStatusState>(),
    observedExpired: new Map<string, { at: number; status: 'active' | 'idle' }>(),
    partStatus: new Map<string, Map<string, PartStatus>>(),
    remoteStates: new Map<string, RemoteState>(),
    peerActivity: new Map<string, PeerActivityCopy>(),
    peerAgents: new Map<string, PeerCopy>(),
    peerSessions: new Map<string, PeerCopy>(),
    peerSnapshots: new Map<string, PeerCopy>(),
    peerPeople: new Map<string, PeerCopy>(),
    peerWorldEvents: new Map<string, PeerCopy>(),
    peerFeeds: new Map<string, Map<string, PeerCopy>>(),
  }
}
// Ensure late-added maps exist for hot-reload, and for whichever module graph
// initialised _sharedState first (server.mjs via the bridge, or Next via this
// file). A missing map here is an undefined deref at call time, not a warning.
if (!globalThis._sharedState.hookStatus) {
  globalThis._sharedState.hookStatus = new Map()
}
if (!globalThis._sharedState.observedExpired) {
  globalThis._sharedState.observedExpired = new Map()
}
if (!globalThis._sharedState.partStatus) {
  globalThis._sharedState.partStatus = new Map()
}
if (!globalThis._sharedState.remoteStates) {
  globalThis._sharedState.remoteStates = new Map()
}
if (!globalThis._sharedState.peerActivity) {
  globalThis._sharedState.peerActivity = new Map()
}
if (!globalThis._sharedState.peerAgents) {
  globalThis._sharedState.peerAgents = new Map()
}
if (!globalThis._sharedState.peerSessions) {
  globalThis._sharedState.peerSessions = new Map()
}
if (!globalThis._sharedState.peerSnapshots) {
  globalThis._sharedState.peerSnapshots = new Map()
}
if (!globalThis._sharedState.peerPeople) {
  globalThis._sharedState.peerPeople = new Map()
}
if (!globalThis._sharedState.peerWorldEvents) {
  globalThis._sharedState.peerWorldEvents = new Map()
}
if (!globalThis._sharedState.peerFeeds) {
  globalThis._sharedState.peerFeeds = new Map()
}

const state = globalThis._sharedState!

// ---------------------------------------------------------------------------
// Exports — all backed by globalThis._sharedState
// ---------------------------------------------------------------------------

/** sessionName -> last activity timestamp (ms). Populated by server.mjs PTY data handler. */
export const sessionActivity: Map<string, number> = state.sessionActivity

/** agentId -> last heartbeat timestamp (ms). Populated by heartbeat API for standalone agents. */
export const agentActivity: Map<string, number> = state.agentActivity

/** sessionName -> PTY process + connected clients. Populated by server.mjs WebSocket handler. */
export const terminalSessions: Map<string, PTYSessionState> = state.terminalSessions

/** Connected /status WebSocket clients. */
export const statusSubscribers: Set<WebSocket> = state.statusSubscribers

/** sessionName -> last state reported by the Claude Code hook. See HookStatusState. */
export const hookStatus: Map<string, HookStatusState> = state.hookStatus
/** An agent is one identity with several parts (its main session, a voice part...): agent id -> part -> its latest word */
export const partStatus: Map<string, Map<string, PartStatus>> = state.partStatus

/** agent id -> the last report of a remote agent's machine. Read it with remoteStateOf, which drops an old one and one whose machine stopped beating. */
export const remoteStates: Map<string, RemoteState> = state.remoteStates
export const REMOTE_STATE_TTL_MS = 15 * 60 * 1000
export function remoteStateOf(agentId: string, agent?: Parameters<typeof liveRuntime>[0]): RemoteState | undefined {
  const r = remoteStates.get(agentId)
  const beat = agentActivity.get(agentId)
  // A machine whose beats stopped reads offline (liveRuntime): its last report must not still say 'idle' to anyone
  if (!beat || Date.now() - beat >= HEARTBEAT_LIVE_MS) return undefined
  // Nor an agent that reads offline while its machine still beats (hibernated, or deregistered before a suspend)
  if (agent && !liveRuntime(agent, { heartbeatTs: beat })) return undefined
  return r && Date.now() - Date.parse(r.reportedAt) <= REMOTE_STATE_TTL_MS ? r : undefined
}

/**
 * Why remoteStateOf gives nothing, in its order: 'no-beat' (the machine is down or its beats are refused), 'stopped' (it
 * beats, but the agent was hibernated or deregistered and no wake followed: only a wake clears that), 'no-report'.
 */
export type RemoteStateMissing = 'no-beat' | 'stopped' | 'no-report'
export function remoteStateMissing(agentId: string, agent: Parameters<typeof liveRuntime>[0]): RemoteStateMissing | undefined {
  if (remoteStateOf(agentId, agent)) return undefined
  const beat = agentActivity.get(agentId)
  if (!beat || Date.now() - beat >= HEARTBEAT_LIVE_MS) return 'no-beat'
  return liveRuntime(agent, { heartbeatTs: beat }) ? 'no-report' : 'stopped'
}

/**
 * sessionName -> an observed permission request (Claude Code's PermissionRequest hook) that the terminal
 * showed to be over, by the hook report's own timestamp. The hook fires nothing when you answer or press Esc,
 * so the server records the expiry here and the activity feed reads it. A newer hook report (different `at`)
 * is not covered. See lib/observed-permission.mjs and sweepObservedPermissions.
 */
export const observedExpired: Map<string, { at: number; status: 'active' | 'idle' }> = state.observedExpired

/** hostId -> that peer's agents, kept by the /mesh client. Read-only here: only lib/mesh-sync.mjs writes it. */
export const peerActivity: Map<string, PeerActivityCopy> = state.peerActivity

/** hostId -> that peer's agents (its own listAgents, by agent id), from /mesh */
export const peerAgents: Map<string, PeerCopy> = state.peerAgents

/** hostId -> that peer's sessions (its own local session list, by session id), from /mesh */
export const peerSessions: Map<string, PeerCopy> = state.peerSessions

/** hostId -> that peer's status snapshots (by agent id and name), from /mesh */
export const peerSnapshots: Map<string, PeerCopy> = state.peerSnapshots

/** hostId -> that peer's people, inactive ones too (its own listPeople, by person id), from /mesh */
export const peerPeople: Map<string, PeerCopy> = state.peerPeople

/** hostId -> that peer's deliveries of the last few minutes (world events, by message id), from /mesh */
export const peerWorldEvents: Map<string, PeerCopy> = state.peerWorldEvents

/**
 * Any other /mesh feed (emails, projects, tasks, orgs, teams...): feed -> hostId -> that peer's copy.
 * One generic store, so a new feed needs no new map here.
 */
export function peerFeed(feed: string): Map<string, PeerCopy> {
  let m = state.peerFeeds.get(feed)
  if (!m) { m = new Map(); state.peerFeeds.set(feed, m) }
  return m
}

/** The items of every connected peer of one feed, with the peer's host id */
export function connectedPeerItems<T = any>(feed: string): Array<{ hostId: string; items: Record<string, T> }> {
  const out: Array<{ hostId: string; items: Record<string, T> }> = []
  peerFeed(feed).forEach((copy, hostId) => { if (copy.connected) out.push({ hostId, items: copy.items as Record<string, T> }) })
  return out
}

// ---------------------------------------------------------------------------
// Broadcast a chat event to chat-subscribed WebSocket clients for a session
// ---------------------------------------------------------------------------

export function broadcastChatEvent(
  sessionName: string,
  type: string,
  payload: Record<string, unknown>
): void {
  const session = terminalSessions.get(sessionName)
  const chatClients = (session as any)?.chatClients as Set<WebSocket> | undefined
  if (!chatClients) return
  const msg = JSON.stringify({ type, ...payload })
  chatClients.forEach(ws => {
    if (ws.readyState === 1) ws.send(msg)
  })
}

// ---------------------------------------------------------------------------
// Broadcast a status update to all /status WebSocket subscribers
// ---------------------------------------------------------------------------

export function broadcastStatusUpdate(
  sessionName: string,
  status: string,
  hookStatus?: string,
  notificationType?: string,
  agentId?: string
): void {
  const message = JSON.stringify({
    type: 'status_update',
    sessionName,
    ...(agentId && { agentId }),
    status,
    hookStatus,
    notificationType,
    timestamp: new Date().toISOString()
  } satisfies StatusUpdate)

  statusSubscribers.forEach(ws => {
    if (ws.readyState === 1) { // WebSocket.OPEN
      ws.send(message)
    }
  })
  globalThis._meshNotify?.() // tell peers this host's status moved (lib/mesh-sync.mjs)
  globalThis._statusChanged?.() // widget push (lib/widget-push.ts)
}
