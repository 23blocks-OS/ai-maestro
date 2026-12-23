/**
 * Agent Entity - First-class citizen in AI Maestro
 *
 * An Agent represents a persistent AI worker with identity, tools, and capabilities.
 * Sessions, messages, and other resources belong to agents.
 *
 * AGENT-FIRST ARCHITECTURE:
 * - Agent is the primary entity; sessions derive from agents
 * - Session names follow pattern: {agent.name} or {agent.name}_{index}
 * - An agent can have multiple sessions (multi-brain support)
 */

// Skills types - canonical definitions live in types/marketplace.ts
// Re-exported here for backward compatibility (agent-registry, API routes import from here)
// AgentSkillsConfig is also used locally by the Agent interface below
export type { AgentSkillsConfig, AgentMarketplaceSkill, AgentCustomSkill } from './marketplace'
import type { AgentSkillsConfig } from './marketplace'

// ============================================================================
// Permission Mode (Trust Levels)
// ============================================================================

/**
 * Agent permission mode — controls how much autonomy the agent has.
 * Maps to Claude Code's --permission-mode CLI flag.
 */
export type AgentPermissionMode = 'supervised' | 'planOnly' | 'trustEdits' | 'smartAuto' | 'fullAutonomy'

/**
 * Maps internal permission mode IDs to Claude Code CLI --permission-mode values.
 * Only applied when the program is 'claude'.
 */
export const PERMISSION_MODE_TO_CLI: Record<AgentPermissionMode, string> = {
  supervised:   'default',
  planOnly:     'plan',
  trustEdits:   'acceptEdits',
  smartAuto:    'auto',
  fullAutonomy: 'bypassPermissions',
}

// ============================================================================
// AMP Identity Types (Cryptographic Identity for Messaging)
// ============================================================================

/**
 * Agent's cryptographic identity for AMP (Agent Messaging Protocol)
 * Each agent owns their keypair - keys travel WITH the agent when transferred.
 */
export interface AMPAgentIdentity {
  /** SHA256 fingerprint of public key (e.g., "SHA256:xK4f2jQ...") */
  fingerprint: string

  /** Public key in hex format (32 bytes for Ed25519) */
  publicKeyHex: string

  /** Key algorithm (always Ed25519 for now) */
  keyAlgorithm: 'Ed25519'

  /** When the keypair was generated */
  createdAt: string

  /** AMP address: name@tenant.aimaestro.local */
  ampAddress?: string

  /** Default tenant for this agent */
  tenant?: string
}

/**
 * External AMP provider registration (e.g., Crabmail)
 * Stored in ~/.aimaestro/agents/{id}/registrations/{provider}.json
 */
export interface AMPExternalRegistration {
  /** Provider identifier (e.g., "crabmail") */
  provider: string

  /** Provider API URL (e.g., "https://api.crabmail.ai") */
  apiUrl: string

  /** Agent name on this provider (may differ from local name) */
  agentName: string

  /** Tenant on this provider */
  tenant: string

  /** Full external address: agent@tenant.provider.tld */
  address: string

  /** API key for authentication */
  apiKey: string

  /** Agent ID assigned by provider */
  providerAgentId: string

  /** Fingerprint (must match agent's fingerprint) */
  fingerprint: string

  /** When registered */
  registeredAt: string
}

// ============================================================================
// Lifecycle Hooks
// ============================================================================

/**
 * Lifecycle hooks for agent events.
 *
 * Values support variable interpolation:
 *   ${projectDirectory} — replaced with runtime projectDirectory from wake call
 *   ${agentName}        — replaced with agent name
 *
 * Value prefixes:
 *   "prompt:..." — typed into agent CLI stdin after launch
 *   anything else — run as shell command via tmux send-keys
 *
 * Example: "prompt:cd ${projectDirectory} && Execute your startup instructions"
 */
export interface AgentHooks {
  'on-wake'?: string      // Fires after program starts in tmux session
  'on-hibernate'?: string // Fires before session is killed (future)
  [key: string]: string | undefined
}

// ============================================================================
// Session Name Helpers
// ============================================================================

/** taskDescription of an agent registered from a tmux session nobody created through AI Maestro */
export const ORPHAN_TASK_DESCRIPTION = 'Auto-registered from orphan tmux session'

/**
 * Parse tmux session name to extract agent name and session index
 * Examples:
 *   "website" → { agentName: "website", index: 0 }
 *   "website_0" → { agentName: "website", index: 0 }
 *   "website_1" → { agentName: "website", index: 1 }
 *   "23blocks-apps-backend" → { agentName: "23blocks-apps-backend", index: 0 }
 *   "23blocks-apps-backend_2" → { agentName: "23blocks-apps-backend", index: 2 }
 */
export function parseSessionName(tmuxName: string): { agentName: string; index: number } {
  const match = tmuxName.match(/^(.+)_(\d+)$/)
  if (match) {
    return { agentName: match[1], index: parseInt(match[2], 10) }
  }
  return { agentName: tmuxName, index: 0 }
}

/**
 * Compute tmux session name from agent name and session index
 * Examples:
 *   ("website", 0) → "website"
 *   ("website", 1) → "website_1"
 *   ("23blocks-apps-backend", 0) → "23blocks-apps-backend"
 *   ("23blocks-apps-backend", 2) → "23blocks-apps-backend_2"
 */
export function computeSessionName(agentName: string, index: number): string {
  return index === 0 ? agentName : `${agentName}_${index}`
}

/**
 * Compute tmux session name for a companion call fork.
 * Uses double underscore to avoid collision with multi-brain `_N` suffix.
 */
export function computeCallSessionName(agentName: string): string {
  return `${agentName}__call`
}

/**
 * Check if a tmux session name is a companion call fork.
 */
export function isCallSession(tmuxName: string): boolean {
  return tmuxName.endsWith('__call')
}

/**
 * Derive display info from agent name for UI hierarchy
 * Splits on hyphens to create tags + shortName
 * Examples:
 *   "website" → { tags: [], shortName: "website" }
 *   "23blocks-apps-website" → { tags: ["23blocks", "apps"], shortName: "website" }
 */
export function parseNameForDisplay(name: string): { tags: string[]; shortName: string } {
  const segments = name.split(/-/).filter(s => s.length > 0)
  if (segments.length === 1) {
    return { tags: [], shortName: segments[0] }
  }
  return {
    tags: segments.slice(0, -1),
    shortName: segments[segments.length - 1]
  }
}

// ============================================================================
// Agent Session (Multi-Brain Support)
// ============================================================================

/**
 * A single session belonging to an agent
 * Agents can have multiple sessions acting as specialized "brains"
 */
export interface AgentSession {
  index: number                     // 0, 1, 2... (0 = primary/coordinator)
  status: 'online' | 'offline'      // Runtime: is tmux session alive?
  workingDirectory?: string         // Override agent's default working directory
  role?: string                     // Future: "coordinator", "backend", "frontend"
  createdAt?: string                // When session was created
  lastActive?: string               // Last activity timestamp
}

// ============================================================================
// Agent Interface
// ============================================================================

/**
 * An agent's voice, the same wherever it goes. `local` is speech made on the host with local models, at no cost; `elevenlabs` is
 * the paid service. Never a key: keys belong to the host.
 */
export const AGENT_VOICE_ENGINES = ['local', 'elevenlabs'] as const
/** simple: one session. lola: one session on the lolabot framework. jarvis: a composite agent, the main session plus brain parts (lib/agent-brain.mjs; the parts come from the private Jarvis module, lib/jarvis-module.mjs) */
export type AgentType = 'simple' | 'lola' | 'jarvis'
/** A built-in type, or the name of a custom type installed on the host (lib/agent-types.mjs) */
export type RequestedAgentType = AgentType | (string & {})
export interface AgentBrain {
  cerebellum?: 'when-used' | 'always' // the fast part that talks at the agent's devices; 'always' keeps it warm
}

export interface AgentVoice {
  engine: (typeof AGENT_VOICE_ENGINES)[number]
  voiceId?: string              // The engine's name for the voice; empty means its default
  hearingLanguage?: string      // what it hears on every medium (BCP 47: en, es, pt-BR); English when unset
  localVoiceId?: string         // ElevenLabs agents: the local (Kokoro) voice that finishes a reply when ElevenLabs fails; empty means af_heart
}

type MemberFields = Pick<Agent, 'kind' | 'platform' | 'registrationStatus'> & { metadata?: Record<string, any> }

/** 'agent' or 'assistant'. `metadata.kind` is how an assistant that registered before the field existed says it. */
export function memberKind(a: MemberFields): 'agent' | 'assistant' {
  return (a.kind || a.metadata?.kind) === 'assistant' ? 'assistant' : 'agent'
}

export function memberPlatform(a: MemberFields): string | undefined {
  return a.platform || (typeof a.metadata?.platform === 'string' ? a.metadata.platform : undefined)
}

/** Nothing may start here: an assistant has no terminal, stream or wake, and a pending registration is not a member yet. */
export function cannotBeStarted(a: MemberFields): boolean {
  return memberKind(a) === 'assistant' || a.registrationStatus === 'pending'
}

/**
 * An agent as the listing returns it: the stored record plus what the listing computes while it runs. Never stored
 * (lib/agent-registry storedAgent drops these), so a load-modify-save cannot write a stale verdict back as fact.
 */
export interface AgentView extends Agent {
  credentialCheck?: CredentialCheck // what its session signs in with, against the profile
  mcpState?: AgentMcpState // its own MCP servers: what the running program lacks, and a pending restart
  sharedFolder?: { pid: number; where: string }[] // more than one Claude program runs in its folder
  credentialLogin?: CredentialLogin // for a host-login or config-dir profile: the account that login is
  inMeeting?: string // while the agent is in a meeting room (F116): the room
  /** A remote agent whose machine reports what it does (F151); the same object as `remote` in the activity feed */
  remoteState?: import('@/services/shared-state').RemoteState
  /** Why a remote agent has no remoteState (#1312) */
  remoteStateMissing?: import('@/services/shared-state').RemoteStateMissing
  activeDevice?: { key: string; name: string } // F083: which of its ADP devices is active, from the agent's own host
  /** The one verdict every view renders (lib/agent-runtime-kind.mjs lifecycleOf) */
  lifecycle?: AgentLifecycle
  session?: AgentSessionStatus   // Live tmux session status
  isOrphan?: boolean             // True if session exists but agent was auto-registered
}

export interface Agent {
  // Identity
  id: string                    // Unique identifier (UUID)
  name: string                  // Agent identity (e.g., "23blocks-apps-website")
  label?: string                // Optional display override (rarely used)
  title?: string                // What the agent is, as people say it ("AI Maestro product owner"); shown after the label
  avatar?: string               // Avatar URL or emoji (e.g., "🤖", "https://...")
  voice?: AgentVoice
  type?: AgentType               // Missing means 'simple'
  customType?: string            // A custom type built on `type` (lib/agent-types.mjs); a host without it runs the agent as `type`
  brain?: AgentBrain            // A Jarvis agent's parts; other types have none
  /** Which account or key the agent calls its model with (#65). Unset = the host's own login. */
  credential?: AgentCredential
  credentialSwitch?: CredentialSwitch // F128: the last automatic move to a fallback credential
  /** Its own MCP servers (docs/design/per-agent-mcp-config.md), applied at program start. Vault names only, never a token */
  mcp?: AgentMcp
  /** What its program was started with (per-agent MCP config, step 2): a hash of names, URLs and token presence, never a value */
  mcpApplied?: AgentMcpApplied
  crashRestarts?: string[]           // F044: automatic restarts after a crash in the last 30 minutes (ISO times)
  crashFailedAt?: string             // F044: set after too many crashes; no more automatic restarts until the program runs again
  /** F103: paired devices that speak for one person, by device key. Set by the operator only; a device can never claim it */
  devicePeople?: Record<string, DevicePerson>
  /** F129: Wi-Fi networks for the agent's boards, in priority order. `secret` names the vault entry holding the password; open networks have none */
  deviceNetworks?: DeviceNetwork[]
  kind?: 'agent' | 'assistant'  // Missing means 'agent'. An assistant connects over AMP only: no terminal, stream or wake
  platform?: string             // Where an assistant lives ("muse", "grok", or free text)
  registrationStatus?: 'pending' // Set only while a new AMP registration waits for the owner; missing means a full member

  // AMP Identity (cryptographic identity for messaging)
  ampIdentity?: AMPAgentIdentity

  // Working Directory (agent-level default)
  workingDirectory?: string     // Default working directory for sessions

  // Claude Code native session id (from the hook payload on SessionStart).
  // Enables transcript lookup (~/.claude/projects/<proj>/<id>.jsonl), native
  // `claude --resume <id>`, and OTLP/session telemetry correlation.
  claudeSessionId?: string

  // How the agent is run when it runs: its terminal (tmux) or a streaming (Agent SDK) session. Only one
  // runs at a time; the server refuses to start one while the other is live. Set by the mode switch.
  runtimeMode?: 'terminal' | 'streaming'
  // How it was last seen running. Kept after it stops: a stopped outside agent and a hibernated one look alike.
  lastRuntime?: 'terminal' | 'streaming' | 'outside'
  // When the last mode switch stopped the previous mode (ISO). Its conversation was confirmed stopped then,
  // so the next mode may resume it even though it was written to moments ago.
  runtimeSwitchedAt?: string

  // Sessions (zero or more, Phase 1: max 1)
  sessions: AgentSession[]      // Active/historical sessions for this agent

  // DEPRECATED: alias - use 'name' instead (kept temporarily for migration)
  alias?: string

  // Host (where the agent lives)
  hostId: string                // Host identifier (e.g., "local", "mac-mini")
  hostName?: string             // Human-readable host name
  hostUrl?: string              // Host URL for API/WebSocket (e.g., "http://100.80.12.6:23000")
  isSelf?: boolean              // Whether agent is on the same host as the dashboard

  // Metadata
  program: string               // AI program (e.g., "Claude Code", "Codex", "Cursor")
  model?: string                // Model version (e.g., "Opus 4.1", "GPT-4")
  taskDescription: string       // What this agent is working on
  programArgs?: string          // CLI arguments passed to the program on launch (e.g., "--continue --chrome")
  programKind?: 'copilot'       // Says what the program is when `program` is a launcher script (a wrapper that runs copilot)
  copilotHome?: string          // The agent's own COPILOT_HOME (absolute, or ~/...), when it runs Copilot with a private one
  launchOptions?: Record<string, string | boolean>  // The tool's declared launch choices (lib/launch-options): model, effort, resume...
  permissionMode?: AgentPermissionMode  // Trust level for agent autonomy (default: 'supervised')
  launchCount?: number          // Number of times agent has been woken/launched (0 = never launched)
  tags?: string[]               // Optional tags (e.g., ["backend", "api", "typescript"])
  capabilities?: string[]       // Technical capabilities (e.g., ["typescript", "postgres"])

  // Ownership, Role & Team
  owner?: string                // Owner name or email
  role?: AgentRole              // Messaging role: 'manager' | 'chief-of-staff' | 'member' (default: 'member')
  /**
   * Who the agent reports to. A person (the name or email they go by) and/or another agent (its id, on any host).
   * An agent should have at least one. Validated by lib/agent-manager.ts; `owner` is older, free text, and can name either.
   */
  humanManager?: string
  managerAgentId?: string
  team?: string                 // Team name (e.g., "Backend Team", "23blocks")

  // Documentation
  documentation?: AgentDocumentation

  // Performance & Cost Tracking
  metrics?: AgentMetrics

  // Custom flexible metadata
  metadata?: Record<string, any>  // User-defined key-value pairs

  // Deployment configuration
  deployment: AgentDeployment

  // Tools (what the agent uses to work)
  tools: AgentTools

  // State
  status: AgentStatus
  createdAt: string
  lastActive: string

  // Preferences
  preferences?: AgentPreferences

  // Skills (composable capabilities)
  skills?: AgentSkillsConfig

  // Hooks (lifecycle event automation)
  hooks?: AgentHooks

  // Mesh awareness: when true (default), a short mesh-protocol primer is
  // prepended to the agent's on-wake prompt hook, giving the agent enough
  // context to know it's in an AI Maestro mesh and how to message peers.
  // Set to false to opt out (sandboxed/test agents, agents that should not
  // know about the mesh, etc.).
  meshAware?: boolean

  // Runtime type (default: 'tmux') — future: 'docker' | 'api' | 'direct'
  runtime?: 'tmux' | 'docker' | 'api' | 'direct'

  // Runtime state (set by API, not persisted)
  _cached?: boolean              // True if loaded from cache (remote host unreachable)
  messagesHeldSince?: number     // Message notices wait since then (ms): unsent text or a question is in its terminal
  hostOldVersion?: string        // Its host speaks an older mesh protocol (that version): status unknown

  // AMP Registration Status (Phase 2: AMP Protocol)
  ampRegistered?: boolean        // True if agent was registered via AMP protocol

  // Soft-delete: when set, agent is marked as deleted but data is preserved for restore
  deletedAt?: string             // ISO timestamp when soft-deleted, undefined = active
}

export type DeploymentType = 'local' | 'cloud'

export interface SandboxMount {
  hostPath: string                  // Absolute path on host (e.g., /home/user/code/project)
  containerPath: string             // Absolute path inside container (e.g., /workspace/project)
  readOnly?: boolean                // Default false; sets `:ro` on the docker bind
}

export interface SandboxConfig {
  mounts?: SandboxMount[]           // Bind mounts applied at container creation
}

export interface AgentDeployment {
  type: DeploymentType              // Where the agent is running

  // Local deployment details
  local?: {
    hostname: string                // Machine hostname
    platform: string                // OS platform (darwin, linux, win32)
  }

  // Cloud deployment details (container-based agents)
  cloud?: {
    // 'remote': an agent in another machine, driven through its own HTTP API (lib/remote-agent-client.ts)
    provider: 'aws' | 'gcp' | 'digitalocean' | 'azure' | 'local-container' | 'remote'
    region?: string
    instanceType?: string
    instanceId?: string
    publicIp?: string
    apiEndpoint?: string
    websocketUrl: string              // WebSocket URL to container (e.g., ws://localhost:46000/term or wss://agent.aws.com/term)
    healthCheckUrl?: string           // Health check endpoint (e.g., http://localhost:46000/health)
    containerName?: string            // Docker container name
    status?: 'provisioning' | 'running' | 'stopped' | 'error'
    runtime?: string                  // Runtime variant (e.g., 'ec2-native', 'ecs-fargate')
    // provider 'remote' only. The registry holds vault entry NAMES, never a token's value.
    apiUrl?: string                   // The agent server's HTTP base (e.g., http://10.0.0.5:23000)
    tokenSecret?: string              // Vault entry with the bearer this host presents to the agent
    hostTokenSecret?: string          // Vault entry with the bearer the agent presents to this host (heartbeat)
  }

  // Sandbox configuration (currently consumed by cloud/container deployments)
  sandbox?: SandboxConfig
}

export interface AgentTools {
  // Session tool (tmux terminal)
  session?: SessionTool

  // Email tool (for async communication)
  email?: EmailTool

  // AMP tool (inter-agent messaging via AMP protocol)
  amp?: AMPTool

  // Cloud tool (for autonomous work)
  cloud?: CloudTool

  // Git repositories the agent works with
  repositories?: Repository[]

  // Future tools can be added here
  // slack?: SlackTool
  // github?: GitHubTool
  // etc.
}

/**
 * Git repository that an agent works with
 * Used for portable agent transfer - repos can be cloned on new hosts
 */
export interface Repository {
  name: string                    // Friendly name (e.g., "crm-api")
  remoteUrl: string               // Git remote URL (e.g., "git@github.com:23blocks/crm-api.git")
  localPath: string               // Local path where cloned (e.g., "/Users/juan/projects/crm-api")
  defaultBranch?: string          // Default branch (e.g., "main", "master")
  currentBranch?: string          // Current checked out branch
  lastCommit?: string             // Last commit hash
  lastSynced?: string             // When repo was last fetched/pulled (ISO timestamp)
  isPrimary?: boolean             // Is this the primary/main repo for the agent
}

export interface SessionTool {
  tmuxSessionName: string       // Full tmux session name (e.g., "23blocks-apps-pronghub")
  workingDirectory: string      // Preferred working directory
  status: 'running' | 'stopped'
  createdAt: string
  lastActive?: string
}

/**
 * Email address identity for an agent
 * AI Maestro stores identity only - routing/transport is handled by external gateways
 */
export interface EmailAddress {
  address: string                       // Full email: "titania@23blocks.23smartagents.com"
  primary?: boolean                     // Primary address for this agent
  displayName?: string                  // Friendly name: "Titania"
  metadata?: Record<string, string>     // Arbitrary metadata for consumers (e.g., gateway config)
}

/**
 * Email tool configuration for an agent
 * Supports multiple email addresses per agent with global uniqueness enforcement
 */
export interface EmailTool {
  enabled: boolean
  addresses: EmailAddress[]

  // DEPRECATED: Legacy single-address fields (kept for migration)
  // Remove after all agents migrated to addresses[]
  address?: string              // @deprecated Use addresses[] instead
  provider?: 'local' | 'smtp'   // @deprecated Gateway concern, not identity
}

// ============================================================================
// AMP Address Types
// ============================================================================

/**
 * An AMP address identity for an agent
 * Like email addresses but for inter-agent messaging via AMP protocol
 */
export interface AMPAddress {
  address: string              // "alice@acme.aimaestro.local"
  provider: string             // "aimaestro.local" or "crabmail.ai"
  type: 'local' | 'cloud'     // UI marker: local (free) vs cloud (paid provider)
  primary?: boolean
  tenant?: string
  registeredAt?: string
  displayName?: string
  metadata?: Record<string, string>
}

/**
 * AMP tool configuration for an agent
 * Supports multiple AMP addresses per agent (local + external providers)
 */
export interface AMPTool {
  enabled: boolean
  addresses: AMPAddress[]
}

export interface CloudTool {
  provider: 'modal' | 'aws' | 'gcp' | 'local'
  instanceId?: string
  enabled: boolean
  // Additional config can be added later
}

export interface AgentPreferences {
  defaultWorkingDirectory?: string
  autoStart?: boolean           // Auto-start session on AI Maestro startup
  notificationLevel?: 'all' | 'urgent' | 'none'
  hibernateAfterIdleHours?: number | null  // F073: hibernate when idle this many hours (1-168); unset or 0 = never
  wakeOnMessage?: boolean       // F073: start the agent when a message or a board instruction finds it asleep (hibernated, no session)
  externalPull?: boolean        // F169: the host pulls the agent's outside AMP registrations (on unless false)
}

export interface AgentDocumentation {
  description?: string          // Detailed description of the agent's purpose
  runbook?: string              // URL to runbook or operational docs
  wiki?: string                 // URL to wiki or knowledge base
  notes?: string                // Free-form notes about the agent
  links?: Array<{               // Additional related links
    title: string
    url: string
    description?: string
  }>
}

export interface AgentMetrics {
  // Performance metrics
  totalSessions?: number        // Total sessions created
  totalMessages?: number        // Total messages sent
  totalTasksCompleted?: number  // Tasks completed (user-tracked)
  uptimeHours?: number          // Total uptime in hours
  averageResponseTime?: number  // Average response time in ms

  // Cost tracking
  totalApiCalls?: number        // Total API calls made
  totalTokensUsed?: number      // Total tokens consumed
  estimatedCost?: number        // Estimated cost in USD
  lastCostUpdate?: string       // When cost was last updated (ISO timestamp)

  // Custom performance metrics
  customMetrics?: Record<string, number | string>
}

export type AgentStatus = 'active' | 'idle' | 'offline' | 'deleted'

/**
 * Agent role for messaging policy and team hierarchy
 * - manager: Unrestricted messaging, one per host. Interface with the user.
 * - chief-of-staff: Gateway for a closed team. Routes messages in/out.
 * - member: Default. In closed teams, can only message teammates + COS + manager.
 */
export type AgentRole = 'manager' | 'chief-of-staff' | 'member'

/**
 * Simplified agent for listings
 */
export interface AgentSummary {
  id: string
  name: string                  // Agent identity (was alias)
  label?: string                // Optional display override (was displayName)
  avatar?: string               // Avatar URL or emoji
  kind?: 'agent' | 'assistant'
  platform?: string
  role?: AgentRole              // Messaging role
  hostId: string                // Host where agent lives
  hostUrl?: string              // Host URL for API calls
  status: AgentStatus
  lastActive: string
  sessions: AgentSession[]      // Session(s) with their status
  deployment?: AgentDeployment  // Deployment configuration (needed for icon display)
  // Soft-delete: when set, agent is marked as deleted but data is preserved
  deletedAt?: string            // ISO timestamp when soft-deleted, undefined = active
  // DEPRECATED: for backward compatibility during migration
  alias?: string
  displayName?: string
  currentSession?: string       // First online session name (deprecated, use sessions[0])
}

/**
 * Agent creation request
 */
export interface CreateAgentRequest {
  id?: string                   // Client-provided UUID (offline-first). Generated if not provided.
  /** B048: make workingDirectory ("~" = this host's home) with the starter files, here where the agent runs */
  createFolder?: boolean
  /** With createFolder: the Claude permission profile written to .claude/settings.local.json */
  permissions?: 'full' | 'messaging'
  name: string                  // Agent identity (was alias)
  label?: string                // Optional display override (was displayName)
  avatar?: string
  kind?: 'agent' | 'assistant'
  platform?: string
  registrationStatus?: 'pending'
  program: string
  model?: string
  taskDescription: string
  programArgs?: string          // CLI arguments passed to the program on launch
  programKind?: 'copilot'       // What `program` is when it is a launcher script
  copilotHome?: string          // The agent's own COPILOT_HOME (absolute, or ~/...)
  launchOptions?: Record<string, string | boolean>  // The tool's declared launch choices (lib/launch-options)
  permissionMode?: AgentPermissionMode  // Trust level (default: 'supervised')
  credential?: AgentCredential  // Which account or key it uses (#65); vault names only
  type?: RequestedAgentType     // a built-in or installed custom type; 'jarvis' starts with the cerebellum on, when a device is used
  brain?: AgentBrain
  tags?: string[]
  workingDirectory?: string
  runtime?: 'tmux' | 'docker' | 'api' | 'direct'
  createSession?: boolean       // Auto-create tmux session
  sessionIndex?: number         // Session index to create (default 0)
  deploymentType?: DeploymentType // Where to deploy (local or cloud)
  // A remote agent (provider 'remote'): apiUrl, optional websocketUrl, and ampPublicKey (made in its machine; the
  // host registers it with AMP and does not store it here). Vault names are derived, never given.
  // Checked by validateRemoteDeployment (lib/remote-agent-client.ts)
  deployment?: { type?: DeploymentType; cloud?: Record<string, unknown> }
  hostId?: string               // Target host for agent creation (defaults to 'local')
  owner?: string
  role?: AgentRole              // Messaging role (default: 'member')
  humanManager?: string         // A person this agent reports to (defaults to the owner)
  managerAgentId?: string       // An agent this agent reports to
  team?: string
  documentation?: AgentDocumentation
  metadata?: Record<string, any>
  hooks?: AgentHooks             // Lifecycle hooks (e.g., on-wake)
  // DEPRECATED: for backward compatibility
  alias?: string
  displayName?: string
}

/**
 * Agent update request
 */
/** The person a paired device speaks for (F103). The name is a snapshot: the person's record may live on another host */
export interface DeviceNetwork {
  ssid: string
  secret?: string
}

export interface DevicePerson {
  personId: string
  name: string
}

/** running: tmux, streaming or outside now. hibernated: ran in AI Maestro before. stopped-outside: last ran outside. */
export type AgentLifecycle = 'running' | 'hibernated' | 'stopped-outside' | 'never-run'

export interface UpdateAgentRequest {
  voice?: AgentVoice | null     // null clears it
  type?: RequestedAgentType
  brain?: AgentBrain | null     // null clears it
  credential?: AgentCredential | null // null = the host's own login
  devicePeople?: Record<string, DevicePerson> | null // the whole map; null clears it
  deviceNetworks?: DeviceNetwork[] | null // set only by services/agent-devices-service.ts; PATCH drops it
  name?: string                 // Update agent identity (was alias)
  label?: string                // Update display override (was displayName)
  title?: string | null         // null or '' clears it
  runtimeMode?: 'terminal' | 'streaming'  // Set only by the mode switch and wake; PATCH drops it
  lastRuntime?: 'terminal' | 'streaming' | 'outside'  // Set only by the agent listing; PATCH drops it
  runtimeSwitchedAt?: string               // Set only by the mode switch; PATCH drops it
  registrationStatus?: 'pending'           // Set only by registration and approval; PATCH drops it
  kind?: 'agent' | 'assistant'             // Set only at registration; PATCH drops it
  avatar?: string
  model?: string
  taskDescription?: string
  program?: string              // Set by wake-and-remember (F040); validated by resolveProgramCommand at launch
  programArgs?: string          // CLI arguments passed to the program on launch
  programKind?: 'copilot' | null  // null clears
  copilotHome?: string | null   // null clears
  launchOptions?: Record<string, string | boolean>  // Set by wake-and-remember (F040); validated by lib/launch-options
  permissionMode?: AgentPermissionMode  // Update trust level
  tags?: string[]
  owner?: string
  role?: AgentRole              // Update messaging role
  humanManager?: string | null  // null or '' clears it; an agent must keep at least one manager
  managerAgentId?: string | null
  team?: string
  workingDirectory?: string     // Update default working directory
  documentation?: Partial<AgentDocumentation>
  metadata?: Record<string, any>
  preferences?: Partial<AgentPreferences>
  hooks?: AgentHooks             // Update lifecycle hooks
  // DEPRECATED: for backward compatibility
  alias?: string
  displayName?: string
}

/**
 * Agent metrics update request
 */
export interface UpdateAgentMetricsRequest {
  totalSessions?: number
  totalMessages?: number
  totalTasksCompleted?: number
  uptimeHours?: number
  averageResponseTime?: number
  totalApiCalls?: number
  totalTokensUsed?: number
  estimatedCost?: number
  customMetrics?: Record<string, number | string>
}

/**
 * Live session status (runtime tmux state)
 * Note: hostId/hostName/hostUrl are now on Agent directly
 */
export interface AgentSessionStatus {
  status: 'online' | 'offline'
  tmuxSessionName?: string        // Actual tmux session name if online
  workingDirectory?: string       // Current working directory
  lastActivity?: string           // Last activity timestamp (ISO)
  windows?: number                // Number of tmux windows
  // GAP6 FIX: Include host context for distributed agents
  hostId?: string                 // Host ID where session runs (e.g., 'local', 'mac-mini')
  hostName?: string               // Human-readable host name
  standalone?: boolean            // Agent registered via heartbeat, with no tmux session history
  /**
   * How the agent runs right now: 'terminal' (its tmux session), 'streaming' (an SDK session on the
   * server), 'outside' (its own terminal or app, reachable only by AMP), or null when nothing runs.
   * A feature picks its transport from this: type into the pane only for 'terminal'.
   */
  runtime?: 'terminal' | 'streaming' | 'outside' | null
  /** How the agent last ran, whether it runs now or not; null when it never ran. See lastRuntimeOf. */
  lastRuntime?: 'terminal' | 'streaming' | 'outside' | null
}

/**
 * @deprecated Use Agent instead. UnifiedAgent is now just an alias.
 * Agent now includes session, isOrphan, and _cached directly.
 */
export type UnifiedAgent = AgentView

/**
 * Statistics about agents from a host
 */
export interface AgentStats {
  total: number
  online: number
  offline: number
  orphans: number
  newlyRegistered: number
}

/**
 * Host information returned with agent data
 */
export interface AgentHostInfo {
  id: string
  name: string
  url?: string
  /** True if this is the host serving the dashboard */
  isSelf?: boolean
}

/**
 * Response from GET /api/agents
 * Each AI Maestro instance returns its own agents with this structure.
 * Frontend aggregates across multiple hosts.
 */
export interface AgentsApiResponse {
  agents: UnifiedAgent[]
  stats: AgentStats
  hostInfo: AgentHostInfo
}

// ============================================================================
// Email Identity Types
// ============================================================================

/**
 * Entry in the email index - maps email address to agent identity
 * Used by external gateways to build routing tables
 */
export interface EmailIndexEntry {
  agentId: string
  agentName: string
  hostId: string
  hostUrl?: string  // URL to reach the host (for federated lookups)
  displayName?: string
  primary: boolean
  metadata?: Record<string, string>
}

/**
 * Response from federated email-index query
 * Includes metadata about which hosts were queried
 */
export interface FederatedEmailIndexResponse {
  emails: EmailIndexResponse
  meta: {
    federated: true
    hostsQueried: number
    hostsSucceeded: number
    hostsFailed: string[]  // IDs of hosts that failed
    queryTime: number      // ms
  }
}

/**
 * Response from GET /api/agents/email-index
 * Maps email addresses to agent identity
 */
export type EmailIndexResponse = Record<string, EmailIndexEntry>

/**
 * Request to add an email address to an agent
 * POST /api/agents/:id/email/addresses
 */
export interface AddEmailAddressRequest {
  address: string
  displayName?: string
  primary?: boolean
  metadata?: Record<string, string>
}

/**
 * Error response when email address is already claimed
 */
export interface EmailConflictError {
  error: 'conflict'
  message: string
  claimedBy: {
    agentName: string
    hostId: string
  }
}

// ============================================================================
// AMP Address API Types
// ============================================================================

/**
 * Request to add an AMP address to an agent
 * POST /api/agents/:id/amp/addresses
 */
export interface AddAMPAddressRequest {
  address: string
  provider: string
  type: 'local' | 'cloud'
  tenant?: string
  primary?: boolean
  displayName?: string
  metadata?: Record<string, string>
}

/**
 * Entry in the AMP address index - maps AMP address to agent identity
 */
export interface AMPAddressIndexEntry {
  agentId: string
  agentName: string
  hostId: string
  provider: string
  type: 'local' | 'cloud'
}

// ============================================================================
// Webhook Subscription Types
// ============================================================================

/**
 * Webhook event types (docs/design/webhook-events.md)
 */
export type WebhookEventType =
  | 'agent.email.changed'
  | 'agent.created'
  | 'agent.deleted'
  | 'agent.updated'
  | 'agent.needs_you.started'
  | 'agent.needs_you.ended'
  | 'person.message.received'

/**
 * Webhook subscription
 */
export interface WebhookSubscription {
  id: string
  url: string
  events: WebhookEventType[]
  secret: string                    // For HMAC signature verification (hidden in API responses)
  description?: string              // Optional user description
  status?: 'active' | 'inactive'    // Webhook status based on delivery health
  createdAt: string
  lastDeliveryAt?: string
  lastDeliveryStatus?: 'success' | 'failed'
  failureCount?: number
}

/**
 * Request to create a webhook subscription
 * POST /api/webhooks
 */
export interface CreateWebhookRequest {
  url: string
  events: WebhookEventType[]
  description?: string              // Optional description
  secret?: string                   // Optional - API generates if not provided
}

/**
 * Webhook payload for email changes
 */
export interface WebhookEmailChangedPayload {
  event: 'agent.email.changed'
  timestamp: string
  agent: {
    id: string
    name: string
    hostId: string
  }
  changes: {
    added: string[]
    removed: string[]
    current: string[]
  }
}

/**
 * Webhook payload for agent lifecycle events
 */
export interface WebhookAgentPayload {
  event: 'agent.created' | 'agent.deleted' | 'agent.updated'
  timestamp: string
  agent: {
    id: string
    name: string
    hostId: string
  }
}

/** An agent waits for a person, or no longer does. Never why: no question, command or message text */
export interface WebhookNeedsYouPayload {
  event: 'agent.needs_you.started' | 'agent.needs_you.ended'
  timestamp: string
  /** Absent when a person, not an agent, sent what waits for approval */
  agent?: { id: string; name: string; hostId: string }
  /** id: the same at the start and the end; for an approval, the AMP quarantine_id. result: only when an approval ended */
  need: { id: string; kind: 'agent' | 'approval'; result?: 'approved' | 'rejected' | 'expired' }
}

/** A message is in a person's mailbox on this host. Never its subject or text */
export interface WebhookPersonMessagePayload {
  event: 'person.message.received'
  timestamp: string
  personId: string
  messageId: string
  /** The sender's AMP address */
  from: string
  agent?: { id: string; name: string; hostId: string }
}

export type WebhookPayload = WebhookEmailChangedPayload | WebhookAgentPayload | WebhookNeedsYouPayload | WebhookPersonMessagePayload

// ============================================================================
// Email Domains
// ============================================================================

/**
 * An email domain that agents can use for email addresses.
 * Domains are global (shared by all agents on this host).
 */
export interface EmailDomain {
  id: string                    // UUID
  domain: string                // e.g., "23smartagents.com"
  description?: string          // Optional friendly description
  createdAt: string             // ISO timestamp
  isDefault?: boolean           // Mark one as default for quick selection
}

/**
 * Request to create a new email domain
 * POST /api/domains
 */
export interface CreateDomainRequest {
  domain: string
  description?: string
  isDefault?: boolean
}

/**
 * An agent's credential profile (#65). Values never live here: `secret` is the NAME of a vault entry, read at launch.
 * - host-login: the user-level /login of the host (the default, shared by every agent on the host)
 * - oauth-token: a subscription token from `claude setup-token` (CLAUDE_CODE_OAUTH_TOKEN)
 * - api-key: an Anthropic API key (ANTHROPIC_API_KEY)
 * - gateway: a bearer token for a compatible gateway (ANTHROPIC_AUTH_TOKEN + baseUrl, optional model)
 * - config-dir: a separate CLAUDE_CONFIG_DIR logged in to another account
 * `account` is a label for people (whose account or plan this is); it is shown, never used.
 */
/** The live check (#65 part 2): the running session's sign-in against the agent's profile */
/** The account a Claude login is (`claude auth status`), for a host-login or config-dir profile. Never a token */
export interface CredentialLogin { email?: string; orgName?: string; plan?: string }

export interface CredentialCheck { state: 'match' | 'unverified' | 'mismatch'; detail: string; at: string }

/** One of an agent's own MCP servers. `auth.bearerSecret` names a vault entry; `owner` is who wrote it (module:<name> or api) */
export interface AgentMcpServer {
  name: string
  url: string
  auth?: { bearerSecret: string }
  owner: string
}

export interface AgentMcp {
  servers: AgentMcpServer[]
  updatedAt?: string
}

/** Why a start left a server out: its token is missing (vault entry or token file), its `.url` file names another URL, or the entry is invalid */
export interface AgentMcpOmitted { name: string; reason: 'token' | 'url' | 'invalid' }

/** Recorded at each start: `hash` of the set it started with (agent-mcp-service mcpHash), and what that start could not apply */
export interface AgentMcpApplied {
  hash: string
  omitted?: AgentMcpOmitted[]
  /** The remote agent server does not report the mcp-config feature: it started without the servers */
  tooOld?: true
  /** The program cannot take per-agent servers (lib/mcp-render.mjs MCP_KINDS) */
  unsupported?: true
  /** When the MCP restart stopped the program and could not start it again (cleared by the next start) */
  restartFailed?: string
}

/** The MCP line on an agent card, from the server only (listAgents): what the last start left out, and a pending restart */
export interface AgentMcpState extends Omit<AgentMcpApplied, 'hash'> {
  /** The record changed since the program started: it restarts when idle (services/mcp-restart-service.ts) */
  pending?: true
  /** The record changed, and this program does not restart by itself: restart the agent to apply */
  manual?: true
}

export interface AgentCredential {
  kind: 'host-login' | 'oauth-token' | 'api-key' | 'gateway' | 'config-dir'
  secret?: string
  baseUrl?: string
  model?: string
  dir?: string
  account?: string
  /** F128: vault names this agent may move to when its account hits a usage limit, in order. Only these, ever */
  fallback?: string[]
}

/** F128: the last automatic move to a fallback credential (names only) */
export interface CredentialSwitch { at: string; from: string; to: string; reason: string; resetsAt?: string }
