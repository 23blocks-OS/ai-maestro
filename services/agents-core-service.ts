/**
 * Agents Core Service
 *
 * Pure business logic extracted from app/api/agents/** routes.
 * No HTTP concepts (Request, Response, NextResponse, headers) leak into this module.
 * API routes become thin wrappers that call these functions.
 *
 * Covers:
 *   GET    /api/agents                    -> listAgents / searchAgentsByQuery
 *   POST   /api/agents                    -> createNewAgent
 *   GET    /api/agents/[id]               -> getAgentById
 *   PATCH  /api/agents/[id]               -> updateAgentById
 *   DELETE /api/agents/[id]               -> deleteAgentById
 *   POST   /api/agents/register           -> registerAgent
 *   GET    /api/agents/by-name/[name]     -> lookupAgentByName
 *   GET    /api/agents/unified            -> getUnifiedAgents
 *   GET    /api/agents/[id]/session       -> getAgentSessionStatus
 *   POST   /api/agents/[id]/session       -> linkAgentSession
 *   PATCH  /api/agents/[id]/session       -> sendAgentSessionCommand
 *   DELETE /api/agents/[id]/session       -> unlinkOrDeleteAgentSession
 *   POST   /api/agents/[id]/wake          -> wakeAgent
 *   POST   /api/agents/[id]/hibernate     -> hibernateAgent
 *   POST   /api/agents/startup            -> initializeStartup
 *   GET    /api/agents/startup            -> getStartupInfo
 *   POST   /api/agents/health             -> proxyHealthCheck
 */

import { noteStartup } from '@/lib/startup-watch'
import { checkCopilotFields } from '@/lib/transcript-copilot.mjs'
import { CEREBELLUM_WARMTH, cerebellumOf, typeProblem } from '@/lib/agent-brain.mjs'
import { installedBases } from '@/lib/agent-types.mjs'
import fs from 'fs'
import { createPublicKey } from 'crypto'
import { parseManagerPatch, wouldLoop } from '@/lib/agent-manager'
import path from 'path'
import os from 'os'
import { v4 as uuidv4 } from 'uuid'
import { AGENT_VOICE_ENGINES, type AgentVoice } from '@/types/agent'
import type {
  Agent,
  AgentView,
  AgentSession,
  AgentSessionStatus,
  AgentStats,
  CreateAgentRequest,
  UpdateAgentRequest,
} from '@/types/agent'
import {
  parseSessionName,
  parseNameForDisplay,
  computeSessionName,
  isCallSession,
  ORPHAN_TASK_DESCRIPTION,
  cannotBeStarted,
  memberKind,
  memberPlatform,
} from '@/types/agent'
import {
  loadAgents,
  saveAgents,
  recordLastRuntimes,
  createAgent,
  getAgent,
  getAgentByName,
  getAgentBySession,
  updateAgent,
  deleteAgent,
  restoreAgent,
  listRestorableAgents,
  searchAgents,
  linkSession,
  unlinkSession,
  trustProjectDirectory,
  folderOwner,
  setRemoteCloudStatus,
  setRemoteRotation,
  nameTakenElsewhere,
} from '@/lib/agent-registry'
import { resolveAgentIdentifier } from '@/lib/messageQueue'
import { getHosts, getPeerHosts, getSelfHost, getSelfHostId, isSelf, updateHostRaw } from '@/lib/hosts-config'
import { hostAuthHeaders } from '@/lib/access-token.mjs'
import { peerAuth } from '@/lib/host-sync'
import { askPeer } from '@/lib/peer-fallback'
import { persistSession, unpersistSession } from '@/lib/session-persistence'
import { initAgentAMPHome, getAgentAMPDir } from '@/lib/amp-inbox-writer'
import { initializeAllAgents, getStartupStatus } from '@/lib/agent-startup'
import { sessionActivity, agentActivity, peerAgents, peerActivity, remoteStateOf, remoteStateMissing, remoteStates } from '@/services/shared-state'
import { runtimeOf, liveRuntime, lifecycleOf, canStart, lastRuntimeOf, runningOutsideTmux, claimStart, releaseStart, resumableSessionId, liveClaudeSessions, claudesInFolder, whereClaudeRuns } from '@/lib/agent-runtime-kind.mjs'
import { stopStreamSessions, streamClients } from '@/lib/streaming-bridge.mjs'
import { getRuntime } from '@/lib/agent-runtime'
import { resolveProgramCommand, isNoProgram, programProblem, type ResolvedProgram } from '@/lib/program-command'
import { buildLaunchCommand, launchParts, REMOTE_WAKE_ENV } from '@/lib/launch-command'
import { localMcpLaunch, recordMcpApplied, mcpState } from '@/services/agent-mcp-service'
import { matchProgramName, looksLikeProgramPath } from '@/lib/program-names'
import { rememberLaunchChoice } from '@/lib/launch-choice'
import { verifyProgramStarted, type LaunchVerdict } from '@/lib/program-launch'
import {
  capturePaneFromContainer,
  inspectContainerStatus,
  removeContainer,
  sendKeysToContainer,
  startContainer,
  stopContainer,
  tmuxHasSessionInContainer,
} from '@/lib/container-utils'
import { isRemoteAgent, remoteClientFor, remoteProgramName, remoteSessionExists, remoteTokenNames, previousTokenNames, pendingRotation, ampPublicKeyProblem, newRemoteToken, validateRemoteDeployment, REMOTE_PROVIDER, ROTATION_DEFAULT_HOURS, ROTATION_MAX_HOURS, type RemoteAgentClient } from '@/lib/remote-agent-client'
import type { Host } from '@/types/host'
import { shouldLogChange } from '@/lib/log-on-change'
import { resolveWorkingDirectory } from '@/lib/working-directory'
import { createAgentFolder, expandHome } from '@/lib/agent-folder'
import { agentParty, governanceCheck } from '@/lib/policy-check'
import { policyDeniedResult, type PolicyParty } from '@/lib/policy'
import { raisesMode } from '@/lib/freedom'
import { withoutAmp } from '@/lib/request-metadata'
import { type ServiceResult, missingField, notFound, invalidField, invalidRequest, operationFailed, gone, timeout, runtimeConflict, nameTakenOn, serviceError, invalidState } from '@/services/service-errors'
import { parseCredential, settingsWarnings, describeCredential, credentialCheck, forgetCredentialSeen, grantedNames, credentialLauncherPath } from '@/lib/agent-credential'
import { loginFor } from '@/lib/claude-login'
import { wakesHeldSince } from '@/lib/wake-queue'
import { meetingOf } from '@/lib/agent-holds'
import { activeDeviceOf } from '@/services/agent-devices-service'
import type { AgentCredential as AgentCredentialRecord, AgentMcpOmitted } from '@/types/agent'
import { agentEnvLine, paneShell, sequence, setEnv, unsetEnv } from '@/lib/pane-shell'
import { runAmpInit } from '@/lib/amp-init-runner'
import { withPaneLock } from '@/lib/chat-verify.mjs'

// ---------------------------------------------------------------------------
// Circuit breaker — half-open pattern with exponential backoff
// ---------------------------------------------------------------------------

interface CircuitBreakerState {
  failureCount: number
  openUntil: number    // timestamp (ms) when to allow next probe; 0 = closed
  backoffMs: number    // current backoff duration
}

const circuitStates = new Map<string, CircuitBreakerState>()
const CIRCUIT_BREAKER_THRESHOLD = parseInt(process.env.CIRCUIT_BREAKER_THRESHOLD || '3', 10)
const INITIAL_BACKOFF_MS = 30_000   // 30 seconds
const MAX_BACKOFF_MS = 300_000      // 5 minutes

// A shell startup question that reads one key (oh-my-zsh's "update? [Y/n]") eats the
// first character of the launch line; a leading space is a key it can eat harmlessly.
const LAUNCH_LINE_LEAD = ' '

export function isCircuitOpen(hostId: string): boolean {
  const state = circuitStates.get(hostId)
  if (!state || state.openUntil === 0) return false
  // If cooldown expired → half-open, allow one probe
  if (Date.now() >= state.openUntil) return false
  return true
}

function recordHostSuccess(hostId: string): void {
  const had = circuitStates.has(hostId)
  circuitStates.delete(hostId)
  if (had) {
    // Clear error metadata when recovering from circuit-broken state
    updateHostRaw(hostId, {
      offlineReason: undefined,
      offlineSince: undefined,
      lastSyncError: undefined,
    })
    console.log(`[Circuit Breaker] Host '${hostId}' recovered — circuit closed`)
  }
}

function recordHostFailure(host: Host): void {
  if (isSelf(host.id)) return

  const prev = circuitStates.get(host.id) || { failureCount: 0, openUntil: 0, backoffMs: INITIAL_BACKOFF_MS }
  const failureCount = prev.failureCount + 1

  if (failureCount >= CIRCUIT_BREAKER_THRESHOLD) {
    const backoffMs = Math.min(prev.backoffMs * (prev.openUntil > 0 ? 2 : 1), MAX_BACKOFF_MS)
    const openUntil = Date.now() + backoffMs
    circuitStates.set(host.id, { failureCount, openUntil, backoffMs })

    const retryInSec = Math.round(backoffMs / 1000)
    console.warn(`[Circuit Breaker] Host '${host.id}' hit ${failureCount} consecutive failures — open for ${retryInSec}s`)
    updateHostRaw(host.id, {
      offlineReason: `circuit-breaker: ${failureCount} consecutive failures (retry in ${retryInSec}s)`,
      offlineSince: prev.openUntil > 0 ? undefined : new Date().toISOString(),
      lastSyncError: `${failureCount} consecutive failures — auto-retry in ${retryInSec}s`,
    })
  } else {
    circuitStates.set(host.id, { ...prev, failureCount })
  }
}

export function resetCircuitBreaker(hostId: string): void {
  circuitStates.delete(hostId)
}

interface DiscoveredSession {
  name: string
  workingDirectory: string
  status: 'active' | 'idle' | 'disconnected'
  createdAt: string
  lastActivity: string
  windows: number
}

interface HostAgentResponse {
  agents: Agent[]
  stats: AgentStats
  hostInfo: {
    id: string
    name: string
    url: string
  }
}

interface UnifiedAgentResult {
  agent: Agent
  sourceHost: {
    id: string
    name: string
    url: string
  }
  qualifiedName: string // agent@host format
}

interface HostFetchResult {
  host: Host
  success: boolean
  agents: Agent[]
  stats: AgentStats | null
  error?: string
}

export interface RegisterAgentParams {
  // WorkTree format
  sessionName?: string
  workingDirectory?: string
  // Cloud agent format
  id?: string
  deployment?: {
    cloud?: {
      websocketUrl: string
    }
  }
  [key: string]: any // Allow additional fields for cloud config
}

export interface WakeAgentParams {
  startProgram?: boolean
  sessionIndex?: number
  program?: string
  projectDirectory?: string  // Runtime: where the agent works (Lane 2)
  permissionMode?: import('@/types/agent').AgentPermissionMode  // Override trust level for this session
  /**
   * Opt-in: for cloud (containerized) agents, allow falling back to a host-native
   * tmux wake when the container is unavailable (missing / docker daemon down).
   * Default false — sandboxing is preserved by failing loudly. See swickson/ai-maestro#6.
   */
  allowHostFallback?: boolean
  /** Save the program and permission mode on the agent after a successful choice (F040). */
  remember?: boolean
  /**
   * Set by wakes nobody asked for (restore after a restart): never start an agent that is already
   * running outside tmux or as a streaming session, which would make a second copy.
   */
  automatic?: boolean
  /** Claude Code: resume this conversation (the mode switch passes the agent's own) */
  resumeSessionId?: string
  /** The tool's declared launch choices for this wake (lib/launch-options). Validated on the server; unknown or invalid ones are dropped. */
  launchOptions?: Record<string, string | boolean>
}

/** Agents already told (once) that their agent server lacks F159's wake features */
const remoteWakeFeaturesWarned = new Set<string>()
/** Agents already told (once) that their agent server takes no MCP servers */
const remoteMcpWarned = new Set<string>()

/** The servers a remote start left out, as its agent server reports them; anything else in the answer is ignored */
export function remoteOmitted(mcp: unknown): AgentMcpOmitted[] {
  const list = (mcp as { omitted?: unknown } | null | undefined)?.omitted
  if (!Array.isArray(list)) return []
  return list.slice(0, 32).filter((o): o is AgentMcpOmitted => !!o && typeof o.name === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(o.name) && ['token', 'url', 'invalid'].includes(o.reason))
    .map(o => ({ name: o.name, reason: o.reason }))
}

/**
 * What a remote wake sends besides the program (F159): the agent's settings by the local rules (lib/launch-command),
 * without this host's credential launcher, telemetry prefix or channel flag. "Continue the last conversation" goes
 * as `continue`, never a conversation id: the conversations are the machine's. Identity is the agent server's own.
 */
export function remoteWakeSettings(
  agent: Pick<Agent, 'name' | 'alias' | 'programArgs' | 'model' | 'permissionMode' | 'launchOptions' | 'mcp'>,
  program: string,
  params: Pick<WakeAgentParams, 'permissionMode' | 'launchOptions' | 'resumeSessionId'>,
): { args: string[]; env?: Record<string, string>; continue?: true; mcp?: { name: string; url: string; token?: true }[] } {
  if (program === 'none') return { args: [] }
  const kind = matchProgramName(program)?.kind ?? null
  const launchOptions = params.launchOptions ?? agent.launchOptions
  const parts = launchParts({
    command: program, kind, agentName: agent.name || agent.alias || '', programArgs: agent.programArgs, model: agent.model,
    permissionMode: params.permissionMode || agent.permissionMode, launchOptions, shell: 'posix', remote: true,
  })
  const env = Object.fromEntries(Object.entries(parts.env).filter(([k]) => (REMOTE_WAKE_ENV as readonly string[]).includes(k)))
  const cont = kind === 'claude' && (!!params.resumeSessionId || (launchOptions as Record<string, unknown> | undefined)?.continue === true)
  // The agent's MCP servers, names and URLs only: the token is a file on the agent's machine, never on the wire
  const mcp = (agent.mcp?.servers || []).map(s => ({ name: s.name, url: s.url, ...(s.auth && { token: true as const }) }))
  return { args: parts.argv.slice(1), ...(Object.keys(env).length > 0 && { env }), ...(cont && { continue: true as const }), ...(mcp.length > 0 && { mcp }) }
}

export interface HibernateAgentParams {
  sessionIndex?: number
}

export interface AgentSessionCommandParams {
  command: string
  requireIdle?: boolean
  addNewline?: boolean
}

export interface LinkSessionParams {
  sessionName: string
  workingDirectory?: string
}

export interface UnlinkSessionParams {
  kill?: boolean
  deleteAgent?: boolean
}

export interface UnifiedAgentsParams {
  query?: string | null
  includeOffline?: boolean
  timeout?: number
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Idle threshold in milliseconds (30 seconds) */
const IDLE_THRESHOLD_MS = 30 * 1000

// ---------------------------------------------------------------------------
// Internal helpers (shared across multiple endpoints)
// ---------------------------------------------------------------------------

/** Check if a session is idle based on activity threshold */
function isSessionIdle(sessionName: string): boolean {
  const activity = sessionActivity.get(sessionName)
  if (!activity) return true // No activity recorded = idle
  return (Date.now() - activity) > IDLE_THRESHOLD_MS
}

/** Sanitize shell arguments: only allow safe CLI flag characters */
function sanitizeArgs(args: string): string {
  return args.replace(/[^a-zA-Z0-9\s\-_.=/:,~@]/g, '').trim()
}

/**
 * Resolve program name to CLI command.
 *
 * Delegates to lib/program-command, which supports wrapper scripts and — the
 * important part — returns null rather than defaulting to `claude` for a value
 * it does not recognise. See that module for why the old default was dangerous.
 */
function resolveStartCommand(program: string): ResolvedProgram {
  return resolveProgramCommand(program)
}

/**
 * Wait until the CLI program in a tmux session is ready to accept input.
 * Polls capturePane looking for a prompt indicator (>, ❯, $, %).
 * Returns true if a prompt was detected, false on timeout.
 */
async function waitForPrompt(
  sessionName: string,
  runtime: any,
  { timeoutMs = 30000, pollIntervalMs = 500, initialDelayMs = 2000 } = {}
): Promise<boolean> {
  // Give the program time to start before polling
  await new Promise(resolve => setTimeout(resolve, initialDelayMs))

  const deadline = Date.now() + timeoutMs
  // Prompt indicators for various CLIs:
  // Claude: ">", Codex: ">", Gemini: "❯", Aider: ">", Shell: "$" or "%"
  // Also match "? for shortcuts" (Claude) and "shortcuts" (end of TUI init)
  const promptPattern = /[>❯$%]\s*$/m
  const tuiReadyPattern = /\?\s*for\s*shortcuts|waiting for input|ready/i

  while (Date.now() < deadline) {
    try {
      const paneContent = await runtime.capturePane(sessionName, 50)
      // Strip non-printable/TUI control characters that CLIs emit
      // (box-drawing, cursor positioning, etc.)
      const cleaned = paneContent.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')
        .replace(/\u2500[\u2500-\u257F]*/g, '') // box-drawing sequences
      const lines = cleaned.split('\n').filter((l: string) => l.trim().length > 0)
      const tail = lines.slice(-5).join('\n')
      if (promptPattern.test(tail) || tuiReadyPattern.test(tail)) {
        console.log(`[Hook] Prompt detected in ${sessionName}, tail: ${tail.slice(-80)}`)
        return true
      }
    } catch {
      // capturePane failed, keep trying
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
  }

  console.warn(`[Hook] Prompt not detected in ${sessionName} after ${timeoutMs}ms, proceeding anyway`)
  return false
}

/**
 * Short mesh-awareness primer prepended to prompt-type on-wake hooks.
 *
 * Universal (provider-agnostic): works for Claude (with or without the
 * agent-messaging skill installed), Gemini, and Codex. Uses a self-
 * dereferencing design — the primer is short, and points at amp-primer
 * as the escape hatch for full protocol detail.
 *
 * Opt-out per-agent via Agent.meshAware === false.
 *
 * NOTE: No ${variable} interpolation is applied to MESH_PRIMER. The hook
 * variables (${projectDirectory}, ${agentName}) are interpolated only on
 * the user's hook string in executeHook. If you need dynamic values in
 * the primer in the future, run the interpolation loop over finalPrompt
 * instead of resolved.
 *
 * Command syntax here must match the real amp-* CLI surface in
 * plugins/ai-maestro/scripts/amp-*.sh — if you edit this string, re-run
 * `amp-send --help` to verify the flags and values stay in sync
 * (tests/mesh-primer.test.ts checks every command it names is shipped).
 *
 * It used to end by pointing at `amp-primer` "for the full mesh protocol" —
 * a command that exists nowhere, so an agent following it spent a tool call
 * on "command not found" on every wake.
 */
export const MESH_PRIMER = [
  'You are running as part of an AI Maestro agent mesh: other agents can send you messages, and you can message them.',
  'Use your agent-messaging skill if you have it; otherwise send with amp-send <recipient> "<subject>" "<body>" [--priority low|normal|high|urgent] [--type request|response|notification|task|status], read with amp-inbox and amp-read <id>, and see amp-send --help for the rest.',
].join(' ')

/**
 * Load mesh-awareness primer content for an agent.
 * Returns empty string if the agent has opted out via meshAware === false.
 * Defaults to enabled (returns the primer) when meshAware is unset.
 *
 * Exported for direct unit testing; the wake flow calls it internally.
 */
/**
 * The first prompt for an agent's very first launch (B040), or null. Only when the program started, the agent
 * has never launched, has no on-wake hook, and has a real task: the default "Agent for <name>" is not one.
 */
export function firstPromptFor(
  agent: Pick<Agent, 'name' | 'launchCount' | 'taskDescription' | 'hooks'>,
  programStarted: boolean,
): string | null {
  if (!programStarted || (agent.launchCount || 0) > 0 || agent.hooks?.['on-wake']) return null
  const task = (agent.taskDescription || '').trim()
  if (!task || task === `Agent for ${agent.name}`) return null
  return task
}

export function loadMeshPrimer(agent: Agent): string {
  if (agent.meshAware === false) return ''
  return MESH_PRIMER
}

/**
 * Execute a lifecycle hook, interpolating runtime variables.
 * Supports "prompt:..." (typed into agent stdin) or shell commands.
 * Waits for the CLI prompt to be ready before sending input.
 *
 * If meshPrimer is provided, it is prepended to prompt-type hooks so the
 * agent gains mesh awareness on wake. Shell-command hooks are unaffected.
 */
async function executeHook(
  sessionName: string,
  hookValue: string,
  runtime: any,
  variables: Record<string, string> = {},
  meshPrimer: string = '',
): Promise<void> {
  // Interpolate variables: ${projectDirectory}, ${agentName}, etc.
  let resolved = hookValue
  for (const [key, value] of Object.entries(variables)) {
    resolved = resolved.replaceAll(`\${${key}}`, value)
  }

  // Wait for the CLI to be ready instead of a fixed delay
  await waitForPrompt(sessionName, runtime)

  await withPaneLock(sessionName, async () => {
    if (resolved.startsWith('prompt:')) {
      const userPrompt = resolved.slice('prompt:'.length).trim()
      const finalPrompt = meshPrimer ? `${meshPrimer}\n\n${userPrompt}` : userPrompt
      await runtime.sendKeys(sessionName, finalPrompt, { literal: true, enter: true })
    } else {
      const sanitized = sanitizeArgs(resolved)
      if (sanitized) {
        await runtime.sendKeys(sessionName, `"${sanitized}"`, { enter: true })
      }
    }
  })
}

/**
 * The agent's tmux pane when it is not on this host: inside a local container (docker exec) or in another machine
 * (a remote agent's HTTP API). The wake-time helpers below poll and type through it.
 */
interface AgentPane {
  label: string
  hasSession(): Promise<boolean>
  /** The pane's last lines; '' when it cannot be read, so a poll keeps going */
  capture(lines: number): Promise<string>
  sendKeys(text: string, opts: { literal?: boolean; enter?: boolean }): Promise<void>
}

function containerPane(containerName: string, sessionName: string): AgentPane {
  return {
    label: `${containerName}/${sessionName}`,
    hasSession: () => tmuxHasSessionInContainer(containerName, sessionName),
    capture: (lines) => capturePaneFromContainer(containerName, sessionName, lines),
    sendKeys: (text, opts) => sendKeysToContainer(containerName, sessionName, text, opts),
  }
}

function remotePane(client: RemoteAgentClient, label: string): AgentPane {
  return {
    label: `remote ${label}`,
    hasSession: () => client.sessionExists().catch(() => false),
    capture: (lines) => client.capture(lines).catch(() => ''),
    async sendKeys(text, opts) {
      await client.input(text, { literal: opts.literal !== false, enter: !!opts.enter })
    },
  }
}

/**
 * Poll until the in-container tmux server has the named session ready, or
 * give up. agent-server.js inside the container creates the session within
 * ~1s of `docker start`; 5s ceiling leaves headroom without slowing the
 * happy-path wake. Returns true if the session appeared.
 */
async function waitForContainerTmux(
  pane: AgentPane,
  { timeoutMs = 5000, pollIntervalMs = 250 } = {}
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await pane.hasSession()) return true
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
  }
  return false
}

// PR #87 chowns ~/.claude on every container recreate, so claude/gemini hit
// first-launch modals on every fresh wake — the Trust-folder dialog AND the
// theme picker (no theme set in the per-container settings.json today). The
// default waitForPrompt regexes ignore both; without auto-dismiss the on-wake
// hook gets typed into the menu where the first character can fire a
// destructive choice.
//
// Auto-dismiss strategy: press Enter, which selects the highlighted default —
// option 1 "Trust folder (workspace)" for Trust, option 2 "Dark mode" for
// theme picker. Both safe for a sandboxed cloud agent confined to its
// workspace mount. Suppressing these modals at provision-time is the right
// long-term fix (kanban to file post-merge).
export const FIRST_RUN_MODAL_PATTERN = /Trust folder|Trust this folder|Don'?t trust|Trust parent folder|Choose the text style|theme that looks best|Auto \(match terminal\)/i

/**
 * In-container variant of waitForPrompt: polls capturePaneFromContainer,
 * matches the same prompt indicators as the host path, AND auto-dismisses
 * the first-launch Trust-folder modal by selecting option 1 ("Trust this
 * folder"). Workspace-only opt-in mount makes option 1 the safe answer for
 * a sandboxed cloud agent.
 *
 * initialDelayMs covers the race between agent-server.js creating the tmux
 * session and issuing the AI_TOOL send-keys — without it the poll catches
 * the empty bash `$` prompt and returns prematurely, sending the hook into
 * a shell instead of the AI program.
 */
async function waitForPromptInContainer(
  pane: AgentPane,
  { timeoutMs = 30000, pollIntervalMs = 500, initialDelayMs = 2000 } = {}
): Promise<boolean> {
  await new Promise(resolve => setTimeout(resolve, initialDelayMs))
  const deadline = Date.now() + timeoutMs
  const promptPattern = /[>❯$%]\s*$/m
  const tuiReadyPattern = /\?\s*for\s*shortcuts|waiting for input|ready/i
  let modalDismissCount = 0

  while (Date.now() < deadline) {
    const paneContent = await pane.capture(50)
    const cleaned = paneContent.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g, '')
      .replace(/─[─-╿]*/g, '')
    const lines = cleaned.split('\n').filter((l: string) => l.trim().length > 0)
    const tail = lines.slice(-15).join('\n')

    // Cap dismisses at 3 — one per modal claude could plausibly stack
    // (theme + trust + future). Beyond that something is wrong; bail.
    if (modalDismissCount < 3 && FIRST_RUN_MODAL_PATTERN.test(tail)) {
      console.log(`[Wake/Cloud] First-run modal detected in ${pane.label} (dismiss #${modalDismissCount + 1}), pressing Enter to accept default`)
      try {
        await pane.sendKeys('', { literal: false, enter: true })
        modalDismissCount += 1
      } catch (err) {
        console.warn(`[Wake/Cloud] Modal auto-dismiss failed:`, err)
      }
      await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
      continue
    }

    if (promptPattern.test(tail) || tuiReadyPattern.test(tail)) {
      console.log(`[Wake/Cloud] Prompt detected in ${pane.label}`)
      return true
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs))
  }

  console.warn(
    `[Wake/Cloud] Prompt not detected in ${pane.label} after ${timeoutMs}ms ` +
    `(modalDismissCount=${modalDismissCount}). Proceeding to dispatch hook anyway. ` +
    `If this is a codex container, the hook may be lost — codex first-launch shows a non-Trust ` +
    `auth picker that this handler does not dismiss; see PR #90 known-issue.`
  )
  return false
}

/**
 * Cloud-branch counterpart of executeHook. Mirrors the host path's variable
 * interpolation + meshPrimer prepend, but dispatches via sendKeysToContainer
 * against the in-container tmux session instead of host runtime.sendKeys.
 *
 * Kept as a separate function (not a refactor of executeHook) per Watson's
 * §E review: smaller blast radius for this PR. Post-merge follow-up tracked
 * to unify both behind a single primitive.
 */
async function executeHookInContainer(
  pane: AgentPane,
  hookValue: string,
  variables: Record<string, string> = {},
  meshPrimer: string = '',
): Promise<void> {
  let resolved = hookValue
  for (const [key, value] of Object.entries(variables)) {
    resolved = resolved.replaceAll(`\${${key}}`, value)
  }

  await waitForPromptInContainer(pane)

  if (resolved.startsWith('prompt:')) {
    const userPrompt = resolved.slice('prompt:'.length).trim()
    const finalPrompt = meshPrimer ? `${meshPrimer}\n\n${userPrompt}` : userPrompt
    await pane.sendKeys(finalPrompt, { literal: true, enter: true })
  } else {
    const sanitized = sanitizeArgs(resolved)
    if (sanitized) {
      await pane.sendKeys(sanitized, { literal: true, enter: true })
    }
  }
}

/**
 * Discover all tmux sessions on this host
 */
async function discoverLocalSessions(): Promise<DiscoveredSession[]> {
  try {
    const runtime = getRuntime()
    const discovered = await runtime.listSessions()

    // Filter out temporary call session forks (e.g. "foo__call") —
    // these are disposable YOLO sessions for companion voice calls
    return discovered.filter(d => !isCallSession(d.name)).map(disc => {
      const activityTimestamp = sessionActivity.get(disc.name)

      let lastActivity: string
      let status: 'active' | 'idle' | 'disconnected'

      if (activityTimestamp) {
        lastActivity = new Date(activityTimestamp).toISOString()
        const secondsSinceActivity = (Date.now() - activityTimestamp) / 1000
        status = secondsSinceActivity > 3 ? 'idle' : 'active'
      } else {
        lastActivity = disc.createdAt
        status = 'disconnected'
      }

      return {
        name: disc.name,
        workingDirectory: disc.workingDirectory,
        status,
        createdAt: disc.createdAt,
        lastActivity,
        windows: disc.windows,
      }
    })
  } catch (error) {
    console.error('[Agents] Error discovering local sessions:', error)
    return []
  }
}

/**
 * Auto-create an agent for an orphan session.
 * Uses parseSessionName to extract agent name from tmux session name.
 */
function createOrphanAgent(
  session: DiscoveredSession,
  hostId: string,
  hostName: string,
  hostUrl: string,
  folder: string | undefined
): Agent {
  const { agentName: rawAgentName, index } = parseSessionName(session.name)
  const agentName = rawAgentName.toLowerCase()
  const { tags } = parseNameForDisplay(agentName)

  const agentSession: AgentSession = {
    index,
    status: 'online',
    workingDirectory: folder,
    createdAt: session.createdAt,
    lastActive: session.lastActivity,
  }

  const agent: Agent = {
    id: uuidv4(),
    name: agentName,
    label: undefined,
    workingDirectory: folder,
    sessions: [agentSession],
    hostId,
    hostName,
    hostUrl,
    program: 'claude-code',
    taskDescription: ORPHAN_TASK_DESCRIPTION,
    tags,
    capabilities: [],
    deployment: {
      type: 'local',
      local: {
        hostname: os.hostname(),
        platform: os.platform(),
      }
    },
    runtime: 'tmux',
    tools: {},
    status: 'active',
    createdAt: session.createdAt,
    lastActive: session.lastActivity,
    preferences: {
      defaultWorkingDirectory: folder,
    },
    metadata: {
      autoRegistered: true,
      autoRegisteredAt: new Date().toISOString(),
    }
  }

  return agent
}

/**
 * Merge agent with runtime session status and host info
 */
function mergeAgentWithSession(
  agent: Agent,
  sessionStatus: AgentSessionStatus,
  hostId: string,
  hostName: string,
  hostUrl: string,
  isOrphan: boolean
): AgentView {
  return {
    ...agent,
    hostId,
    hostName,
    hostUrl,
    session: sessionStatus,
    isOrphan
  }
}

/**
 * Set up AMP environment for an agent in a tmux session.
 * Non-fatal -- agent still works without AMP.
 */
async function setupAMPForSession(
  sessionName: string,
  agentName: string,
  agentId?: string
): Promise<string> {
  let ampDir = ''
  try {
    const runtime = getRuntime()
    await initAgentAMPHome(agentName, agentId)
    ampDir = getAgentAMPDir(agentName, agentId)
    await runtime.setEnvironment(sessionName, 'AMP_DIR', ampDir)
    await runtime.setEnvironment(sessionName, 'AIM_AGENT_NAME', agentName)
    if (agentId) {
      await runtime.setEnvironment(sessionName, 'AIM_AGENT_ID', agentId)
    }
    await runtime.unsetEnvironment(sessionName, 'CLAUDECODE')
    console.log(`[Agents] Set AMP_DIR=${ampDir} for agent ${agentName}`)
  } catch (ampError) {
    console.warn(`[Agents] Could not set up AMP for ${agentName}:`, ampError)
  }
  return ampDir
}


/**
 * Why a wake cannot start in `dir`, or null when it can. A folder that is
 * missing (or a file) would make tmux fall back to the home folder.
 */
export function missingWorkingDirectory(dir: string): string | null {
  try {
    if (fs.statSync(dir).isDirectory()) return null
    return `Working directory ${dir} is not a folder. Create it, then wake the agent again.`
  } catch {
    return `Working directory ${dir} does not exist. Create it, then wake the agent again (otherwise the session would start in the home folder).`
  }
}

/**
 * This host's agents plus every peer's, as each peer published them over /mesh
 * (docs/SPEC-MESH-SYNC.md, step 3). A page asks its own host once instead of every host.
 * A peer not connected over /mesh (down, or an older version) is asked by this host, once for every page and with a
 * backoff (lib/peer-fallback, F107); one that does not answer is listed in `unreachable`, and the page never asks it.
 */
export async function listAgentsWithPeers(): Promise<ServiceResult<any>> {
  const own = await listAgents()
  if (!own.data) return own
  const peers: Array<{ hostId: string; version?: string; okAt: number; agents: Agent[] }> = []
  peerAgents.forEach((copy, hostId) => {
    if (copy.connected) peers.push({ hostId, version: copy.version, okAt: copy.okAt, agents: Object.values(copy.items) as Agent[] })
  })
  const unreachable: string[] = []
  const have = new Set(peers.map(p => p.hostId))
  await Promise.all(getPeerHosts().filter(h => h.enabled !== false && !have.has(h.id)).map(async host => {
    // Its own list only (no ?mesh=1): a fallback never fans out again
    const a = await askPeer(host, '/api/agents', { timeoutMs: 8000 })
    if (a.ok && Array.isArray(a.data?.agents)) peers.push({ hostId: host.id, okAt: Date.now(), agents: a.data.agents })
    else unreachable.push(host.id)
  }))
  // Peers on another mesh protocol: the page asks them directly, but gets no status for their agents
  const oldVersionHosts: Record<string, string> = {}
  peerActivity.forEach((copy, hostId) => { if (copy.oldVersion && !copy.connected) oldVersionHosts[hostId] = copy.oldVersion })
  return { data: { ...own.data, peers, oldVersionHosts, unreachable }, status: 200 }
}

/** Counts for a host's agent list */
/**
 * When an online agent was last really active: its newest online session's activity, else its
 * heartbeat. Not "now": that changed every listing, so the list never answered 304 (#102).
 */
export function activeAt(sessions: AgentSession[], heartbeatTs: number | undefined, fallback?: string): string {
  const times = sessions.filter(s => s.status === 'online' && s.lastActive).map(s => Date.parse(s.lastActive!))
  if (heartbeatTs) times.push(heartbeatTs)
  const newest = Math.max(...times.filter(Number.isFinite))
  return Number.isFinite(newest) ? new Date(newest).toISOString() : (fallback || new Date().toISOString())
}

export function agentStats(agents: AgentView[]): AgentStats {
  return {
    total: agents.length,
    online: agents.filter(a => a.session?.status === 'online').length,
    offline: agents.filter(a => a.session?.status === 'offline').length,
    orphans: agents.filter(a => a.isOrphan).length,
    newlyRegistered: 0,
  }
}

/**
 * Update agent session status in the registry after wake/hibernate.
 */
function updateAgentSessionInRegistry(
  agentId: string,
  sessionIndex: number,
  status: 'online' | 'offline',
  workingDirectory?: string,
  incrementLaunch: boolean = false
): void {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)
  if (index === -1) return

  if (!agents[index].sessions) {
    agents[index].sessions = []
  }

  const sessionIdx = agents[index].sessions.findIndex(s => s.index === sessionIndex)

  if (status === 'online') {
    const sessionData: AgentSession = {
      index: sessionIndex,
      status: 'online',
      workingDirectory: workingDirectory || agents[index].workingDirectory,
      createdAt: new Date().toISOString(),
      lastActive: new Date().toISOString(),
    }
    if (sessionIdx >= 0) {
      agents[index].sessions[sessionIdx] = sessionData
    } else {
      agents[index].sessions.push(sessionData)
    }
    agents[index].status = 'active'
  } else {
    if (sessionIdx >= 0) {
      agents[index].sessions[sessionIdx].status = 'offline'
      agents[index].sessions[sessionIdx].lastActive = new Date().toISOString()
    }
    const hasOnlineSession = agents[index].sessions?.some(s => s.status === 'online') ?? false
    agents[index].status = hasOnlineSession ? 'active' : 'offline'
  }

  agents[index].lastActive = new Date().toISOString()

  if (incrementLaunch) {
    agents[index].launchCount = (agents[index].launchCount || 0) + 1
    // Mirror launch count into metrics so the profile's "Sessions" tile is fed.
    if (!agents[index].metrics) agents[index].metrics = {}
    agents[index].metrics!.totalSessions = agents[index].launchCount
  }

  saveAgents(agents)
}

// ===========================================================================
// PUBLIC API -- called by API routes
// ===========================================================================

// ---------------------------------------------------------------------------
// GET /api/agents -- list agents with tmux discovery + search
// ---------------------------------------------------------------------------

export async function listAgents(): Promise<ServiceResult<{
  agents: Agent[]
  stats: AgentStats
  hostInfo: { id: string; name: string; url: string; isSelf: boolean }
}>> {
  try {
    const selfHost = getSelfHost()
    const hostName = selfHost?.name || os.hostname()
    const hostId = selfHost?.id || hostName
    const hostUrl = selfHost?.url || `http://${os.hostname().toLowerCase()}:23000`

    // 1. Load all registered agents from this host's registry
    // Filter out soft-deleted agents (those with deletedAt timestamp)
    const allAgents = loadAgents()
    const agents = allAgents.filter(a => !a.deletedAt)

    // 2. Discover local tmux sessions
    const discoveredSessions = await discoverLocalSessions()
    if (shouldLogChange('core.discovered', discoveredSessions.length)) console.log(`[Agents] Found ${discoveredSessions.length} local tmux session(s)`)

    const seenRuntimes = new Map<string, NonNullable<Agent['lastRuntime']>>()
    const claudeSessions = liveClaudeSessions() // one read per listing

    // 3. Group discovered sessions by agent name (NORMALIZED TO LOWERCASE)
    const sessionsByAgentName = new Map<string, DiscoveredSession[]>()
    for (const session of discoveredSessions) {
      const { agentName } = parseSessionName(session.name)
      const normalizedName = agentName.toLowerCase()
      if (!sessionsByAgentName.has(normalizedName)) {
        sessionsByAgentName.set(normalizedName, [])
      }
      sessionsByAgentName.get(normalizedName)!.push(session)
    }

    // 4. Process agents and update their session status
    const resultAgents: AgentView[] = []
    const newOrphanAgents: Agent[] = []
    const processedAgentNames = new Set<string>()

    for (const agent of agents) {
      const agentName = agent.name || agent.alias
      if (!agentName) continue

      const normalizedAgentName = agentName.toLowerCase()
      processedAgentNames.add(normalizedAgentName)

      const agentSessions = sessionsByAgentName.get(normalizedAgentName) || []
      // Record a live session the stored list lacks (or holds as offline): readers of agent.sessions (a chat send,
      // a pane notification) otherwise refuse a running agent. Writes only on that change, so rarely
      for (const session of agentSessions) {
        const { index } = parseSessionName(session.name)
        if (!(agent.sessions || []).some(s => s.index === index && s.status === 'online')) linkSession(agent.id, session.name, session.workingDirectory)
      }

      // Build updated sessions array from discovered tmux sessions
      const updatedSessions: AgentSession[] = []
      for (const session of agentSessions) {
        const { index } = parseSessionName(session.name)
        updatedSessions.push({
          index,
          status: 'online',
          workingDirectory: session.workingDirectory,
          createdAt: session.createdAt,
          lastActive: session.lastActivity,
        })
      }

      // Add offline sessions from registry that weren't discovered
      const existingSessions = agent.sessions || []
      for (const existingSession of existingSessions) {
        const alreadyUpdated = updatedSessions.some(s => s.index === existingSession.index)
        if (!alreadyUpdated) {
          updatedSessions.push({
            ...existingSession,
            status: 'offline',
          })
        }
      }

      updatedSessions.sort((a, b) => a.index - b.index)

      // Check for standalone agent heartbeat (agents without tmux sessions)
      const heartbeatTs = agentActivity.get(agent.id)
      // Standalone = registered by heartbeat: no tmux session now or in its history (a hibernated agent has one), not cloud
      const isStandalone = agentSessions.length === 0 && (agent.sessions || []).length === 0 && agent.deployment?.type !== 'cloud'

      // Create session status for API response (backward compatibility)
      const onlineSession = updatedSessions.find(s => s.status === 'online')
      const primarySession = updatedSessions.find(s => s.index === 0) || updatedSessions[0]
      const onlineDiscoveredSession = onlineSession
        ? agentSessions.find(s => parseSessionName(s.name).index === onlineSession.index)
        : undefined

      // One verdict: tmux, a stream, or a session outside (its process, or a fresh heartbeat). Running means online:
      // an idle stream or outside session sent no heartbeat for minutes and read as offline, with a Wake that refused.
      const runtime = liveRuntime(agent, { tmuxLive: !!onlineSession, heartbeatTs })
      const isOnline = runtime !== null
      const lastRuntime = lastRuntimeOf(agent, runtime)
      if (runtime && agent.lastRuntime !== runtime) seenRuntimes.set(agent.id, runtime)

      const sessionStatus: AgentSessionStatus = onlineSession
        ? {
            status: 'online',
            tmuxSessionName: onlineDiscoveredSession?.name || computeSessionName(agentName, onlineSession.index),
            workingDirectory: onlineSession.workingDirectory,
            lastActivity: onlineSession.lastActive,
            hostId,
            hostName,
            runtime,
            lastRuntime,
          }
        : isOnline && isRemoteAgent(agent)
        // A remote agent's session lives in its machine; its name opens the terminal there (server.mjs cloud dispatch)
        ? {
            status: 'online',
            tmuxSessionName: agentName,
            workingDirectory: agent.workingDirectory || primarySession?.workingDirectory,
            lastActivity: new Date(heartbeatTs || Date.now()).toISOString(),
            hostId,
            hostName,
            runtime,
            lastRuntime,
          }
        : isOnline
        ? {
            status: 'online',
            workingDirectory: agent.workingDirectory || primarySession?.workingDirectory,
            lastActivity: new Date(heartbeatTs || Date.now()).toISOString(),
            hostId,
            hostName,
            standalone: true,
            runtime,
            lastRuntime,
          }
        : {
            status: 'offline',
            workingDirectory: agent.workingDirectory || primarySession?.workingDirectory,
            hostId,
            hostName,
            ...(isStandalone && { standalone: true }),
            runtime,
            lastRuntime,
          }

      const updatedAgent: AgentView = {
        ...agent,
        name: agentName,
        sessions: updatedSessions,
        status: isOnline ? 'active' : 'offline',
        lifecycle: lifecycleOf(agent, runtime),
        lastActive: isOnline ? activeAt(updatedSessions, heartbeatTs, agent.lastActive) : agent.lastActive,
      }
      // #65 part 2: what the running session signs in with, against its profile (only while it runs)
      const credCheck = isOnline || runtime === 'streaming' ? credentialCheck(agent.credential, agent.id) : null
      if (credCheck) updatedAgent.credentialCheck = credCheck
      // Its own MCP servers: what the running program lacks, a restart waiting for idle, or a restart that failed
      const mcpLine = mcpState(agent, isOnline)
      if (mcpLine) updatedAgent.mcpState = mcpLine
      // A second Claude in the agent's folder acts as the agent too (same mailbox), and only one remembers what it read
      const inFolder = (!agent.hostId || isSelf(agent.hostId)) ? claudesInFolder(agent, claudeSessions) : []
      if (inFolder.length > 1) {
        const shared: { pid: number; where: string }[] = inFolder.map((s: { pid: number; tmux: string | null }) => ({ pid: s.pid, where: whereClaudeRuns(s) }))
        updatedAgent.sharedFolder = shared
        const what = shared.map(s => `pid ${s.pid} (${s.where})`).join(', ')
        if (shouldLogChange(`shared-folder.${agent.id}`, what)) console.warn(`[Agents] ${agentName}: ${inFolder.length} Claude programs run in its folder and share its mailbox: ${what}`)
      } else shouldLogChange(`shared-folder.${agent.id}`, '')
      // Which account the host's own login (or the agent's login folder) is, for the header
      if (!agent.credential || agent.credential.kind === 'host-login' || agent.credential.kind === 'config-dir') {
        const login = loginFor(agent.credential?.kind === 'config-dir' ? agent.credential.dir : undefined)
        if (login) updatedAgent.credentialLogin = login
      }

      const room = meetingOf(agent.id)
      if (room) updatedAgent.inMeeting = room
      const remoteState = isRemoteAgent(agent) ? remoteStateOf(agent.id, agent) : undefined
      if (remoteState) updatedAgent.remoteState = remoteState
      else if (isRemoteAgent(agent)) updatedAgent.remoteStateMissing = remoteStateMissing(agent.id, agent)
      const heldSince = wakesHeldSince(agent.id)
      if (heldSince) updatedAgent.messagesHeldSince = heldSince
      const device = activeDeviceOf(agent)
      if (device) updatedAgent.activeDevice = device
      resultAgents.push(mergeAgentWithSession(updatedAgent, sessionStatus, hostId, hostName, hostUrl, false))
    }

    // 5. Process orphan sessions (sessions without matching agents)
    for (const [agentName, sessions] of sessionsByAgentName.entries()) {
      if (!processedAgentNames.has(agentName)) {
        const primarySession = sessions.find(s => {
          const { index } = parseSessionName(s.name)
          return index === 0
        }) || sessions[0]

        // One folder per agent (B023): an orphan in a folder another agent owns is registered without it
        const owner = folderOwner(primarySession.workingDirectory, undefined, [...agents, ...newOrphanAgents])
        if (owner) console.log(`[Agents] Orphan session ${primarySession.name} registered without folder ${primarySession.workingDirectory}: it belongs to ${owner.name}`)
        const folder = owner ? undefined : primarySession.workingDirectory || undefined
        const orphanAgent = createOrphanAgent(primarySession, hostId, hostName, hostUrl, folder)

        orphanAgent.sessions = sessions.map(session => {
          const { index } = parseSessionName(session.name)
          return {
            index,
            status: 'online' as const,
            workingDirectory: owner ? undefined : session.workingDirectory,
            createdAt: session.createdAt,
            lastActive: session.lastActivity,
          }
        }).sort((a, b) => a.index - b.index)

        newOrphanAgents.push(orphanAgent)

        const sessionStatus: AgentSessionStatus = {
          status: 'online',
          tmuxSessionName: primarySession.name,
          workingDirectory: primarySession.workingDirectory,
          lastActivity: primarySession.lastActivity,
          windows: primarySession.windows,
          hostId,
          hostName,
          runtime: 'terminal',
          lastRuntime: 'terminal',
        }

        resultAgents.push({
          ...orphanAgent,
          session: sessionStatus,
          isOrphan: true
        })
      }
    }

    // 6. Save registry updates (orphan agents)
    if (newOrphanAgents.length > 0) {
      // Read again: the sessions linked above were saved after `agents` was loaded
      saveAgents([...loadAgents(), ...newOrphanAgents])
      console.log(`[Agents] Auto-registered ${newOrphanAgents.length} orphan session(s) as agents`)
    }

    if (seenRuntimes.size > 0) recordLastRuntimes(seenRuntimes)

    // 7. Sort: online agents first, then alphabetically by name
    resultAgents.sort((a, b) => {
      if (a.session?.status === 'online' && b.session?.status !== 'online') return -1
      if (a.session?.status !== 'online' && b.session?.status === 'online') return 1
      const nameA = a.name || a.alias || ''
      const nameB = b.name || b.alias || ''
      return nameA.toLowerCase().localeCompare(nameB.toLowerCase())
    })

    return {
      data: {
        // shortcut: experiments.speakingSide is a read-only copy for phone app builds up to 1.0.6; drop once the app reads brain.cerebellum
        agents: resultAgents.map(a => ({ ...a, kind: memberKind(a), platform: memberPlatform(a), ...(cerebellumOf(a) ? { experiments: { speakingSide: cerebellumOf(a) === 'always' ? 'always' : true } } : {}) })),
        stats: { ...agentStats(resultAgents), newlyRegistered: newOrphanAgents.length },
        hostInfo: {
          id: hostId,
          name: hostName,
          url: hostUrl,
          isSelf: true,
        },
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Agents] Failed to fetch agents:', error)
    return operationFailed('fetch agents', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/agents?q=... -- search agents
// ---------------------------------------------------------------------------

export function searchAgentsByQuery(query: string): ServiceResult<{ agents: Agent[] }> {
  const agents = searchAgents(query)
  return { data: { agents }, status: 200 }
}

// ---------------------------------------------------------------------------
// POST /api/agents -- create new agent
// ---------------------------------------------------------------------------

export function createNewAgent(body: CreateAgentRequest, caller?: PolicyParty): ServiceResult<{ agent: Agent }> {
  try {
    // A remote agent needs its tokens written to the vault first: createRemoteAgent (the routes send it there)
    if (body?.deployment?.cloud?.provider === REMOTE_PROVIDER) return invalidRequest('A remote agent is created by createRemoteAgent')
    const badProgram = programProblem(body.program)
    if (badProgram) return invalidField('program', badProgram)
    const copilotProblem = checkCopilotFields(body)
    if (copilotProblem) return invalidRequest(copilotProblem)
    if (body.humanManager !== undefined || body.managerAgentId !== undefined) {
      const parsed = parseManagerPatch({}, { humanManager: body.humanManager, managerAgentId: body.managerAgentId })
      if (!parsed.ok) return invalidRequest(parsed.message)
      body = { ...body, humanManager: parsed.value.humanManager, managerAgentId: parsed.value.managerAgentId }
    }
    // Which account or key the agent uses (#65), set before its first launch
    if (body.credential !== undefined && body.credential !== null) {
      const parsed = parseCredential(body.credential)
      if ('error' in parsed) return invalidRequest(parsed.error)
      body = { ...body, credential: parsed.credential ?? undefined }
    }
    const badType = typeProblem(body.type, body.brain, installedBases())
    if (badType) return invalidRequest(badType)
    // A name is unique across the computers (B061 rule 4); a record for another computer's agent is its own
    const takenOn = !body.hostId || isSelf(body.hostId) ? nameTakenElsewhere(body.name) : null
    if (takenOn) return nameTakenOn(body.name!, takenOn, n => !nameTakenElsewhere(n))
    const party = agentParty({ name: body.name, hostId: body.hostId })
    const refused = governanceCheck('agent.create', party, caller)
      || (grantedNames(null, body.credential).length ? governanceCheck('secret.grant', party, caller) : null)
    if (refused) return policyDeniedResult(refused)
    // "~" is this host's home, never the caller's (B048: a create from another computer)
    if (typeof body.workingDirectory === 'string') body = { ...body, workingDirectory: expandHome(body.workingDirectory.trim()) }
    if (body.createFolder) {
      if (!body.workingDirectory) return invalidField('workingDirectory', 'createFolder needs workingDirectory')
      const made = createAgentFolder(body.workingDirectory, body.name, body.permissions)
      if (!made.ok) return invalidField('workingDirectory', made.error)
      body = { ...body, workingDirectory: made.dir }
    }
    const { createFolder: _cf, permissions: _p, ...record } = body
    const agent = createAgent({ ...record, metadata: withoutAmp(record.metadata) })
    return { data: { agent }, status: 201 }
  } catch (error) {
    console.error('Failed to create agent:', error)
    return invalidRequest((error as Error).message || 'Failed to create agent')
  }
}

type RemoteVault = {
  setSecret: (name: string, value: string) => Promise<void>
  deleteSecret: (name: string) => Promise<unknown>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * F161: a remote agent created with the caller's id, so a restore keeps it (docs/design/remote-agent-given-id.md).
 * Refused when the id is not a UUID; when any record here has it (a soft-deleted one too: its folder and key stay
 * until it is purged); when the mesh directory has it live on another computer; or when this host still keeps a
 * public key for it that is not ampPublicKey. The same id with the same key and no live home elsewhere is a restore.
 */
async function givenIdProblem(rawId: unknown, ampPublicKey: string): Promise<ServiceResult<never> | null> {
  if (typeof rawId !== 'string' || !UUID_RE.test(rawId)) return invalidField('id', 'An agent id is a UUID')
  const id = rawId.toLowerCase()
  if (loadAgents().some(a => a.id.toLowerCase() === id)) {
    return serviceError('already_exists', `Agent id ${id} is already used on this host (a deleted agent keeps its id until it is purged)`, 409, { field: 'id' })
  }
  const { lookupEntity } = await import('@/lib/mesh-directory')
  const { isMyHome } = await import('@/lib/mesh-directory-own')
  const home = lookupEntity('agent', id)?.home
  if (typeof home === 'string' && !isMyHome(getSelfHostId())(home)) {
    return serviceError('already_exists', `Agent id ${id} lives on ${home}. An agent keeps its id on one computer at a time`, 409, { field: 'id' })
  }
  // The directory carries no keys yet: the keys this host kept for the id (agent folder, AMP folder) decide.
  // A missing file is no key; a file that is there but unreadable refuses (fail closed)
  const { getKeysDir } = await import('@/lib/amp-keys')
  for (const file of [path.join(getKeysDir(id), 'public.pem'), path.join(getAgentAMPDir('', id), 'keys', 'public.pem')]) {
    let kept: string | null = null
    try { kept = fs.readFileSync(file, 'utf-8') } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') kept = '' }
    if (kept !== null && !samePublicKey(kept, ampPublicKey)) {
      return serviceError('key_conflict', `Agent id ${id} belongs to another key. Only the agent's own key pair keeps its id`, 409, { field: 'id' })
    }
  }
  return null
}

function samePublicKey(a: string, b: string): boolean {
  try {
    const der = (pem: string) => createPublicKey(pem).export({ type: 'spki', format: 'der' })
    return der(a).equals(der(b))
  } catch { return false }
}

/**
 * POST /api/agents with deployment.cloud.provider 'remote': an agent in another machine.
 *
 * The caller (the machine driver) gives apiUrl, optionally websocketUrl, and ampPublicKey: the agent's Ed25519
 * public key, generated in the agent's machine (the private key never reaches this host). It never names a vault
 * entry. AI Maestro picks the agent's id (or takes the caller's `id`: givenIdProblem), derives the two entry names
 * from it (remoteTokenNames), generates both bearer values and writes them to the vault, creates the record, and registers ampPublicKey for it through
 * registerAgent (services/amp-service.ts), the function POST /api/v1/register runs, as this host's own call: the
 * same checks, and it adopts this registry agent. AMP is unchanged.
 *
 * The answer carries AGENT_TOKEN, AIMAESTRO_HOST_TOKEN and AMP_API_KEY ONCE, for the operator to place on the
 * agent machine. No other route returns them; amp-auth stores only the API key's hash. If any step fails, the
 * record and the vault entries are removed.
 */
export async function createRemoteAgent(
  body: CreateAgentRequest,
  caller?: PolicyParty,
  vault?: RemoteVault
): Promise<ServiceResult<{
  agent: Agent
  remoteTokens: { AGENT_TOKEN: string; AIMAESTRO_HOST_TOKEN: string; AMP_API_KEY: string }
  amp: { address: string }
}>> {
  const cloudIn = (body?.deployment?.cloud || {}) as Record<string, unknown>
  if (cloudIn.provider !== REMOTE_PROVIDER) return invalidRequest(`deployment.cloud.provider must be '${REMOTE_PROVIDER}'`)
  if (cloudIn.tokenSecret !== undefined || cloudIn.hostTokenSecret !== undefined) {
    return invalidRequest('tokenSecret and hostTokenSecret are set by AI Maestro; a caller cannot name a vault entry')
  }
  const badProgram = programProblem(body.program)
  if (badProgram) return invalidField('program', badProgram)
  const keyProblem = ampPublicKeyProblem(cloudIn.ampPublicKey)
  if (keyProblem) return invalidRequest(keyProblem)
  const ampPublicKey = cloudIn.ampPublicKey as string
  const givenId = body.id !== undefined
  if (givenId) {
    const idProblem = await givenIdProblem(body.id, ampPublicKey)
    if (idProblem) return idProblem
  }
  const id = givenId ? (body.id as string).toLowerCase() : uuidv4()
  const checked = validateRemoteDeployment(cloudIn, id)
  if (!checked.ok) return invalidRequest(checked.error)
  // The same checks as any creation, before anything is written
  const { deployment: _d, ...rest } = body
  void _d
  let dry = { ...rest, id, metadata: withoutAmp(rest.metadata) } as CreateAgentRequest
  const copilotProblem = checkCopilotFields(dry)
  if (copilotProblem) return invalidRequest(copilotProblem)
  if (dry.humanManager !== undefined || dry.managerAgentId !== undefined) {
    const parsed = parseManagerPatch({}, { humanManager: dry.humanManager, managerAgentId: dry.managerAgentId })
    if (!parsed.ok) return invalidRequest(parsed.message)
    dry = { ...dry, humanManager: parsed.value.humanManager, managerAgentId: parsed.value.managerAgentId }
  }
  const badType = typeProblem(dry.type, dry.brain, installedBases())
  if (badType) return invalidRequest(badType)
  // A name is unique across the computers (B061 rule 4)
  const takenOn = nameTakenElsewhere(body.name)
  if (takenOn) return nameTakenOn(body.name!, takenOn, n => !nameTakenElsewhere(n))
  const party = agentParty({ name: body.name, hostId: body.hostId })
  // Creating it writes two vault entries: the same gate as naming one (lib/agent-credential.ts)
  const refused = governanceCheck('agent.create', party, caller) || governanceCheck('secret.grant', party, caller)
  if (refused) return policyDeniedResult(refused)
  if (body.credential !== undefined && body.credential !== null) return invalidRequest('A remote agent keeps its own credentials in its machine')

  const v: RemoteVault = vault ?? (await import('@/lib/secret-vault.mjs'))
  const names = remoteTokenNames(id)
  const agentToken = newRemoteToken()
  const hostToken = newRemoteToken()
  let created = false
  const undo = async () => {
    if (created) { try { deleteAgent(id, true) } catch { /* the record stays; the error below says why */ } }
    for (const n of [names.tokenSecret, names.hostTokenSecret]) await v.deleteSecret(n).catch(() => {})
  }
  try {
    await v.setSecret(names.tokenSecret, agentToken)
    await v.setSecret(names.hostTokenSecret, hostToken)
  } catch (err) {
    await undo()
    return operationFailed('store the remote agent tokens in the vault', (err as Error).message)
  }
  let agent: Agent
  try {
    agent = createAgent({ ...dry, deployment: { type: 'cloud', cloud: { ...checked.cloud } } })
    created = true
    // A purge does not revoke AMP API keys: one left for this id would act as the restored agent
    if (givenId) (await import('@/lib/amp-auth')).revokeAllKeysForAgent(id)
  } catch (error) {
    await undo()
    return invalidRequest((error as Error).message || 'Failed to create agent')
  }
  // Its AMP identity: the key made in its machine, through the same function and checks as POST /api/v1/register
  try {
    const { registerAgent } = await import('@/services/amp-service')
    const { getOrganization } = await import('@/lib/hosts-config-server.mjs')
    const reg = await registerAgent({
      tenant: getOrganization() || '',
      name: agent.name,
      public_key: ampPublicKey,
      key_algorithm: 'Ed25519',
      ...(agent.program ? { program: agent.program } : {}),
    }, null)
    const d = reg.data as { api_key?: string; address?: string; error?: string; message?: string }
    if (reg.status >= 300 || !d?.api_key) {
      await undo()
      return { data: { error: (d?.error || 'operation_failed') as any, message: `AMP registration refused: ${d?.message || reg.status}` }, status: reg.status >= 300 ? reg.status : 500 }
    }
    return {
      data: {
        agent: getAgent(id) || agent,
        remoteTokens: { AGENT_TOKEN: agentToken, AIMAESTRO_HOST_TOKEN: hostToken, AMP_API_KEY: d.api_key },
        amp: { address: d.address || '' },
      },
      status: 201,
    }
  } catch (error) {
    await undo()
    return operationFailed('register the remote agent with AMP', (error as Error).message)
  }
}

/**
 * The platform takes a remote agent out of service before it suspends the agent's machine (F158): its stored state
 * becomes 'stopped', so it reads hibernated at once, with Wake. Nothing on the machine is touched or called; a wake
 * puts it back in service.
 */
export function deregisterRemoteAgent(id: string): ServiceResult<{ agentId: string; status: 'stopped' }> {
  const agent = getAgent(id)
  if (!agent) return notFound('Agent', id)
  if (!isRemoteAgent(agent)) return invalidRequest('Only a remote agent can be deregistered')
  setRemoteCloudStatus(agent.id, 'stopped')
  return { data: { agentId: agent.id, status: 'stopped' }, status: 200 }
}

// ---------------------------------------------------------------------------
// POST /api/agents/[id]/rotate-tokens -- new tokens for a remote agent (F154)
// ---------------------------------------------------------------------------

type RotationVault = RemoteVault & { getSecret: (name: string) => Promise<string | null> }

// One rotation step at a time per agent: a rotation and the heartbeat that ends one never interleave
const rotationLocks = new Map<string, Promise<unknown>>()
function withRotationLock<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
  const prev = rotationLocks.get(agentId) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  const tail = run.catch(() => {})
  rotationLocks.set(agentId, tail)
  tail.then(() => { if (rotationLocks.get(agentId) === tail) rotationLocks.delete(agentId) })
  return run
}

/**
 * New tokens for a remote agent, given ONCE (as create gives them), without re-creating it. The agent keeps working
 * with the tokens it has: until it heartbeats with the new host token (whoever runs its machine placed both new
 * tokens and restarted it), or until the deadline, this host presents the old agent token and accepts the old host
 * token too. Then the old ones are deleted (finishRemoteRotation). A second rotation before the agent picked up the
 * first replaces the new tokens and keeps the old ones, which are still the agent's. `hours: 0` is a rotation after
 * a leak: the old tokens stop at once, and the agent works again when it has the new ones.
 */
export function rotateRemoteTokens(
  id: string, body: { hours?: unknown } | null | undefined, caller?: PolicyParty, vault?: RotationVault, now = Date.now()
): Promise<ServiceResult<{ remoteTokens: { AGENT_TOKEN: string; AIMAESTRO_HOST_TOKEN: string }; until: string }>> {
  const agent = getAgent(id)
  if (!agent) return Promise.resolve(notFound('Agent', id))
  if (!isRemoteAgent(agent)) return Promise.resolve(invalidRequest('Only a remote agent has tokens to rotate'))
  const refused = governanceCheck('secret.grant', agentParty(agent), caller)
  if (refused) return Promise.resolve(policyDeniedResult(refused))
  const hours = body?.hours === undefined ? ROTATION_DEFAULT_HOURS : Number(body.hours)
  if (!Number.isInteger(hours) || hours < 0 || hours > ROTATION_MAX_HOURS) return Promise.resolve(invalidField('hours', `a whole number of hours from 0 to ${ROTATION_MAX_HOURS}`))
  return withRotationLock(agent.id, () => rotateLocked(agent.id, hours, vault, now))
}

async function rotateLocked(
  agentId: string, hours: number, vault: RotationVault | undefined, now: number
): Promise<ServiceResult<{ remoteTokens: { AGENT_TOKEN: string; AIMAESTRO_HOST_TOKEN: string }; until: string }>> {
  const agent = getAgent(agentId)
  if (!agent || !isRemoteAgent(agent)) return notFound('Agent', agentId)
  const v: RotationVault = vault ?? (await import('@/lib/secret-vault.mjs'))
  const names = remoteTokenNames(agent.id)
  const old = previousTokenNames(agent.id)
  const [token, hostToken] = await Promise.all([v.getSecret(names.tokenSecret), v.getSecret(names.hostTokenSecret)])
  if (!token || !hostToken) return operationFailed('rotate the remote agent tokens', 'the vault has no current tokens for this agent')
  // A pending rotation keeps the old tokens: they are still the agent's. One past its deadline is over
  const keepOld = !!pendingRotation(agent) && hours > 0
  const agentToken = newRemoteToken()
  const newHostToken = newRemoteToken()
  const until = new Date(now + hours * 3_600_000).toISOString()
  try {
    if (hours === 0) {
      setRemoteRotation(agent.id, null)
      for (const n of [old.tokenSecret, old.hostTokenSecret]) await v.deleteSecret(n).catch(() => {})
    } else {
      if (!keepOld) {
        await v.setSecret(old.tokenSecret, token)
        await v.setSecret(old.hostTokenSecret, hostToken)
      }
      // The record before the new values: from here the host presents the old token
      setRemoteRotation(agent.id, { since: new Date(now).toISOString(), until })
    }
    await v.setSecret(names.hostTokenSecret, newHostToken)
    await v.setSecret(names.tokenSecret, agentToken)
  } catch (err) {
    // Never half a pair: the values in force before this call come back
    await v.setSecret(names.tokenSecret, token).catch(() => {})
    await v.setSecret(names.hostTokenSecret, hostToken).catch(() => {})
    if (!keepOld) {
      setRemoteRotation(agent.id, null)
      for (const n of [old.tokenSecret, old.hostTokenSecret]) await v.deleteSecret(n).catch(() => {})
    }
    return operationFailed('rotate the remote agent tokens', (err as Error).message)
  }
  console.log(`[Remote agent] tokens of ${agent.name || agent.id} rotated; ${hours ? `the old ones work until ${until} or until the agent uses the new ones` : 'the old ones stopped now'}`)
  return { data: { remoteTokens: { AGENT_TOKEN: agentToken, AIMAESTRO_HOST_TOKEN: newHostToken }, until }, status: 200, headers: { 'Cache-Control': 'no-store' } }
}

/** A rotation ends (the agent uses its new tokens, or the deadline passed): its old tokens and record go (F154) */
export function finishRemoteRotation(agentId: string, since: string, vault?: RemoteVault): Promise<void> {
  return withRotationLock(agentId, async () => {
    const agent = getAgent(agentId)
    const rotation = (agent?.deployment?.cloud as { rotation?: { since?: string } } | undefined)?.rotation
    // Only the rotation the caller saw: a newer one started since then is not ended by an older heartbeat
    if (!agent || !rotation || rotation.since !== since) return
    setRemoteRotation(agent.id, null)
    const v: RemoteVault = vault ?? (await import('@/lib/secret-vault.mjs'))
    const old = previousTokenNames(agent.id)
    for (const n of [old.tokenSecret, old.hostTokenSecret]) await v.deleteSecret(n).catch(() => {})
    console.log(`[Remote agent] ${agent.name || agent.id}: the rotation ended; the old tokens are deleted`)
  })
}

// ---------------------------------------------------------------------------
// GET /api/agents/[id] -- get agent by ID
// ---------------------------------------------------------------------------

export function getAgentById(id: string): ServiceResult<{ agent: Agent }> {
  try {
    const agent = getAgent(id)
    if (!agent) {
      return notFound('Agent', id)
    }
    return { data: { agent }, status: 200 }
  } catch (error) {
    console.error('Failed to get agent:', error)
    return operationFailed('get agent', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// PATCH /api/agents/[id] -- update agent
// ---------------------------------------------------------------------------

/** An agent's title, as shown after its name: "George (AI Maestro product owner)" */
export const AGENT_TITLE_MAX = 80

export function updateAgentById(id: string, body: UpdateAgentRequest, caller?: PolicyParty): ServiceResult<{ agent: Agent }> {
  try {
    // Check if agent exists and is not soft-deleted
    const existing = getAgent(id, true) // include deleted to distinguish 404 vs 410
    if (!existing) {
      return notFound('Agent', id)
    }
    if (existing.deletedAt) {
      return gone('Agent')
    }

    // Where an agent lives is not an edit: requests for the agent are sent to that address
    const { hostId: _hostId, hostUrl: _hostUrl, hostName: _hostName, ...edits } = body as UpdateAgentRequest & Record<'hostId' | 'hostUrl' | 'hostName', unknown>
    // Nor who it is: registration and the address routes write the AMP record and the addresses
    for (const key of ['tools', 'ampRegistered', 'ampIdentity']) delete (edits as Record<string, unknown>)[key]
    body = { ...edits, metadata: withoutAmp(edits.metadata) }

    // The same value again is not a change: an old record can still be edited, and the launch checks it anyway
    const badProgram = body.program !== existing.program ? programProblem(body.program) : null
    if (badProgram) return invalidField('program', badProgram)
    const copilotProblem = checkCopilotFields(body)
    if (copilotProblem) return invalidRequest(copilotProblem)
    if (raisesMode(existing.permissionMode, body.permissionMode)) {
      const refused = governanceCheck('agent.mode', agentParty(existing), caller)
      if (refused) return policyDeniedResult(refused)
    }

    // A title is shown in notifications on a phone: plain text, one line, kept short
    if (body.title !== undefined && body.title !== null) {
      if (typeof body.title !== 'string' || body.title.trim().length > AGENT_TITLE_MAX || /[\u0000-\u001f\u007f]/.test(body.title)) {
        return invalidRequest(`title must be text of at most ${AGENT_TITLE_MAX} characters, on one line`)
      }
      body = { ...body, title: body.title.trim() }
    }

    if (body.voice !== undefined && body.voice !== null) {
      const { engine, voiceId, localVoiceId, hearingLanguage, ...other } = body.voice as AgentVoice
      if (!AGENT_VOICE_ENGINES.includes(engine)) return invalidRequest(`voice.engine must be one of: ${AGENT_VOICE_ENGINES.join(', ')}`)
      if (voiceId !== undefined && (typeof voiceId !== 'string' || !/^[\w.-]{1,80}$/.test(voiceId))) {
        return invalidRequest('voice.voiceId must be letters, digits, dots, dashes or underscores, at most 80')
      }
      if (localVoiceId !== undefined && (typeof localVoiceId !== 'string' || !/^[\w.-]{1,80}$/.test(localVoiceId))) {
        return invalidRequest('voice.localVoiceId must be letters, digits, dots, dashes or underscores, at most 80')
      }
      if (hearingLanguage !== undefined && (typeof hearingLanguage !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(hearingLanguage))) {
        return invalidRequest('voice.hearingLanguage must be a language code such as en, es or pt-BR')
      }
      if (Object.keys(other).length) return invalidRequest('voice has only engine, voiceId, localVoiceId and hearingLanguage: a key belongs to the host')
    }

    // Which account or key the agent uses (#65): names of vault entries only, never a value
    if (body.credential !== undefined) {
      const parsed = parseCredential(body.credential)
      if ('error' in parsed) return invalidRequest(parsed.error)
      body = { ...body, credential: parsed.credential }
      // Giving the agent a name it could not use before (its credential or a fallback) is `secret.grant`
      if (grantedNames(existing.credential, parsed.credential).length) {
        const refused = governanceCheck('secret.grant', agentParty(existing), caller)
        if (refused) return policyDeniedResult(refused)
      }
    }

    const wakeOnMessage = (body.preferences as { wakeOnMessage?: unknown } | undefined)?.wakeOnMessage
    if (wakeOnMessage !== undefined && typeof wakeOnMessage !== 'boolean') return invalidRequest('preferences.wakeOnMessage must be true or false')
    const idleHours = (body.preferences as { hibernateAfterIdleHours?: unknown } | undefined)?.hibernateAfterIdleHours
    if (!(idleHours === undefined || idleHours === null || idleHours === 0 || (Number.isInteger(idleHours) && (idleHours as number) >= 1 && (idleHours as number) <= 168))) return invalidRequest('preferences.hibernateAfterIdleHours must be a whole number of hours from 1 to 168, or 0 for never')

    const installed = installedBases()
    const badType = typeProblem(body.type, undefined, installed)
    if (badType) return invalidRequest(badType)
    if (body.brain !== undefined && body.brain !== null) {
      const { cerebellum, ...other } = body.brain as { cerebellum?: unknown }
      if (typeof body.brain !== 'object' || Array.isArray(body.brain)) return invalidRequest('brain must be an object')
      if (cerebellum !== undefined && !(CEREBELLUM_WARMTH as unknown[]).includes(cerebellum)) return invalidRequest("brain.cerebellum must be 'when-used' or 'always'")
      if (Object.keys(other).length) return invalidRequest('brain has only cerebellum')
      if ((body.type !== undefined ? (installed[body.type as string] ?? body.type) : existing?.type) !== 'jarvis') return invalidRequest('brain parts need a Jarvis type')
    }

    if (body.devicePeople !== undefined && body.devicePeople !== null) {
      const map = body.devicePeople as unknown
      if (typeof map !== 'object' || Array.isArray(map)) return invalidRequest('devicePeople must be an object of device key to { personId, name }')
      const entries = Object.entries(map as Record<string, unknown>)
      if (entries.length > 50) return invalidRequest('devicePeople has at most 50 devices')
      for (const [key, person] of entries) {
        if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) return invalidRequest('devicePeople keys are device keys')
        const p = person as { personId?: unknown; name?: unknown }
        if (!p || typeof p !== 'object' || typeof p.personId !== 'string' || !/^[\w-]{1,80}$/.test(p.personId)) return invalidRequest('devicePeople needs a personId for each device')
        if (typeof p.name !== 'string' || !p.name.trim() || p.name.length > 80) return invalidRequest('devicePeople needs a name of at most 80 characters for each device')
        if (Object.keys(p).some((k) => k !== 'personId' && k !== 'name')) return invalidRequest('devicePeople entries have only personId and name')
      }
    }

    // A change to the manager is checked: a person and/or an agent, never itself, never a loop among the
    // agents this host knows, and never none at all. Any other update leaves the manager fields alone.
    if (body.humanManager !== undefined || body.managerAgentId !== undefined) {
      const parsed = parseManagerPatch(existing, body, id)
      if (!parsed.ok) return invalidRequest(parsed.message)
      if (parsed.value.managerAgentId && parsed.value.managerAgentId !== existing.managerAgentId) {
        const byId = new Map(loadAgents().map(a => [a.id.toLowerCase(), a]))
        if (wouldLoop(id.toLowerCase(), parsed.value.managerAgentId, i => byId.get(i)?.managerAgentId?.toLowerCase())) {
          return invalidRequest('That would make a loop of managers')
        }
      }
      // undefined (not null) clears a field: the registry drops it from the JSON
      body = { ...body, humanManager: parsed.value.humanManager, managerAgentId: parsed.value.managerAgentId }
    }

    // The mode and its switch time decide what may resume a conversation: only the mode switch sets them
    // The same goes for who a member is: registration and approval set those
    // MCP servers go through /api/agents/<id>/mcp only, which checks owners and grants
    const { runtimeMode: _mode, runtimeSwitchedAt: _switched, lastRuntime: _last, registrationStatus: _status, kind: _kind, deviceNetworks: _networks, mcp: _mcp, mcpApplied: _applied, ...patch } = body as UpdateAgentRequest & { mcp?: unknown; mcpApplied?: unknown }
    // updateAgent renames from name, or from the older alias field
    const newName = typeof patch.name === 'string' ? patch.name : typeof patch.alias === 'string' ? patch.alias : undefined
    if (newName && newName.toLowerCase() !== (existing.name || existing.alias || '').toLowerCase()) {
      const takenOn = nameTakenElsewhere(newName, id)
      if (takenOn) return nameTakenOn(newName, takenOn, n => !nameTakenElsewhere(n))
    }
    const agent = updateAgent(id, patch)
    if (!agent) {
      return notFound('Agent', id)
    }

    return { data: { agent }, status: 200 }
  } catch (error) {
    console.error('Failed to update agent:', error)
    return invalidRequest((error as Error).message || 'Failed to update agent')
  }
}

// ---------------------------------------------------------------------------
// DELETE /api/agents/[id] -- delete agent (soft or hard)
// ---------------------------------------------------------------------------

/**
 * Stop and unload an agent's in-memory Agent (lib/agent.ts: its subconscious and database) once it is gone from
 * this host: deleted or moved. Loaded lazily: lib/agent opens CozoDB.
 */
export async function unloadAgent(id: string): Promise<void> {
  try {
    const { agentRegistry } = await import('@/lib/agent')
    await agentRegistry.shutdownAgent(id)
  } catch (err) {
    console.warn(`[Agent] ${id} could not be unloaded: ${(err as Error).message}`)
  }
}

/**
 * What every delete ends (AMP 22.5.5): the agent's API keys, and its identity key while no other agent of this host
 * uses it. Not in deleteAgent(): a container recreate goes through that and keeps its key.
 */
export async function endAgentCredentials(agent: Agent): Promise<void> {
  try {
    (await import('@/lib/amp-auth')).revokeAllKeysForAgent(agent.id)
    const keyOf = (a: Agent) => a.ampIdentity?.fingerprint || (a.metadata?.amp as { fingerprint?: string } | undefined)?.fingerprint
    const fingerprint = keyOf(agent)
    if (!fingerprint || loadAgents().some(a => a.id !== agent.id && !a.deletedAt && keyOf(a) === fingerprint)) return
    const address = (agent.metadata?.amp as { address?: string } | undefined)?.address || agent.ampIdentity?.ampAddress || ''
    ;(await import('@/lib/amp-revocation')).revokeFingerprint(fingerprint, address, 'agent_deregistered', null, new Date().toISOString())
  } catch (err) {
    console.error(`[Delete] the keys of ${agent.id} were not ended: ${(err as Error).message}`)
  }
}

/** GET /api/agents/deleted */
export function listDeletedAgents(): ServiceResult<{ agents: ReturnType<typeof listRestorableAgents> }> {
  return { data: { agents: listRestorableAgents() }, status: 200 }
}

/** POST /api/agents/[id]/restore: the same agent with its mail (AMP 22.5.5). No API key comes back. */
export async function restoreAgentById(id: string): Promise<ServiceResult<{ agent: Agent; mail: boolean }>> {
  const deleted = listRestorableAgents().find(a => a.id === id)
  if (!deleted) {
    const agent = getAgent(id, true)
    if (!agent) return notFound('Agent', id)
    return agent.deletedAt ? gone('Agent') : invalidState('This agent is not deleted')
  }
  let agent: Agent
  try {
    agent = restoreAgent(id)
  } catch (err) {
    return serviceError('invalid_state', (err as Error).message, 409)
  }
  const { endDeregistration } = await import('@/lib/amp-revocation')
  endDeregistration(agent.ampIdentity?.fingerprint || (agent.metadata?.amp as { fingerprint?: string } | undefined)?.fingerprint)
  return { data: { agent, mail: deleted.mail }, status: 200 }
}

export async function deleteAgentById(id: string, hard: boolean, caller?: PolicyParty): Promise<ServiceResult<{ success: boolean; hard: boolean }>> {
  try {
    const agent = getAgent(id, true) // include deleted to distinguish 404 vs 410
    if (!agent) {
      return notFound('Agent', id)
    }
    if (agent.deletedAt && !hard) {
      return gone('Agent')
    }
    const refused = governanceCheck('agent.delete', agentParty(agent), caller)
    if (refused) return policyDeniedResult(refused)

    // ─── Cloud (containerized) agents: tear down the docker container ────────
    // Fixes issue #84 — without this, hard-delete clears the registry + AMP
    // keystore but leaves `aim-<name>` running, which both leaks resources and
    // blocks recreate-with-same-name (the `aim-<name>` slot stays occupied).
    // Mirrors hibernateAgent's cloud branch shape (line ~1804). A soft delete
    // stops the container and keeps it: the agent can be restored.
    // A remote agent's machine is not this host's to remove: a delete stops its program and session, best effort
    if (isRemoteAgent(agent)) {
      try {
        await remoteClientFor(agent).hibernate()
      } catch (err) {
        console.warn(`[Delete] remote agent ${agent.name} could not be stopped: ${(err as Error).message}`)
      }
      // Its two tokens go with it, unless it can be restored
      if (hard) try {
        const vault = await import('@/lib/secret-vault.mjs')
        const names = remoteTokenNames(agent.id)
        const old = previousTokenNames(agent.id)
        // With the old ones of a rotation the agent never picked up (a missing entry is not an error)
        for (const n of [names.tokenSecret, names.hostTokenSecret, old.tokenSecret, old.hostTokenSecret]) {
          await vault.deleteSecret(n).catch((err: Error) => console.warn(`[Delete] vault entry ${n} not removed: ${err.message}`))
        }
      } catch (err) {
        console.warn(`[Delete] remote agent ${agent.name}: tokens not removed: ${(err as Error).message}`)
      }
    }

    if (agent.deployment?.type === 'cloud' && agent.deployment.cloud?.provider === 'local-container') {
      const containerName = agent.deployment.cloud.containerName
      if (containerName) {
        const status = await inspectContainerStatus(containerName)
        if (status === 'running' || status === 'paused') {
          await stopContainer(containerName).catch(err =>
            console.warn(`[Delete] stop ${containerName} failed: ${(err as Error).message}`)
          )
        }
        // Skip rm when container doesn't exist or daemon is unreachable. Other
        // states ('stopped', 'created') still need rm to free the name slot for
        // recreate-with-same-name. Failures are non-fatal so registry/keystore
        // cleanup proceeds — the operator already chose to nuke the agent.
        if (hard && status !== 'missing' && status !== 'docker_down') {
          await removeContainer(containerName).catch(err =>
            console.warn(`[Delete] rm ${containerName} failed: ${(err as Error).message}`)
          )
        }
      }
    }

    const deletedBefore = !!agent.deletedAt // deleteAgent marks this same object
    const success = deleteAgent(id, hard)
    if (!success) {
      return notFound('Agent', id)
    }
    if (!deletedBefore) await endAgentCredentials(agent)
    await unloadAgent(id)
    // A hard-deleted agent's host-wide schedules have no owner and no route left to remove them
    if (hard) {
      try { (await import('@/lib/schedule-registry')).deleteSchedulesByAgent(id) } catch (err) { console.warn(`[Delete] schedules of ${id} not removed: ${(err as Error).message}`) }
    }

    return { data: { success: true, hard }, status: 200 }
  } catch (error) {
    console.error('Failed to delete agent:', error)
    return operationFailed('delete agent', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// POST /api/agents/register -- register agent from session or cloud
// ---------------------------------------------------------------------------

/** The id becomes a file name beside registry.json */
const registrableId = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && id.toLowerCase() !== 'registry'

export function registerAgent(body: RegisterAgentParams): ServiceResult<{
  success: boolean
  message: string
  agentId: string
  agent: any
  registryAgent: { id: string; name: string } | null
}> {
  try {
    let agentId: string
    let agentConfig: any
    let registryAgent: Agent | null = null

    if (body.sessionName && !body.id) {
      // WorkTree format - create agent from session name
      const { sessionName, workingDirectory } = body

      if (!sessionName) {
        return missingField('sessionName')
      }

      agentId = sessionName.replace(/[^a-zA-Z0-9_-]/g, '-')
      if (!registrableId(agentId)) return invalidField('sessionName', 'sessionName cannot be used')

      agentConfig = {
        id: agentId,
        sessionName,
        workingDirectory,
        createdAt: Date.now(),
      }

      // Check if agent already exists in registry by session name
      const existingAgent = getAgentBySession(sessionName)
      if (existingAgent) {
        linkSession(existingAgent.id, sessionName, workingDirectory)
        registryAgent = existingAgent
      } else {
        const parts = sessionName.split('-')
        const shortName = parts[parts.length - 1] || sessionName
        const tags = parts.slice(0, -1).map((t: string) => t.toLowerCase())

        try {
          registryAgent = createAgent({
            name: sessionName,
            label: shortName !== sessionName ? shortName : undefined,
            program: 'claude-code',
            model: 'sonnet', // the alias: a full model id stops working when that model is retired
            taskDescription: `Agent for ${sessionName}`,
            tags,
            owner: os.userInfo().username,
            createSession: true,
            workingDirectory
          })
        } catch (createError) {
          console.warn(`[Register] Could not create registry entry for ${sessionName}:`, createError)
        }
      }
    } else {
      // Full agent config format (cloud agents)
      if (!body.id || !body.deployment?.cloud?.websocketUrl) {
        return missingField('id and websocketUrl')
      }
      if (!registrableId(body.id)) return invalidField('id', 'id must be 1-128 letters, digits, "_" or "-"')

      agentId = body.id
      agentConfig = body
    }

    // Ensure agents directory exists
    const agentsDir = path.join(os.homedir(), '.aimaestro', 'agents')
    if (!fs.existsSync(agentsDir)) {
      fs.mkdirSync(agentsDir, { recursive: true })
    }

    // Save agent configuration to individual file
    const agentFilePath = path.join(agentsDir, `${agentId}.json`)
    fs.writeFileSync(agentFilePath, JSON.stringify(agentConfig, null, 2), 'utf8')

    return {
      data: {
        success: true,
        message: `Agent ${agentId} registered successfully`,
        agentId,
        agent: agentConfig,
        registryAgent: registryAgent ? { id: registryAgent.id, name: registryAgent.name || registryAgent.alias || '' } : null,
      },
      status: 200,
    }
  } catch (error) {
    console.error('Failed to register agent:', error)
    return operationFailed('register agent', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/agents/by-name/[name] -- agent lookup by name (rich resolution)
// ---------------------------------------------------------------------------

export function lookupAgentByName(name: string): ServiceResult<{
  exists: boolean
  agent?: {
    id: string
    name: string
    hostId: string
    ampRegistered?: boolean
  }
}> {
  try {
    const decodedName = decodeURIComponent(name)
    const selfHostId = getSelfHostId()

    const resolved = resolveAgentIdentifier(decodedName)

    if (!resolved?.agentId) {
      return { data: { exists: false }, status: 200 }
    }

    // Other hosts ask here before forwarding: a pending registration is not a member they can reach
    const agent = getAgent(resolved.agentId)
    if (!agent || agent.registrationStatus === 'pending') {
      return { data: { exists: false }, status: 200 }
    }

    return {
      data: {
        exists: true,
        agent: {
          id: agent.id,
          name: agent.name || agent.alias || '',
          hostId: agent.hostId || selfHostId,
          ampRegistered: agent.ampRegistered,
        },
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Agent Lookup] Error:', error)
    return operationFailed('lookup agent', error instanceof Error ? error.message : 'Internal server error')
  }
}

// ---------------------------------------------------------------------------
// GET /api/agents/unified -- unified agents across all hosts
// ---------------------------------------------------------------------------

export async function getUnifiedAgents(params: UnifiedAgentsParams): Promise<ServiceResult<{
  agents: UnifiedAgentResult[]
  stats: AgentStats
  hosts: Array<{
    host: { id: string; name: string; url: string; isSelf: boolean }
    success: boolean
    agentCount: number
    error?: string
  }>
  selfHost: { id: string; name: string; url: string }
  totalHosts: number
  successfulHosts: number
}>> {
  const { query, includeOffline = true, timeout = 3000 } = params
  const hosts = getHosts()
  const selfHost = getSelfHost()

  // Fetch agents from all hosts in parallel
  const fetchPromises: Promise<HostFetchResult>[] = hosts.map(async (host) => {
    // A host connected over /mesh has already sent its agents (a search still asks it)
    const copy = !query && !isSelf(host.id) ? peerAgents.get(host.id) : undefined
    if (copy?.connected) {
      const agents = Object.values(copy.items) as Agent[]
      return { host, success: true, agents, stats: agentStats(agents) }
    }

    // Skip hosts with open circuit breaker (cooldown not yet expired)
    if (!isSelf(host.id) && isCircuitOpen(host.id)) {
      const state = circuitStates.get(host.id)
      const retryInSec = state ? Math.max(0, Math.round((state.openUntil - Date.now()) / 1000)) : 0
      return {
        host,
        success: false,
        agents: [],
        stats: null,
        error: `Circuit breaker open — retry in ${retryInSec}s`,
      }
    }

    // This host reads its own agents directly. Over HTTP it would call its own Tailscale or LAN address, which the
    // access token (F058) guards, and its own agents vanished from the list (the phone app's list) once a token was set
    if (isSelf(host.id)) {
      const own = query ? searchAgentsByQuery(query) : await listAgents()
      const data = own.data as HostAgentResponse | undefined
      if (own.status >= 400 || !data || !Array.isArray(data.agents)) return { host, success: false, agents: [], stats: null, error: `could not list this host's agents (${own.status})` }
      return { host, success: true, agents: data.agents || [], stats: data.stats || null }
    }

    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), timeout)

      let url = `${host.url}/api/agents`
      if (query) {
        url += `?q=${encodeURIComponent(query)}`
      }

      const response = await fetch(url, {
        signal: controller.signal,
        // the peer's access token (F058), sent only over an address that can carry it
        headers: { 'Accept': 'application/json', ...hostAuthHeaders(host, url) },
      })

      clearTimeout(timeoutId)

      if (!response.ok) {
        recordHostFailure(host)
        return {
          host,
          success: false,
          agents: [],
          stats: null,
          error: `HTTP ${response.status}: ${response.statusText}`,
        }
      }

      const data: HostAgentResponse = await response.json()
      recordHostSuccess(host.id)
      if (!isSelf(host.id)) {
        updateHostRaw(host.id, { lastSyncSuccess: new Date().toISOString() })
      }
      return {
        host,
        success: true,
        agents: data.agents || [],
        stats: data.stats || null,
      }
    } catch (error) {
      const errorMessage = error instanceof Error
        ? error.name === 'AbortError' ? 'Request timeout' : error.message
        : 'Unknown error'
      recordHostFailure(host)
      if (!isSelf(host.id)) {
        updateHostRaw(host.id, { lastSyncError: errorMessage })
      }
      return {
        host,
        success: false,
        agents: [],
        stats: null,
        error: errorMessage,
      }
    }
  })

  const results = await Promise.all(fetchPromises)

  // Aggregate agents with host context
  const unifiedAgents: UnifiedAgentResult[] = []
  const aggregatedStats: AgentStats = {
    total: 0,
    online: 0,
    offline: 0,
    orphans: 0,
    newlyRegistered: 0,
  }

  const hostResults: Array<{
    host: { id: string; name: string; url: string; isSelf: boolean }
    success: boolean
    agentCount: number
    error?: string
  }> = []

  for (const result of results) {
    hostResults.push({
      host: {
        id: result.host.id,
        name: result.host.name || result.host.id,
        url: result.host.url,
        isSelf: isSelf(result.host.id),
      },
      success: result.success,
      agentCount: result.agents.length,
      error: result.error,
    })

    if (!result.success && !includeOffline) {
      continue
    }

    for (const agent of result.agents) {
      const agentName = agent.name || agent.alias || agent.id
      const qualifiedName = `${agentName}@${result.host.id}`

      unifiedAgents.push({
        agent: {
          ...agent,
          hostId: result.host.id,
          hostName: result.host.name || result.host.id,
          hostUrl: result.host.url,
        },
        sourceHost: {
          id: result.host.id,
          name: result.host.name || result.host.id,
          url: result.host.url,
        },
        qualifiedName,
      })
    }

    if (result.stats) {
      aggregatedStats.total += result.stats.total
      aggregatedStats.online += result.stats.online
      aggregatedStats.offline += result.stats.offline
      aggregatedStats.orphans += result.stats.orphans
      aggregatedStats.newlyRegistered += result.stats.newlyRegistered
    }
  }

  // Sort agents: online first, then by name
  unifiedAgents.sort((a, b) => {
    const aOnline = a.agent.status === 'active' ? 1 : 0
    const bOnline = b.agent.status === 'active' ? 1 : 0
    if (aOnline !== bOnline) return bOnline - aOnline
    return a.qualifiedName.localeCompare(b.qualifiedName)
  })

  return {
    data: {
      agents: unifiedAgents,
      stats: aggregatedStats,
      hosts: hostResults,
      selfHost: {
        id: selfHost.id,
        name: selfHost.name,
        url: selfHost.url,
      },
      totalHosts: hosts.length,
      successfulHosts: results.filter(r => r.success).length,
    },
    status: 200,
  }
}

// ---------------------------------------------------------------------------
// GET /api/agents/[id]/session -- get session status
// ---------------------------------------------------------------------------

export async function getAgentSessionStatus(agentId: string): Promise<ServiceResult<{
  success: boolean
  agentId: string
  sessionName?: string
  hasSession: boolean
  exists: boolean
  idle: boolean
  lastActivity?: number | null
  timeSinceActivity?: number | null
  idleThreshold: number
}>> {
  try {
    const agent = getAgent(agentId)
    if (!agent) {
      return notFound('Agent', agentId)
    }

    const sessionName = agent.name || agent.alias
    if (!sessionName) {
      return {
        data: {
          success: true,
          agentId,
          hasSession: false,
          exists: false,
          idle: false,
          idleThreshold: IDLE_THRESHOLD_MS,
        },
        status: 200,
      }
    }

    const runtime = getRuntime()
    const exists = await runtime.sessionExists(sessionName)
    const lastActivity = sessionActivity.get(sessionName) || null
    const timeSinceActivity = lastActivity ? Date.now() - lastActivity : null
    const idle = isSessionIdle(sessionName)

    return {
      data: {
        success: true,
        agentId,
        sessionName,
        hasSession: true,
        exists,
        idle,
        lastActivity,
        timeSinceActivity,
        idleThreshold: IDLE_THRESHOLD_MS,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Agent Session] Error:', error)
    return operationFailed('get session status', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// POST /api/agents/[id]/session -- link session to agent
// ---------------------------------------------------------------------------

export function linkAgentSession(agentId: string, params: LinkSessionParams): ServiceResult<{ success: boolean }> {
  try {
    const { sessionName, workingDirectory } = params

    if (!sessionName) {
      return missingField('sessionName')
    }

    const success = linkSession(agentId, sessionName, workingDirectory)
    if (!success) {
      return notFound('Agent', agentId)
    }

    return { data: { success: true }, status: 200 }
  } catch (error) {
    console.error('Failed to link session:', error)
    return invalidRequest((error as Error).message || 'Failed to link session')
  }
}

// ---------------------------------------------------------------------------
// PATCH /api/agents/[id]/session -- send command to agent's session
// ---------------------------------------------------------------------------

export async function sendAgentSessionCommand(
  agentId: string,
  params: AgentSessionCommandParams
): Promise<ServiceResult<{
  success: boolean
  agentId?: string
  sessionName?: string
  commandSent?: string
  method?: string
  wasIdle?: boolean
  idle?: boolean
  timeSinceActivity?: number
  idleThreshold?: number
}>> {
  try {
    const { command, requireIdle = true, addNewline = true } = params

    if (!command || typeof command !== 'string') {
      return missingField('command')
    }

    const agent = getAgent(agentId)
    if (!agent) {
      return notFound('Agent', agentId)
    }

    const sessionName = agent.name || agent.alias
    if (!sessionName) {
      return invalidField('name', 'Agent has no name configured')
    }

    const runtime = getRuntime()
    const exists = await runtime.sessionExists(sessionName)
    if (!exists) {
      return notFound('Tmux session', sessionName)
    }

    if (requireIdle && !isSessionIdle(sessionName)) {
      const lastActivity = sessionActivity.get(sessionName)
      const timeSinceActivity = lastActivity ? Date.now() - lastActivity : 0
      return {
        data: {
          success: false,
          idle: false,
          timeSinceActivity,
          idleThreshold: IDLE_THRESHOLD_MS,
        },
        status: 409,
      }
    }

    await withPaneLock(sessionName, async () => {
      await runtime.cancelCopyMode(sessionName)
      await runtime.sendKeys(sessionName, command, { literal: true, enter: addNewline })
    })

    // Update activity timestamp
    sessionActivity.set(sessionName, Date.now())

    return {
      data: {
        success: true,
        agentId,
        sessionName,
        commandSent: command,
        method: 'tmux-send-keys',
        wasIdle: true,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Agent Session Command] Error:', error)
    return operationFailed('send session command', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// DELETE /api/agents/[id]/session -- unlink or delete agent session
// ---------------------------------------------------------------------------

export async function unlinkOrDeleteAgentSession(
  agentId: string,
  params: UnlinkSessionParams
): Promise<ServiceResult<{
  success: boolean
  agentId: string
  deleted?: boolean
  sessionUnlinked?: boolean
  sessionKilled?: boolean
}>> {
  try {
    const { kill: killSession = false, deleteAgent: shouldDeleteAgent = false } = params

    const agent = getAgent(agentId)
    if (!agent) {
      return notFound('Agent', agentId)
    }

    const runtime = getRuntime()
    const sessionName = agent.name || agent.alias

    if (shouldDeleteAgent) {
      const refused = governanceCheck('agent.delete', agentParty(agent))
      if (refused) return policyDeniedResult(refused)
      // Kill tmux session if requested and exists
      if (sessionName && killSession) {
        const exists = await runtime.sessionExists(sessionName)
        if (exists) {
          await runtime.killSession(sessionName)
          unpersistSession(sessionName)
        }
      }

      // Hard delete with backup
      const success = deleteAgent(agentId, true)
      if (!success) {
        return operationFailed('delete agent')
      }
      await endAgentCredentials(agent)

      return {
        data: {
          success: true,
          agentId,
          deleted: true,
          sessionKilled: killSession && !!sessionName,
        },
        status: 200,
      }
    }

    // Just unlink the session
    if (sessionName && killSession) {
      const exists = await runtime.sessionExists(sessionName)
      if (exists) {
        await runtime.killSession(sessionName)
        unpersistSession(sessionName)
      }
    }

    const success = unlinkSession(agentId)
    if (!success) {
      return notFound('Agent', agentId)
    }

    return {
      data: {
        success: true,
        agentId,
        sessionUnlinked: true,
        sessionKilled: killSession && !!sessionName,
      },
      status: 200,
    }
  } catch (error) {
    console.error('Failed to unlink/delete session:', error)
    return operationFailed('unlink session', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// POST /api/agents/[id]/wake -- wake a hibernated agent
// ---------------------------------------------------------------------------

type WakeResult = Awaited<ReturnType<typeof wakeAgentUnlocked>>

// Wakes in flight per agent: Wake pressed twice on a phone shares the first run instead of typing the start line twice
const wakesInFlight = new Map<string, { key: string; promise: Promise<WakeResult> }>()

/** Wake an agent; a wake of the same agent with the same params while one runs gets that run's result. */
export async function wakeAgent(agentId: string, params: WakeAgentParams): Promise<WakeResult> {
  const key = JSON.stringify(params)
  for (let pending = wakesInFlight.get(agentId); pending; pending = wakesInFlight.get(agentId)) {
    if (pending.key === key) return pending.promise
    // Other program or settings: wait for the running wake, then run, so this wake's choice is not lost
    await pending.promise.catch(() => {})
  }
  const promise = wakeAgentLocked(agentId, params).finally(() => wakesInFlight.delete(agentId))
  wakesInFlight.set(agentId, { key, promise })
  return promise
}

/**
 * Wake an agent in its terminal. Holds the agent's start lock (lib/agent-runtime-kind) so a streaming
 * session cannot start in the same instant: terminal and streaming never run at the same time.
 */
async function wakeAgentLocked(agentId: string, params: WakeAgentParams): Promise<WakeResult> {
  if (!claimStart(agentId)) return runtimeConflict('This agent is being started right now; try again in a moment')
  try {
    const result = await wakeAgentUnlocked(agentId, params)
    const woke = result.status === 200 && (result.data as { woken?: boolean })?.woken
    if (woke && getAgent(agentId)?.runtimeMode === 'streaming') updateAgent(agentId, { runtimeMode: 'terminal' })
    return result
  } finally {
    releaseStart(agentId)
  }
}

/** Wake, then watch a started program until it reports or shows its input box ("startup blocked", F044 item 8) */
async function wakeAgentUnlocked(agentId: string, params: WakeAgentParams): ReturnType<typeof wakeAgentStart> {
  const result = await wakeAgentStart(agentId, params)
  const d = result.data as { programStarted?: boolean; sessionName?: string; workingDirectory?: string } | undefined
  if (result.status === 200 && d?.programStarted && d.sessionName) noteStartup(agentId, d.sessionName, d.workingDirectory)
  return result
}

async function wakeAgentStart(agentId: string, params: WakeAgentParams): Promise<ServiceResult<{
  success: boolean
  agentId: string
  name: string
  sessionName: string
  sessionIndex: number
  workingDirectory?: string
  projectDirectory?: string
  hooksExecuted?: boolean
  woken: boolean
  alreadyRunning?: boolean
  programStarted?: boolean
  /** Why no program was started, when programStarted is false but the agent woke. */
  programError?: string
  message: string
}>> {
  try {
    const { startProgram = true, sessionIndex = 0, program: programOverride, remember = false } = params

    // Check including soft-deleted to give a better error message (410 Gone vs 404)
    const agent = getAgent(agentId, true)
    if (!agent) {
      return notFound('Agent', agentId)
    }
    if (agent.deletedAt) {
      return gone('Agent')
    }
    if (cannotBeStarted(agent)) {
      return runtimeConflict(`"${agent.name}" connects over AMP and has nothing to wake`)
    }

    // Refused before a session exists: one without its program would be a plain shell. An owner may ask for the terminal
    const asked = programOverride || agent.program
    if (startProgram && asked && !isNoProgram(asked) && (programOverride || looksLikeProgramPath(asked.trim()))) {
      const badProgram = programProblem(asked)
      if (badProgram) return invalidField('program', badProgram)
    }

    const agentName = agent.name || agent.alias
    if (!agentName) {
      return invalidField('name', 'Agent has no name configured')
    }

    let workingDirectory = agent.workingDirectory || agent.preferences?.defaultWorkingDirectory || ''
    // A cloud agent works in its container: it gets no folder on this host
    if (!workingDirectory && agent.deployment?.type !== 'cloud') {
      // No folder: its own ~/agents/<name>, as a new session gets. Never the AI Maestro folder, where its
      // conversations would mix with every other agent woken without one (B023).
      const where = resolveWorkingDirectory(undefined, agentName)
      if (!where.ok || !where.cwd) return invalidField('workingDirectory', where.error || 'The agent has no folder')
      try {
        updateAgent(agentId, { workingDirectory: where.cwd })
      } catch (err) {
        return invalidField('workingDirectory', (err as Error).message)
      }
      workingDirectory = where.cwd
      console.log(`[Wake] ${agentName} (${agentId}) had no folder; it now has ${workingDirectory}`)
    }

    const sessionName = computeSessionName(agentName, sessionIndex)

    // The screen asked to remember what this agent is woken with (F040). Best effort: a failed save never
    // stops the wake, and only a program that will really launch is stored.
    if (remember) rememberLaunchChoice(agentId, { program: programOverride, permissionMode: params.permissionMode, launchOptions: params.launchOptions })

    // ─── Remote agents: another machine, driven through its own API; never a host tmux fallback ───
    if (isRemoteAgent(agent)) {
      let client: RemoteAgentClient
      try {
        client = remoteClientFor(agent)
      } catch (err) {
        return invalidField('deployment.cloud', (err as Error).message)
      }
      let program: ReturnType<typeof remoteProgramName>
      try {
        program = startProgram ? remoteProgramName(programOverride || agent.program) : 'none'
      } catch (err) {
        return invalidField('program', (err as Error).message)
      }
      try {
        const state = await client.status()
        if (remoteSessionExists(state) && (state.running || program === 'none')) {
          console.log(`[Wake] Agent ${agentName} (${agentId}) — REMOTE agent already running`)
          updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory)
          setRemoteCloudStatus(agentId, 'running')
          agentActivity.set(agentId, Date.now())  // the machine answered: online now, not at its next beat (hibernate deleted it)
          remoteStates.delete(agentId) // a report from before the hibernate says nothing now; the next beat brings one
          return {
            data: {
              success: true, agentId, name: agentName, sessionName, sessionIndex, workingDirectory,
              woken: true, alreadyRunning: true,
              message: `Agent "${agentName}" is already running in its machine`,
            },
            status: 200,
          }
        }
        if (program !== 'none' && !(['wake-env', 'wake-identity'].every(f => state.features?.includes(f))) && !remoteWakeFeaturesWarned.has(agentId)) {
          remoteWakeFeaturesWarned.add(agentId)
          console.warn(`[Wake] ${agentName} (${agentId}): its agent server is older than F159; the program starts with its arguments but without its switches, "continue" or its identity`)
        }
        const settings = remoteWakeSettings(agent, program, params)
        // An agent server without 'mcp-config' would refuse nothing but ignore the list: say so once, send none
        const tooOld = !!settings.mcp && !state.features?.includes('mcp-config')
        if (tooOld) {
          if (!remoteMcpWarned.has(agentId)) { remoteMcpWarned.add(agentId); console.warn(`[Wake] ${agentName} (${agentId}): its agent server is too old for per-agent MCP servers; starting without them`) }
          delete settings.mcp
        }
        const started = await client.wake({ program, ...settings, ...(agent.workingDirectory ? { cwd: agent.workingDirectory } : {}) })
        console.log(`[Wake] Agent ${agentName} (${agentId}) — REMOTE agent woken (program ${started.program || program})`)
        // What the machine started with: the servers it left out (no token file, or its .url names another URL)
        // No program: nothing to load, so nothing waits for a restart
        if (program === 'none') recordMcpApplied(agent, agent.mcp?.servers)
        else if (started.started) recordMcpApplied(agent, agent.mcp?.servers, { tooOld: tooOld || undefined, omitted: remoteOmitted(started.mcp) })
        updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory, true)
        setRemoteCloudStatus(agentId, 'running')
        agentActivity.set(agentId, Date.now())
        remoteStates.delete(agentId)
        if (agent.hooks?.['on-wake'] && program !== 'none') {
          const hookVars: Record<string, string> = { projectDirectory: params.projectDirectory || workingDirectory, agentName }
          const meshPrimer = loadMeshPrimer(agent)
          const pane = remotePane(client, agentName)
          ;(async () => {
            if (!(await waitForContainerTmux(pane))) {
              console.warn(`[Wake/Remote] session not ready in ${agentName}'s machine after timeout — skipping on-wake hook`)
              return
            }
            await executeHookInContainer(pane, agent.hooks!['on-wake']!, hookVars, meshPrimer)
          })().catch(err => console.warn(`[Wake/Remote] on-wake hook failed for ${agentName}:`, err))
        }
        return {
          data: {
            success: true, agentId, name: agentName, sessionName, sessionIndex, workingDirectory,
            woken: true,
            programStarted: program !== 'none' && started.started === true,
            hooksExecuted: !!agent.hooks?.['on-wake'] && program !== 'none',
            message: `Agent "${agentName}" has been woken in its machine${program !== 'none' ? ` (${started.program || program})` : ''}`,
          },
          status: 200,
        }
      } catch (err) {
        console.error(`[Wake] Remote agent ${agentName} (${agentId}) could not be woken: ${(err as Error).message}`)
        // A deregistered (suspended) machine stays out of service: 'error' would let its next beat read it running (F158)
        if (agent.deployment?.cloud?.status !== 'stopped') setRemoteCloudStatus(agentId, 'error')
        return operationFailed(`wake remote agent ${agentName}`, (err as Error).message)
      }
    }

    // ─── Cloud (containerized) agents: dispatch to docker before host tmux ───
    // Fixes swickson/ai-maestro#6 — without this branch, wakeAgent silently runs
    // every cloud agent on the host via tmux, bypassing the container sandbox.
    if (agent.deployment?.type === 'cloud' && agent.deployment.cloud?.provider === 'local-container') {
      const containerName = agent.deployment.cloud.containerName
      if (!containerName) {
        return invalidField('deployment.cloud.containerName', 'Cloud agent has no containerName configured')
      }

      const status = await inspectContainerStatus(containerName)

      if (status === 'running' || status === 'paused') {
        console.log(`[Wake] Agent ${agentName} (${agentId}) — running in CONTAINER ${containerName} (already ${status})`)
        updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory)
        return {
          data: {
            success: true,
            agentId,
            name: agentName,
            sessionName,
            sessionIndex,
            workingDirectory,
            woken: true,
            alreadyRunning: true,
            message: `Agent "${agentName}" container ${containerName} is already running`,
          },
          status: 200,
        }
      }

      if (status === 'stopped' || status === 'created') {
        try {
          await startContainer(containerName)
          console.log(`[Wake] Agent ${agentName} (${agentId}) — running in CONTAINER ${containerName} (started)`)
          updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory, true)

          // Dispatch on-wake hook into the in-container tmux session. agent-server.js
          // re-launches AI_TOOL from baked env on every container start; we only
          // need to push the hook prompt (program is restored by the container's
          // own boot path). Non-blocking + non-fatal — wake reports success even
          // if the hook can't be delivered, matching the host path's lifecycle.
          if (agent.hooks?.['on-wake']) {
            const { projectDirectory } = params
            const hookVars: Record<string, string> = {
              projectDirectory: projectDirectory || workingDirectory,
              agentName: agentName,
            }
            const meshPrimer = loadMeshPrimer(agent)
            ;(async () => {
              const pane = containerPane(containerName, sessionName)
              const tmuxReady = await waitForContainerTmux(pane)
              if (!tmuxReady) {
                console.warn(`[Wake/Cloud] tmux session ${sessionName} not ready in ${containerName} after timeout — skipping on-wake hook`)
                return
              }
              await executeHookInContainer(pane, agent.hooks!['on-wake']!, hookVars, meshPrimer)
            })().catch(err => console.warn(`[Wake/Cloud] on-wake hook failed for ${agentName}:`, err))
          }

          return {
            data: {
              success: true,
              agentId,
              name: agentName,
              sessionName,
              sessionIndex,
              workingDirectory,
              woken: true,
              programStarted: true,
              hooksExecuted: !!agent.hooks?.['on-wake'],
              message: `Agent "${agentName}" container ${containerName} has been started`,
            },
            status: 200,
          }
        } catch (err) {
          console.error(`[Wake] Failed to start container ${containerName}:`, err)
          if (!params.allowHostFallback) {
            return operationFailed(
              `start container ${containerName}`,
              `${(err as Error).message}. Refusing host-native fallback (would lose sandboxing). Pass allowHostFallback=true to override.`
            )
          }
          console.warn(`[Wake] Falling back to HOST tmux for ${agentName} — sandboxing LOST (allowHostFallback=true)`)
          // fall through to existing host tmux path
        }
      } else {
        // status === 'missing' or 'docker_down'
        if (!params.allowHostFallback) {
          const reason = status === 'missing'
            ? `container ${containerName} does not exist`
            : 'docker daemon is unreachable'
          return invalidRequest(
            `Agent "${agentName}" is configured as a sandboxed cloud agent but ${reason}. ` +
            `Refusing host-native fallback (would lose sandboxing). ` +
            `Pass allowHostFallback=true to override, or recreate the container. See swickson/ai-maestro#6.`
          )
        }
        console.warn(`[Wake] Container ${containerName} ${status}, falling back to HOST tmux for ${agentName} — sandboxing LOST (allowHostFallback=true)`)
        // fall through to existing host tmux path
      }
    }

    const runtime = getRuntime()

    // Check if session already exists
    const exists = await runtime.sessionExists(sessionName)
    if (exists) {
      console.log(`[Wake] Agent ${agentName} (${agentId}) — running on HOST tmux session ${sessionName} (already running)`)
      updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory)
      return {
        data: {
          success: true,
          agentId,
          name: agentName,
          sessionName,
          sessionIndex,
          woken: true,
          alreadyRunning: true,
          message: `Agent "${agentName}" session ${sessionIndex} was already running`,
        },
        status: 200,
      }
    }

    // Never a terminal while the agent runs as a streaming session: two processes on one conversation
    // corrupt it. Switching modes stops the stream first (switchRuntimeMode).
    const elsewhere = runtimeOf(agent)
    // Nor beside its own session outside tmux: a second copy under the same identity (one rule: canStart)
    const refused = params.automatic ? null : canStart(agent, 'terminal')
    if (refused) return runtimeConflict(refused)
    // An automatic wake must not start a second copy of an agent that runs elsewhere: outside tmux
    // (its own terminal or app) or as a streaming session (restore cloned Dahlia this way, 2026-10-30).
    // Nor a terminal for an agent set to run streaming: it starts when its streaming tab opens.
    if (params.automatic) {
      if (elsewhere || agent.runtimeMode === 'streaming') {
        const where = elsewhere === 'outside' ? 'outside tmux' : elsewhere === 'streaming' ? 'as a streaming session' : 'in streaming mode'
        console.log(`[Wake] Agent ${agentName} (${agentId}) — already running ${where}; not starting a tmux copy`)
        return {
          data: {
            success: true,
            agentId,
            name: agentName,
            sessionName,
            sessionIndex,
            woken: false,
            alreadyRunning: true,
            message: `Agent "${agentName}" is already running ${where}`,
          },
          status: 200,
        }
      }
    }

    // tmux starts a session in the home folder when -c names a folder that does
    // not exist, and then the agent works (and writes its CLAUDE.md) there, where
    // every other agent on the host loads it. Refuse instead, and say why.
    const missingDir = missingWorkingDirectory(workingDirectory)
    if (missingDir) {
      console.warn(`[Wake] ${agentName} (${agentId}) — ${missingDir}`)
      return invalidField('workingDirectory', missingDir)
    }

    // Claude Code asks "Do you trust this folder?" the first time it opens one, and
    // the woken agent sits at that prompt. Accept it up front, as createAgent does.
    trustProjectDirectory(workingDirectory, agent.credential)

    // Create new tmux session
    try {
      await runtime.createSession(sessionName, workingDirectory)
      console.log(`[Wake] Agent ${agentName} (${agentId}) — running on HOST tmux session ${sessionName} (created)`)
    } catch (error) {
      console.error(`[Wake] Failed to create tmux session:`, error)
      return operationFailed('create tmux session', (error as Error).message)
    }

    // Persist session metadata.
    //
    // This doubles as the intent record for boot restore: a session in this
    // file was RUNNING, so it should come back after a server restart. It is
    // removed on hibernate/kill, which is why a sleeping agent stays asleep.
    //
    // Record what is needed to relaunch FAITHFULLY. Before 0.37.2 only
    // id/name/workingDirectory were stored, so a restore could open a bare
    // tmux session but not start the agent's program.
    persistSession({
      id: sessionName,
      name: sessionName,
      workingDirectory,
      createdAt: new Date().toISOString(),
      agentId,
      program: programOverride || agent.program || undefined,
      permissionMode: params.permissionMode || agent.permissionMode || undefined,
      sessionIndex,
    })

    // Set up AMP
    const ampDir = await setupAMPForSession(sessionName, agentName, agentId)

    // Start the AI program if requested
  let credentialWarnings: string[] = []
  let launchVerdict: LaunchVerdict = { started: true }
    if (startProgram) {
      const program = (programOverride || agent.program || 'claude code').toLowerCase()
      console.log(`[Wake] Final program selection: "${program}" (override: ${programOverride}, agent.program: ${agent.program})`)

      if (isNoProgram(program)) {
        // Export env vars for terminal-only mode
        try {
          await runtime.sendKeys(sessionName, `"${LAUNCH_LINE_LEAD}${agentEnvLine(paneShell(), { AMP_DIR: ampDir, AIM_AGENT_NAME: agentName, AIM_AGENT_ID: agentId })}"`, { enter: true })
        } catch { /* non-fatal */ }
        console.log(`[Wake] Terminal only mode - no AI program started`)
        recordMcpApplied(agent, agent.mcp?.servers) // no program: nothing waits for an MCP restart
      } else {
        const resolved = resolveStartCommand(program)

        if (!resolved.command) {
          // Refuse rather than guess. The old ladder returned 'claude' for
          // anything it did not recognise, which meant a misconfigured or
          // missing wrapper — the one case where launching bare Claude Code is
          // unacceptable — silently launched bare Claude Code.
          console.error(`[Wake] Not starting a program for ${agentName}: ${resolved.error}`)
          updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory, true)
          return {
            data: {
              success: true,
              agentId,
              name: agentName,
              sessionName,
              sessionIndex,
              workingDirectory,
              projectDirectory: params.projectDirectory,
              hooksExecuted: false,
              woken: true,
              programStarted: false,
              programError: resolved.error,
              message:
                `Agent "${agentName}" session ${sessionIndex} is awake, but no program was started: ` +
                `${resolved.error}`,
            },
            status: 200,
          }
        }

        const startCommand = resolved.command

        // One builder for waking and creating (lib/launch-command): the tool, the agent's extra arguments and model,
        // the permission flags, the tool's declared options, and for Claude Code the fixed AI Maestro additions.
        // This wake's options win, else the ones remembered on the agent.
        const launchOptions = params.launchOptions ?? agent.launchOptions
        // "Continue the last conversation" (Claude Code): its own conversation, when it is safe to reopen
        let resumeSessionId = params.resumeSessionId
        if (!resumeSessionId && resolved.kind === 'claude' && launchOptions?.continue === true) {
          resumeSessionId = resumableSessionId(agent, { dir: workingDirectory, switchedAt: confirmedStops.get(agent.id) }) || undefined
          console.log(`[Wake] ${agentName}: ${resumeSessionId ? `continuing conversation ${resumeSessionId.slice(0, 8)}` : 'no conversation to continue, starting a new one'}`)
        }
        const fullCommand = buildLaunchCommand({
          command: startCommand,
          kind: resolved.kind,
          agentName,
          programArgs: agent.programArgs,
          model: agent.model,
          permissionMode: params.permissionMode || agent.permissionMode,
          launchOptions,
          resumeSessionId,
          credential: agent.credential,
          launcher: credentialLauncherPath(),
          // The agent's own MCP servers: a server whose vault entry is missing is left out
          mcp: await localMcpLaunch(agent, resolved.kind),
        })
        // A settings file that would defeat the credential profile (the #65 incident): said at every wake
        credentialWarnings = settingsWarnings(workingDirectory, agent.credential)
        forgetCredentialSeen(agent.id) // the new session reports what it signs in with
        for (const w of credentialWarnings) console.warn(`[Wake] ${agentName}: ${w}`)

        // Small delay to let the session initialize
        await new Promise(resolve => setTimeout(resolve, 300))

        // Single send-keys: export env vars, unset CLAUDECODE, then launch program
        try {
          // The line is written for the pane's shell (lib/pane-shell): POSIX, or PowerShell on native Windows (F041)
          const shell = paneShell()
          const envExport = ampDir
            ? setEnv(shell, { AMP_DIR: shell === 'powershell' ? ampDir.replace(/\\/g, '/') : ampDir, AIM_AGENT_NAME: agentName, AIM_AGENT_ID: agentId })
            : ''
          // B040: an agent with no keys yet woke with no AMP identity. amp-init.sh exits early when one exists.
          // It is a bash script: a PowerShell pane (native Windows, F041) cannot run it, so the server runs it in Git Bash.
          const needsIdentity = Boolean(ampDir) && !fs.existsSync(path.join(ampDir!, 'keys', 'private.pem'))
          if (needsIdentity && shell === 'powershell') await runAmpInit({ ampDir: ampDir!, agentName, agentId, cwd: workingDirectory })
          const ampInit = needsIdentity && shell === 'posix'
            ? 'command -v amp-init.sh >/dev/null 2>&1 && amp-init.sh --auto >/dev/null 2>&1'
            : ''
          await runtime.sendKeys(sessionName, `"${LAUNCH_LINE_LEAD}${sequence(shell, [envExport, ampInit, unsetEnv(shell, 'CLAUDECODE'), fullCommand])}"`, { enter: true })
        } catch (error) {
          console.error(`[Wake] Failed to start program:`, error)
        }

        // send-keys succeeding proves tmux accepted the keystrokes, not that the
        // program exists. Without this check an agent whose program is missing,
        // unauthenticated or off PATH wakes "successfully" onto a bare shell —
        // which is what turned a missing PATH entry into a confusing half hour
        // for the reporter of #426, and what makes a mistyped or uninstalled
        // program (aider, codex, a wrapper) indistinguishable from a healthy agent.
        launchVerdict = await verifyProgramStarted(runtime, sessionName, startCommand)
        if (!launchVerdict.started) {
          console.warn(`[Wake] ${agentName}: ${launchVerdict.error}${launchVerdict.shellSaid ? ` — shell said: ${launchVerdict.shellSaid}` : ''}`)
        }
      }
    }

    // B040: decide before the registry update, which bumps launchCount on the same cached object `agent` points to
    const firstPrompt = firstPromptFor(agent, startProgram && launchVerdict.started)

    // Update agent status in registry
    updateAgentSessionInRegistry(agentId, sessionIndex, 'online', workingDirectory, true)

    console.log(`[Wake] Agent ${agentName} (${agentId}) session ${sessionIndex} woken up successfully`)

    // Execute on-wake hook AFTER program is running (non-blocking, non-fatal)
    const { projectDirectory } = params
    if (agent.hooks?.['on-wake']) {
      const hookVars: Record<string, string> = {
        projectDirectory: projectDirectory || workingDirectory,
        agentName: agentName,
      }
      const meshPrimer = loadMeshPrimer(agent)
      executeHook(sessionName, agent.hooks['on-wake'], runtime, hookVars, meshPrimer)
        .catch(err => console.warn(`[Wake] on-wake hook failed for ${agentName}:`, err))
    } else if (firstPrompt) {
      // B040: a new agent woke blank. Its first launch gets its task as the first prompt, once.
      executeHook(sessionName, `prompt:${firstPrompt}`, runtime, {}, loadMeshPrimer(agent))
        .catch(err => console.warn(`[Wake] first prompt failed for ${agentName}:`, err))
    }

    return {
      data: {
        success: true,
        agentId,
        name: agentName,
        sessionName,
        sessionIndex,
        workingDirectory,
        projectDirectory,
        hooksExecuted: !!agent.hooks?.['on-wake'],
        woken: true,
        programStarted: startProgram && launchVerdict.started,
        ...(launchVerdict.error ? { programError: launchVerdict.error } : {}),
        ...(credentialWarnings.length ? { credentialWarnings } : {}),
        message: launchVerdict.started
          ? `Agent "${agentName}" session ${sessionIndex} has been woken up and is ready to use.`
          : `Agent "${agentName}" session ${sessionIndex} is awake, but its program did not start. ${launchVerdict.error}`,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Wake] Error:', error)
    return operationFailed('wake agent', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// POST /api/agents/[id]/hibernate -- hibernate an agent
// ---------------------------------------------------------------------------

/** agentId -> when a hibernate saw its terminal end (in memory: after a server restart the quiet rule applies) */
const confirmedStops: Map<string, string> = ((globalThis as { _aimConfirmedStops?: Map<string, string> })._aimConfirmedStops ??= new Map())

export async function hibernateAgent(agentId: string, params: HibernateAgentParams): Promise<ServiceResult<{
  success: boolean
  agentId: string
  name?: string
  sessionName: string
  sessionIndex: number
  hibernated: boolean
  message: string
}>> {
  try {
    const { sessionIndex = 0 } = params

    const agent = getAgent(agentId)
    if (!agent) {
      return notFound('Agent', agentId)
    }

    const agentName = agent.name || agent.alias
    if (!agentName) {
      return invalidField('name', 'Agent has no name configured')
    }

    // Hibernating means nothing runs: a streaming session stops too
    if (!(await stopStreamSessions(agent))) return operationFailed('stop the streaming session', 'it did not end in time')

    const runtime = getRuntime()
    const sessionName = computeSessionName(agentName, sessionIndex)

    // ─── Remote agents: ask the agent's machine to stop the program and the session ───
    if (isRemoteAgent(agent)) {
      try {
        const r = await remoteClientFor(agent).hibernate()
        console.log(`[Hibernate] Agent ${agentName} (${agentId}) — REMOTE agent stopped (${r.stopped ? 'was running' : 'nothing ran'})`)
        updateAgentSessionInRegistry(agentId, sessionIndex, 'offline')
        setRemoteCloudStatus(agentId, 'stopped')
        agentActivity.delete(agentId)
        remoteStates.delete(agentId) // its idle report must not outlive it (a platform suspends on idle, F151)
        return {
          data: {
            success: true, agentId, name: agentName, sessionName, sessionIndex, hibernated: true,
            message: `Agent "${agentName}" has been hibernated in its machine`,
          },
          status: 200,
        }
      } catch (err) {
        console.error(`[Hibernate] Remote agent ${agentName} (${agentId}) could not be hibernated: ${(err as Error).message}`)
        return operationFailed(`hibernate remote agent ${agentName}`, (err as Error).message)
      }
    }

    // ─── Cloud (containerized) agents: stop the docker container ─────────────
    // Mirrors wakeAgent's cloud branch (line ~1413). Without this, hibernate of
    // a cloud agent falls into the host-tmux check below — that runtime call
    // returns false (the agent's tmux lives inside its container, not on the
    // host) and the function takes the early-return at "Session was already
    // terminated", marking the agent offline while the container stays up.
    if (agent.deployment?.type === 'cloud' && agent.deployment.cloud?.provider === 'local-container') {
      const containerName = agent.deployment.cloud.containerName
      if (!containerName) {
        return invalidField('deployment.cloud.containerName', 'Cloud agent has no containerName configured')
      }

      const status = await inspectContainerStatus(containerName)

      // 'created' = docker-created but never started, semantically already-not-running
      // (and `docker stop` on it is a no-op-or-error depending on docker version).
      // Mirrors wake's bundling (which groups stopped+created → start) inversely.
      if (status === 'stopped' || status === 'missing' || status === 'created') {
        updateAgentSessionInRegistry(agentId, sessionIndex, 'offline')
        agentActivity.delete(agentId)
        const message = status === 'missing'
          ? `Agent "${agentName}" container ${containerName} does not exist; registry updated`
          : status === 'created'
          ? `Agent "${agentName}" container ${containerName} was created but never started; registry updated`
          : `Agent "${agentName}" container ${containerName} was already stopped; registry updated`
        return {
          data: { success: true, agentId, name: agentName, sessionName, sessionIndex, hibernated: true, message },
          status: 200,
        }
      }

      if (status === 'docker_down') {
        return operationFailed(
          `inspect container ${containerName}`,
          'Docker daemon unreachable; cannot hibernate cloud agent'
        )
      }

      // status is 'running' or 'paused' — stop it
      try {
        await stopContainer(containerName)
        console.log(`[Hibernate] Agent ${agentName} (${agentId}) — stopped CONTAINER ${containerName}`)
        updateAgentSessionInRegistry(agentId, sessionIndex, 'offline')
        agentActivity.delete(agentId)
        return {
          data: {
            success: true,
            agentId,
            name: agentName,
            sessionName,
            sessionIndex,
            hibernated: true,
            message: `Agent "${agentName}" container ${containerName} has been stopped`,
          },
          status: 200,
        }
      } catch (err) {
        console.error(`[Hibernate] Failed to stop container ${containerName}:`, err)
        return operationFailed(`stop container ${containerName}`, (err as Error).message)
      }
    }

    // Check if session exists
    const exists = await runtime.sessionExists(sessionName)
    if (!exists) {
      // Session doesn't exist, just update the status
      updateAgentSessionInRegistry(agentId, sessionIndex, 'offline')
      agentActivity.delete(agentId)

      return {
        data: {
          success: true,
          agentId,
          sessionName,
          sessionIndex,
          hibernated: true,
          message: 'Session was already terminated, agent status updated',
        },
        status: 200,
      }
    }

    // Try to gracefully stop Claude Code first
    try {
      await runtime.sendKeys(sessionName, 'C-c')
      await new Promise(resolve => setTimeout(resolve, 500))
      await runtime.sendKeys(sessionName, '"exit"', { enter: true })
      await new Promise(resolve => setTimeout(resolve, 1000))
    } catch (e) {
      console.log(`[Hibernate] Graceful shutdown attempt failed for ${sessionName}, will force kill`)
    }

    // Kill the tmux session
    try {
      await runtime.killSession(sessionName)
    } catch (e) {
      console.log(`[Hibernate] Session ${sessionName} may have already closed`)
    }

    // Remove from session persistence
    unpersistSession(sessionName)
    // A stop seen to finish: the next wake may reopen a conversation not written since (resumableSessionId)
    if (!(await runtime.sessionExists(sessionName))) confirmedStops.set(agentId, new Date().toISOString())

    // Update agent status in registry
    updateAgentSessionInRegistry(agentId, sessionIndex, 'offline')

    // Clear the in-memory heartbeat so /api/agents stops counting this agent
    // as online through a fresh heartbeat (liveRuntime). Without this, the UI keeps
    // the hibernate button instead of flipping to wake for up to 120s while
    // the stale timestamp ages out — symptom Shane saw on cloud agents but
    // the host/tmux path has the same shape so we clear it here too.
    agentActivity.delete(agentId)

    console.log(`[Hibernate] Agent ${agentName} (${agentId}) session ${sessionIndex} hibernated successfully`)

    return {
      data: {
        success: true,
        agentId,
        name: agentName,
        sessionName,
        sessionIndex,
        hibernated: true,
        message: `Agent "${agentName}" session ${sessionIndex} has been hibernated. Use wake to restart.`,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Hibernate] Error:', error)
    return operationFailed('hibernate agent', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// POST /api/agents/startup -- initialize all agents
// ---------------------------------------------------------------------------


/**
 * Stop the agent's session and start it again in the same conversation, under the agent's start lock. Used by the
 * credential fallback (F128) and the crash restart: the launcher reads the agent's credential only at start.
 * A streaming agent is stopped and marked switched; its stream starts again, resuming, when its tab reconnects.
 */
export interface RestartOptions {
  /**
   * Asked under the agent's pane lock, right before the stop, with nothing typed in between: a reason not to restart
   * now, or null. Only an automatic restart passes it (the MCP watcher); with it, a stream or a missing session is
   * not restarted, and a wake that does not start the program counts as a failure.
   */
  gate?: () => Promise<string | null>
}

/** A restart's answer. `held`: the gate said no and nothing was stopped. `stopped`: the program was stopped, so a failure left it offline */
export type RestartResult = ServiceResult<{ resumed: boolean; restartsOnConnect?: boolean; held?: string }> & { stopped?: boolean }

export async function restartAgentResuming(agentId: string, opts: RestartOptions = {}): Promise<RestartResult> {
  const agent = getAgent(agentId)
  if (!agent) return notFound('Agent', agentId)
  const name = agent.name || agent.alias
  if (!name) return invalidField('name', 'Agent has no name configured')
  const runtime = getRuntime()
  const sessionName = computeSessionName(name, 0)
  const remote = isRemoteAgent(agent)
  if (!claimStart(agentId)) return runtimeConflict('This agent is being started right now; try again in a moment')
  try {
    // The check and the stop as one step under the pane lock (the lock the chat, the notices and the remote chat
    // take), so a send queued meanwhile runs after the stop and finds no program, never one typed then killed.
    // The wake runs outside the lock: its on-wake hook takes the lock.
    const gatedStop = async (stop: () => Promise<ServiceResult<unknown>>): Promise<RestartResult | null> => {
      if (!opts.gate) { const r = await stop(); return r.status === 200 ? null : r as RestartResult }
      return withPaneLock(remote ? `remote:${agentId}` : sessionName, async () => {
        const held = await opts.gate!()
        if (held) return { data: { resumed: false, held }, status: 409 } as RestartResult
        const r = await stop()
        return r.status === 200 ? null : r as RestartResult
      })
    }
    const notStarted = (woke: ServiceResult<unknown>): RestartResult | null => {
      const d = woke.data as { programStarted?: boolean; alreadyRunning?: boolean } | undefined
      if (woke.status !== 200) return { ...(woke as RestartResult), stopped: true }
      // An automatic restart that did not start the program would only be tried again: a failure
      if (opts.gate && (d?.programStarted !== true || d?.alreadyRunning)) return { ...runtimeConflict('the program did not start again'), stopped: true }
      return null
    }
    // A remote agent (F159): its machine stops the program, then starts it again continuing its folder's last conversation
    if (remote) {
      const failed = await gatedStop(() => hibernateAgent(agentId, {}))
      if (failed) return failed
      const woke = await wakeAgentUnlocked(agentId, { startProgram: true, launchOptions: { ...(agent.launchOptions || {}), continue: true } })
      return notStarted(woke) ?? { data: { resumed: true }, status: 200 }
    }
    // Also a stream that ended on its own (a crash): it no longer counts as running, but it is still a streaming agent
    if (runtimeOf(agent) === 'streaming' || (agent.runtimeMode === 'streaming' && !(await runtime.sessionExists(sessionName)))) {
      if (opts.gate) return { data: { resumed: false, held: 'a streaming agent restarts on reconnect' }, status: 409 }
      const views = streamClients(agent)
      if (!(await stopStreamSessions(agent))) return operationFailed('stop the streaming session', 'it did not end in time')
      for (let i = 0; i < 50 && runningOutsideTmux(agent); i++) await new Promise(r => setTimeout(r, 100))
      if (runningOutsideTmux(agent)) return operationFailed('stop the streaming session', 'its Claude process is still running')
      // The switch time lets the next stream resume the conversation the stopped one wrote
      updateAgent(agentId, { runtimeSwitchedAt: new Date().toISOString() })
      // An open view reconnects now, which starts the stream again in the same conversation
      for (const ws of views) if (ws.readyState === 1) { try { ws.send(JSON.stringify({ type: 'stream:restarted' })) } catch { /* gone */ } }
      return { data: { resumed: false, restartsOnConnect: true }, status: 200 }
    }
    if (await runtime.sessionExists(sessionName)) {
      const failed = await gatedStop(() => hibernateAgent(agentId, {}))
      if (failed) return failed
      if (await runtime.sessionExists(sessionName)) return operationFailed('stop the terminal', `tmux session ${sessionName} is still running`)
    } else if (opts.gate) return { data: { resumed: false, held: 'no terminal is running' }, status: 409 }
    // Taken after the stop: the conversation file is not written after this, so it is safe to resume
    const switchedAt = new Date().toISOString()
    const resumeSessionId = resumableSessionId(getAgent(agentId) || agent, { switchedAt }) || undefined
    // Another program takes its own continue choice (Codex: `resume --last`, its folder's last conversation), as a remote restart does
    const kind = matchProgramName(agent.program)?.kind
    const launchOptions = kind && kind !== 'claude' ? { ...(agent.launchOptions || {}), continue: true } : undefined
    const woke = await wakeAgentUnlocked(agentId, { startProgram: true, resumeSessionId, ...(launchOptions && { launchOptions }) })
    return notStarted(woke) ?? { data: { resumed: !!resumeSessionId }, status: 200 }
  } finally {
    releaseStart(agentId)
  }
}

/**
 * Switch how the agent runs: its terminal (tmux) or a streaming (Agent SDK) session. Only one runs at a
 * time: the running mode is stopped, and confirmed stopped, before the other may start, all under the
 * agent's start lock. The next mode resumes the agent's own conversation. Switching to streaming records
 * the mode; the stream itself starts when the streaming tab connects.
 */
export async function switchRuntimeMode(agentId: string, mode: unknown): Promise<ServiceResult<{
  agentId: string
  mode: 'terminal' | 'streaming'
  resumed: boolean
  message: string
}>> {
  if (mode !== 'terminal' && mode !== 'streaming') return invalidField('mode', "must be 'terminal' or 'streaming'")
  const agent = getAgent(agentId)
  if (!agent) return notFound('Agent', agentId)
  if (cannotBeStarted(agent)) return runtimeConflict(`"${agent.name}" connects over AMP and has no terminal or stream`)
  const name = agent.name || agent.alias
  if (!name) return invalidField('name', 'Agent has no name configured')
  const runtime = getRuntime()
  const sessionName = computeSessionName(name, 0)
  // Its own terminal's Claude is alive too: ask about tmux first, as listAgents does
  const terminalLive = await runtime.sessionExists(sessionName)
  if (runtimeOf(agent, { tmuxLive: terminalLive }) === 'outside') {
    return runtimeConflict(`"${name}" is running outside AI Maestro (its own terminal or app). Close that session first.`)
  }
  if (!claimStart(agentId)) return runtimeConflict('This agent is being started right now; try again in a moment')
  try {
    if (mode === 'streaming') {
      if (terminalLive) {
        const stopped = await hibernateAgent(agentId, {})
        if (stopped.status !== 200) return stopped as ServiceResult<never>
        if (await runtime.sessionExists(sessionName)) return operationFailed('stop the terminal', `tmux session ${sessionName} is still running`)
      }
      updateAgent(agentId, { runtimeMode: 'streaming', runtimeSwitchedAt: new Date().toISOString() })
      console.log(`[Mode] ${name} (${agentId}) switched to streaming`)
      return { data: { agentId, mode, resumed: false, message: `"${name}" runs as a streaming session now. Open its Streaming tab.` }, status: 200 }
    }

    if (!(await stopStreamSessions(agent))) return operationFailed('stop the streaming session', 'it did not end in time')
    // The stream's Claude process can outlive the session object by a moment; until it exits, its
    // conversation still looks live, and resuming it would put two processes on it
    for (let i = 0; i < 50 && runningOutsideTmux(agent); i++) await new Promise(r => setTimeout(r, 100))
    if (runningOutsideTmux(agent)) return operationFailed('stop the streaming session', 'its Claude process is still running')
    const switchedAt = new Date().toISOString()
    const updated = updateAgent(agentId, { runtimeMode: 'terminal', runtimeSwitchedAt: switchedAt }) || agent
    const resumeSessionId = resumableSessionId(updated, { switchedAt }) || undefined
    const woke = await wakeAgentUnlocked(agentId, { startProgram: true, resumeSessionId })
    if (woke.status !== 200) return woke as ServiceResult<never>
    console.log(`[Mode] ${name} (${agentId}) switched to terminal${resumeSessionId ? `, resuming ${resumeSessionId.slice(0, 8)}` : ''}`)
    return {
      data: {
        agentId,
        mode,
        resumed: !!resumeSessionId,
        message: `"${name}" runs in its terminal now${resumeSessionId ? ', in the same conversation' : ''}.`,
      },
      status: 200,
    }
  } finally {
    releaseStart(agentId)
  }
}

export async function initializeStartup(): Promise<ServiceResult<{
  success: boolean
  message: string
  initialized: string[]
  failed: Array<{ agentId: string; error: string }>
}>> {
  try {
    console.log('[Startup] Initializing all agents...')
    const result = await initializeAllAgents()
    console.log(`[Startup] Complete: ${result.initialized.length} agents initialized`)

    return {
      data: {
        success: true,
        message: `Initialized ${result.initialized.length} agent(s)`,
        initialized: result.initialized,
        failed: result.failed,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Startup] Error:', error)
    return operationFailed('initialize startup', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/agents/startup -- get startup status
// ---------------------------------------------------------------------------

export function getStartupInfo(): ServiceResult<any> {
  try {
    const status = getStartupStatus()
    return { data: { success: true, ...status }, status: 200 }
  } catch (error) {
    console.error('[Startup] Error:', error)
    return operationFailed('get startup info', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// POST /api/agents/health -- proxy health check
// ---------------------------------------------------------------------------

export async function proxyHealthCheck(url: string): Promise<ServiceResult<any>> {
  try {
    if (!url || typeof url !== 'string') {
      return missingField('url')
    }

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 10000)

    const response = await fetch(url, {
      signal: controller.signal,
      // F058: only a known host's saved token, and only to that host's address
      headers: { 'Accept': 'application/json', ...peerAuth(url) },
    })
    clearTimeout(timeoutId)

    if (!response.ok) {
      return operationFailed('health check', `Agent returned HTTP ${response.status}`)
    }

    const data = await response.json()
    return { data, status: 200 }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return timeout('Timeout connecting to agent')
    }
    return operationFailed('connect to agent', (error as Error).message)
  }
}


/**
 * GET /api/agents/:id/credential (#65): the agent's credential profile, in words, and what in its folder's Claude
 * settings would defeat it (names only, never values). The dashboard shows it on the agent's profile.
 */
export function getCredentialStatus(agentId: string): ServiceResult<{ credential: AgentCredentialRecord | null; description: string; warnings: string[]; check: ReturnType<typeof credentialCheck>; lastSwitch: Agent['credentialSwitch'] | null }> {
  const agent = getAgent(agentId) || getAgentByName(agentId)
  if (!agent) return notFound('Agent', agentId)
  const workingDirectory = agent.workingDirectory || agent.sessions?.[0]?.workingDirectory
  return { data: { credential: agent.credential || null, description: describeCredential(agent.credential), warnings: settingsWarnings(workingDirectory, agent.credential), check: credentialCheck(agent.credential, agent.id), lastSwitch: agent.credentialSwitch || null }, status: 200 }
}
