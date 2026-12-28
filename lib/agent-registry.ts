import fs from 'fs'
import { REMOTE_PROVIDER, validateRemoteDeployment, type RemoteCloudConfig } from '@/lib/remote-agent-client'
import path from 'path'
import os from 'os'
import { hostAuthHeaders } from '@/lib/access-token.mjs'
import { migrateExperiments, typeFields } from './agent-brain.mjs'
import { applyTypeSkills, installedBases } from './agent-types.mjs'
import { v4 as uuidv4 } from 'uuid'
import type { Agent, AgentView, AgentSummary, AgentSession, CreateAgentRequest, UpdateAgentRequest, UpdateAgentMetricsRequest, DeploymentType, AgentCredential, AgentType, AgentMcpServer } from '@/types/agent'
import { parseSessionName, computeSessionName, memberKind, memberPlatform } from '@/types/agent'
import { getSelfHost, getSelfHostId, getHostById, isSelf } from '@/lib/hosts-config'
import { agentsNamed } from '@/lib/mesh-directory'
import { renameInIndex, removeFromIndex, updateIndex } from '@/lib/amp-inbox-writer'
import { invalidateAgentCache } from '@/lib/messageQueue'
import { sessionExistsSync, killSessionSync, renameSessionSync } from '@/lib/agent-runtime'
import { pruneAgentBackups } from '@/lib/agent-backup-retention'
import { computeHash, getGenderFromHash, getAvatarUrl } from '@/lib/hash-utils'
import { writeFileAtomicSync } from '@/lib/atomic-write.mjs'
import { emitAgentEvent } from '@/lib/webhook-service'

const AIMAESTRO_DIR = path.join(os.homedir(), '.aimaestro')
const AGENTS_DIR = path.join(AIMAESTRO_DIR, 'agents')
const REGISTRY_FILE = path.join(AGENTS_DIR, 'registry.json')
// The registry's shape version, kept beside it: registry.json stays a plain list, which the hook and scripts read
const SCHEMA_FILE = path.join(AGENTS_DIR, 'registry.schema.json')
export const REGISTRY_SCHEMA = 1

// Real names containing "IA" (feminine) or "AI" (masculine) to match avatar gender
const FEMALE_NAMES = [
  'Maria', 'Sofia', 'Lucia', 'Julia', 'Natalia', 'Olivia', 'Victoria', 'Valeria',
  'Cecilia', 'Emilia', 'Amelia', 'Patricia', 'Sylvia', 'Lydia', 'Gloria',
  'Virginia', 'Eugenia', 'Aurelia', 'Daria', 'Flavia', 'Livia', 'Nadia', 'Ophelia',
  'Saskia', 'Talia', 'Alicia', 'Anastasia', 'Antonia', 'Dahlia', 'Giulia', 'Octavia',
  'Tatiana', 'Xenia', 'Aria', 'Mia', 'Kaia', 'Gia', 'Laetitia', 'Cynthia',
  'Titania', 'Acacia', 'Cassia', 'Cordelia', 'Fuchsia', 'Honoria', 'Lavinia', 'Luciana',
]
const MALE_NAMES = [
  'Kai', 'Nikolai', 'Malachi', 'Cain', 'Blaine', 'Zain', 'Aidan', 'Rainer',
  'Gaius', 'Caius', 'Daire', 'Jairus', 'Zaire', 'Jair', 'Malakai', 'Raiden',
  'Craig', 'Aiken', 'Kaine', 'Zaiden', 'Caiden', 'Faisal', 'Naim', 'Chaim',
  'Blaise', 'Raimundo', 'Kairo', 'Saif', 'Raine', 'Dailey', 'Aindrea', 'Laird',
  'Rais', 'Aime', 'Baird', 'Cais', 'Daimhin', 'Ephraim', 'Germain', 'Haim',
]

/**
 * Determine gender from agent ID (convenience wrapper)
 */
function getGenderFromId(agentId: string): 'male' | 'female' {
  return getGenderFromHash(computeHash(agentId))
}

/**
 * Generate avatar URL from agent ID (delegates to shared hash-utils)
 */
function generateAvatarUrl(agentId: string): string {
  return getAvatarUrl(agentId)
}

/**
 * Get all used labels and avatars for a specific host
 */
function getUsedLabelsAndAvatars(hostId: string): { labels: Set<string>, avatars: Set<string> } {
  const agents = loadAgents().filter(a => !a.deletedAt)
  const labels = new Set<string>()
  const avatars = new Set<string>()

  for (const agent of agents) {
    if (agent.hostId === hostId) {
      if (agent.label) labels.add(agent.label)
      if (agent.avatar) avatars.add(agent.avatar)
    }
  }

  return { labels, avatars }
}

/**
 * Generate a unique persona name that matches the avatar gender
 * Ensures no duplicate names on the same host
 */
function generateUniquePersonaName(agentId: string, usedLabels: Set<string>): string {
  const hash = computeHash(agentId)
  const isMale = getGenderFromId(agentId) === 'male'
  const names = isMale ? MALE_NAMES : FEMALE_NAMES

  // Start with hash-based index, find next available
  let index = Math.abs(hash) % names.length
  let attempts = 0

  while (usedLabels.has(names[index]) && attempts < names.length) {
    index = (index + 1) % names.length
    attempts++
  }

  return names[index]
}

/**
 * Generate a unique avatar URL
 * Ensures no duplicate avatars on the same host
 */
function generateUniqueAvatarUrl(agentId: string, usedAvatars: Set<string>): string {
  const hash = computeHash(agentId)
  const gender = getGenderFromId(agentId) === 'male' ? 'men' : 'women'

  // Start with hash-based index, find next available
  let index = Math.abs(hash) % 100
  let attempts = 0

  while (attempts < 100) {
    const url = `/avatars/${gender}_${index.toString().padStart(2, '0')}.png`
    if (!usedAvatars.has(url)) {
      return url
    }
    index = (index + 1) % 100
    attempts++
  }

  // Fallback if all 100 are used (unlikely)
  return `/avatars/${gender}_${(Math.abs(hash) % 100).toString().padStart(2, '0')}.png`
}

/**
 * Ensure agents directory exists
 */
function ensureAgentsDir() {
  if (!fs.existsSync(AGENTS_DIR)) {
    fs.mkdirSync(AGENTS_DIR, { recursive: true })
  }
}

/**
 * Backfill the runtime field for agents that predate it.
 * Infers runtime from deployment type and AMP metadata.
 * Returns true if any agents were updated.
 */
function backfillRuntime(agents: Agent[]): boolean {
  let changed = false
  for (const agent of agents) {
    if (agent.runtime) continue
    if (agent.deployment?.type === 'cloud') {
      agent.runtime = 'docker'
    } else if (
      agent.ampRegistered &&
      (agent.sessions || []).length === 0 &&
      !agent.metadata?.autoRegistered
    ) {
      agent.runtime = 'api'
    } else {
      agent.runtime = 'tmux'
    }
    changed = true
  }
  return changed
}

const MODEL_ARG = /(^|\s)--model(?:=|\s+)(\S+)/

/**
 * One record brought to the current shape (B045). Mutates it; true when it changed. Runs over the whole file once
 * per schema version (migrateRegistry) and on every save (storedAgent), so a record from an older host, an import
 * or an older client is stored in the current shape too.
 */
export function migrateRecord(agent: Agent): boolean {
  const a = agent as Agent & { claudeArgs?: string }
  let changed = false
  // claudeArgs was renamed programArgs
  if (a.claudeArgs !== undefined) {
    if (!a.programArgs) a.programArgs = a.claudeArgs
    delete a.claudeArgs
    changed = true
  }
  // experiments.speakingSide became type and brain
  if (migrateExperiments(a)) changed = true
  if (backfillRuntime([a])) changed = true
  // alias was renamed name
  if (a.alias !== undefined) {
    if (!a.name && a.alias) a.name = a.alias
    delete a.alias
    changed = true
  }
  // The model lives in one place, agent.model: a remembered launch option or a --model in the extra arguments moves there
  const opts = a.launchOptions as Record<string, string | boolean> | undefined
  if (opts && 'model' in opts) {
    if (typeof opts.model === 'string' && opts.model.trim()) a.model = opts.model.trim()
    const { model: _moved, ...rest } = opts
    if (Object.keys(rest).length > 0) a.launchOptions = rest
    else delete a.launchOptions
    changed = true
  }
  const fromArgs = typeof a.programArgs === 'string' ? a.programArgs.match(MODEL_ARG) : null
  if (fromArgs) {
    if (!a.model) a.model = fromArgs[2]
    a.programArgs = a.programArgs!.replace(new RegExp(MODEL_ARG.source, 'g'), ' ').replace(/\s+/g, ' ').trim()
    changed = true
  }
  // "Claude" (the product's name) was stored as a model by older versions; it means the tool's own default
  if (typeof a.model === 'string' && (!a.model.trim() || a.model.trim().toLowerCase() === 'claude')) {
    delete a.model
    changed = true
  }
  return changed
}

function readSchema(): number {
  try {
    const v = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf-8'))?.version
    return typeof v === 'number' ? v : 0
  } catch {
    return 0
  }
}

/** The one-time migration: a copy of the file as it was, every record in the current shape, then the version */
function migrateRegistry(agents: Agent[]) {
  const backup = `${REGISTRY_FILE}.pre-v${REGISTRY_SCHEMA}`
  try {
    if (!fs.existsSync(backup)) fs.copyFileSync(REGISTRY_FILE, backup)
  } catch (error) {
    console.error(`[Agent Registry] Migration skipped: could not keep a copy at ${backup}:`, error)
    return
  }
  const changed = agents.filter(a => migrateRecord(a)).length
  // A failed save leaves the version behind, so the next load tries again
  if (!saveAgents(agents)) return
  writeFileAtomicSync(SCHEMA_FILE, JSON.stringify({ version: REGISTRY_SCHEMA }) + '\n')
  console.log(`[Agent Registry] Registry at schema ${REGISTRY_SCHEMA}: ${changed} of ${agents.length} record(s) updated; the old file is at ${backup}`)
}

/**
 * Load all agents from registry
 */
// mtime-based cache to avoid redundant disk reads within the same tick
let _cachedAgents: Agent[] | null = null
let _cachedMtimeMs: number = 0
// B042: set while registry.json exists but cannot be read or parsed. saveAgents refuses while it is
// set, because every write path is load-change-save and would replace all agents with the few it saw.
let _registryError: { error: string; at: string; backup?: string } | null = null
// The last list that parsed, served to readers while the file cannot be read
let _lastGoodAgents: Agent[] = []
let _lastGoodCopied = false

/** Why registry.json cannot be read, or null when it can (the Doctor's agent-registry check) */
export function getRegistryError() {
  return _registryError
}

function markUnreadable(error: unknown, mtimeMs: number): Agent[] {
  const message = error instanceof Error ? error.message : String(error)
  if (_registryError?.error !== message) {
    // Keep the bad file for the operator before anything else touches it; never deleted by us
    let backup: string | undefined = `${REGISTRY_FILE}.corrupt-${Math.round(mtimeMs) || Date.now()}`
    try {
      if (!fs.existsSync(backup)) fs.copyFileSync(REGISTRY_FILE, backup)
    } catch {
      backup = undefined
    }
    _registryError = { error: message, at: new Date().toISOString(), ...(backup ? { backup } : {}) }
    console.error(`[Agent Registry] ${REGISTRY_FILE} cannot be read (${message}); saves are refused until it is fixed.${backup ? ` Copy kept at ${backup}` : ''}`)
  }
  _cachedAgents = null
  _cachedMtimeMs = 0
  return _lastGoodAgents
}

export function loadAgents(): Agent[] {
  let mtimeMs = 0
  try {
    ensureAgentsDir()

    // No file is a fresh install: an empty list is the truth, and saving it is safe
    if (!fs.existsSync(REGISTRY_FILE)) {
      _cachedAgents = null
      _cachedMtimeMs = 0
      _registryError = null
      return []
    }

    // Return cached data if file hasn't changed
    const stat = fs.statSync(REGISTRY_FILE)
    mtimeMs = stat.mtimeMs
    if (_cachedAgents && stat.mtimeMs === _cachedMtimeMs) {
      return _cachedAgents
    }

    let agents: Agent[]
    try {
      agents = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf-8'))
      if (!Array.isArray(agents)) throw new Error('the file does not hold a list of agents')
    } catch (error) {
      return markUnreadable(error, mtimeMs)
    }
    _registryError = null
    _lastGoodAgents = agents

    // Old record shapes are brought forward once per file version, never on every read
    if (readSchema() < REGISTRY_SCHEMA) migrateRegistry(agents)

    _cachedAgents = agents
    _cachedMtimeMs = stat.mtimeMs
    return agents
  } catch (error) {
    // stat/read failures (EACCES, EIO) are "cannot read" too, never "no agents"
    return markUnreadable(error, mtimeMs)
  }
}

/**
 * Save agents to registry. Atomic (B042): readers and crashes see the old file or the new one.
 * Refuses, returning false, while registry.json exists but cannot be read.
 */
/**
 * The record as stored: without the fields the agent listing computes while it runs. A load-modify-save of a
 * listed agent wrote them to disk, and a stale "running" or meeting room then read back as fact.
 */
export function storedAgent(agent: Agent | AgentView): Agent {
  const { credentialCheck, sharedFolder, credentialLogin, inMeeting, remoteState, remoteStateMissing, activeDevice, session, isOrphan, lifecycle, ...stored } = agent as AgentView
  // A copy: the caller's object (often the cached list) is not changed by saving it
  const record: Agent = { ...stored, ...(stored.launchOptions ? { launchOptions: { ...stored.launchOptions } } : {}) }
  migrateRecord(record)
  return record
}

export function saveAgents(agents: Agent[]): boolean {
  if (_registryError) {
    console.error(`[Agent Registry] Save refused: ${REGISTRY_FILE} cannot be read (${_registryError.error}). Restore it; see the Doctor.`)
    return false
  }
  try {
    ensureAgentsDir()

    // One step back for the operator: the file as it was before this process first changed it
    if (!_lastGoodCopied && fs.existsSync(REGISTRY_FILE)) {
      fs.copyFileSync(REGISTRY_FILE, `${REGISTRY_FILE}.last-good`)
      _lastGoodCopied = true
    }

    writeFileAtomicSync(REGISTRY_FILE, JSON.stringify(agents.map(storedAgent), null, 2))

    // Invalidate cache so next loadAgents() re-reads from disk
    _cachedAgents = null
    _cachedMtimeMs = 0
    _lastGoodAgents = agents

    return true
  } catch (error) {
    console.error('Failed to save agents:', error)
    return false
  }
}

/**
 * Write a per-project identity hint so DETACHED Claude Code sessions (started
 * manually in a directory, not via tmux/AI Maestro) can self-identify.
 *
 * Claude Code injects `env` from `<dir>/.claude/settings.local.json` into the
 * shell, and the AMP CLI + statusline resolve identity from CLAUDE_AGENT_NAME.
 * Without this hint, a detached session in a dir claimed by many agents cannot
 * tell which agent it is, so AMP refuses to run ("Multiple AMP agents found").
 *
 * Merges into any existing settings.local.json (never clobbers permissions or
 * other keys). Best-effort: failures are logged, never thrown — provisioning an
 * agent must not fail because a project dir is read-only or missing.
 */
/** Thrown before the rename when .claude.json changed since our read (trustProjectDirectory) */
class ConcurrentChange extends Error {}

/**
 * Pre-accept Claude Code's "Do you trust the files in this folder?" prompt for
 * an agent's working directory.
 *
 * A newly provisioned agent launches into that modal and stops there. It never
 * reaches the point of running a hook, so nothing reports status, and the API
 * shows a session that looks fine while the agent is doing nothing — the
 * operator only finds out by opening the terminal.
 *
 * The trust flag lives per project in ~/.claude.json as
 * `hasTrustDialogAccepted`. Setting it when AI Maestro provisions the agent is
 * the same stance the docker path already takes for codex, which pre-trusts
 * /workspace in config.toml for exactly this reason: the operator declared this
 * working directory when they created the agent, so the trust decision has
 * already been made by a human.
 *
 * Only ever sets the flag to true for a directory the operator named; never
 * removes trust, and never touches any other project entry.
 *
 * B042: the file is shared with every running Claude Code process. It goes to the
 * file the agent's Claude Code reads (its config-dir profile, else
 * $CLAUDE_CONFIG_DIR, else the home folder), is never created, is refused when it
 * is a link, not a regular file, or does not parse, and is written atomically
 * after checking just before the rename that nobody changed it since our read.
 */
/**
 * A folder as Claude Code names it in ~/.claude.json "projects". On Windows that is the path with forward
 * slashes ("C:/Users/Bob/agents/lola"); an entry under "C:\\Users\\Bob\\agents\\lola" is never read, so the trust
 * dialog still appeared (native Windows, F041; seen with Claude Code on Windows 11).
 */
export function claudeProjectKey(realPath: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? realPath.replace(/\\/g, '/') : realPath
}

export function trustProjectDirectory(workingDirectory?: string | null, credential?: AgentCredential | null): boolean {
  try {
    if (!workingDirectory || !path.isAbsolute(workingDirectory)) return false
    if (workingDirectory === '/' || workingDirectory === os.homedir()) return false
    if (!fs.existsSync(workingDirectory)) return false
    // Claude Code keys projects by the real path of its folder (/tmp → /private/tmp on macOS)
    const projectKey = claudeProjectKey(fs.realpathSync(workingDirectory))

    const configDir = (credential?.kind === 'config-dir' && credential.dir) || process.env.CLAUDE_CONFIG_DIR || os.homedir()
    const claudeJson = path.join(configDir, '.claude.json')

    for (let attempt = 0; attempt < 3; attempt++) {
      let before: fs.Stats
      try { before = fs.lstatSync(claudeJson) } catch { return false } // never create it
      if (!before.isFile()) {
        console.warn(`[Registry] Not pre-trusting ${projectKey}: ${claudeJson} is a link or not a regular file`)
        return false
      }

      const config = JSON.parse(fs.readFileSync(claudeJson, 'utf-8'))
      if (!config || typeof config !== 'object' || Array.isArray(config)) return false
      config.projects = config.projects || {}
      const entry = config.projects[projectKey]

      // Already trusted — leave the file untouched rather than rewriting a large
      // shared config for no reason.
      if (entry && entry.hasTrustDialogAccepted === true) return true

      config.projects[projectKey] = { ...(entry || {}), hasTrustDialogAccepted: true }
      try {
        writeFileAtomicSync(claudeJson, JSON.stringify(config, null, 2), {
          // Claude Code wrote since our read: drop ours and redo it on its content
          beforeRename: () => {
            const now = fs.lstatSync(claudeJson)
            if (now.mtimeMs !== before.mtimeMs || now.size !== before.size) throw new ConcurrentChange()
          },
        })
      } catch (err) {
        if (err instanceof ConcurrentChange) continue
        throw err
      }
      console.log(`[Registry] Pre-trusted working directory: ${projectKey} (in ${claudeJson})`)
      return true
    }
    console.warn(`[Registry] Not pre-trusting ${projectKey}: ${claudeJson} kept changing`)
    return false
  } catch (err) {
    // Never block agent provisioning on this — worst case the operator sees
    // the prompt once, which is the behaviour we had before.
    console.warn('[Registry] Could not pre-trust working directory:', err)
    return false
  }
}

export function writeAgentDirHint(agentName: string, workingDirectory?: string | null): void {
  try {
    if (!agentName || !workingDirectory) return
    // Only real, absolute local dirs — skip root and ephemeral scratch dirs.
    if (!path.isAbsolute(workingDirectory)) return
    if (workingDirectory === '/' || workingDirectory === os.homedir()) return
    if (workingDirectory.includes('/claude-501/') || workingDirectory.startsWith('/private/tmp/') || workingDirectory.startsWith('/tmp/')) return
    if (process.platform === 'win32' && workingDirectory.toLowerCase().startsWith(os.tmpdir().toLowerCase() + path.sep)) return
    if (!fs.existsSync(workingDirectory)) return

    const claudeDir = path.join(workingDirectory, '.claude')
    const settingsFile = path.join(claudeDir, 'settings.local.json')
    let settings: any = {}
    if (fs.existsSync(settingsFile)) {
      try {
        settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8')) || {}
      } catch {
        // Corrupt/unreadable settings — don't overwrite a file we can't parse.
        console.warn(`[Agent Registry] Skipping dir hint; unparseable ${settingsFile}`)
        return
      }
    }
    if (settings.env && settings.env.CLAUDE_AGENT_NAME === agentName) return // already correct
    settings.env = { ...(settings.env || {}), CLAUDE_AGENT_NAME: agentName }
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf-8')
  } catch (error) {
    console.warn('[Agent Registry] writeAgentDirHint failed (non-fatal):', error)
  }
}

/**
 * Get agent by ID.
 * By default excludes soft-deleted agents. Pass includeDeleted=true to include them.
 */
export function getAgent(id: string, includeDeleted: boolean = false): Agent | null {
  const agents = loadAgents()
  const agent = agents.find(a => a.id === id) || null
  // If the agent is soft-deleted and caller didn't ask for deleted agents, return null
  if (agent && agent.deletedAt && !includeDeleted) return null
  return agent
}

/**
 * Get agent by name (the primary identity)
 * Names are unique per-host, like email addresses (auth@macbook-pro ≠ auth@mac-mini)
 *
 * @param name - Agent name (case-insensitive)
 * @param hostId - Optional host ID. If provided, searches on that host. If not, searches on self host.
 */
export function getAgentByName(name: string, hostId?: string): Agent | null {
  const agents = loadAgents()
  const normalizedName = name.toLowerCase()

  if (hostId) {
    // If the requested hostId is actually this machine (possibly under a different
    // hostname due to dock/WiFi switching), use isSelf() for robust matching
    if (isSelf(hostId)) {
      return agents.find(a =>
        !a.deletedAt &&
        a.name?.toLowerCase() === normalizedName &&
        a.hostId != null && isSelf(a.hostId)
      ) || null
    }
    // Scoped to specific remote host; exclude soft-deleted agents
    return agents.find(a =>
      !a.deletedAt &&
      a.name?.toLowerCase() === normalizedName &&
      a.hostId?.toLowerCase() === hostId.toLowerCase()
    ) || null
  }

  // Default: search on self host only; exclude soft-deleted agents
  // Uses isSelf() to handle hostname changes (e.g., dock vs WiFi)
  return agents.find(a =>
    !a.deletedAt &&
    a.name?.toLowerCase() === normalizedName &&
    a.hostId != null && isSelf(a.hostId)
  ) || null
}

/**
 * The agent on this host, other than `exceptId`, that already owns exactly `dir`. One folder per agent
 * (#758): transcripts, memory, the name hint and the chat state are all keyed by folder, so two agents in
 * one folder read each other's work and cannot be moved apart. A folder inside another agent's is fine.
 * Docker agents keep all of that inside their container, so they own no host folder.
 */
export function folderOwner(dir: string | null | undefined, exceptId?: string, agents: Agent[] = loadAgents()): Agent | null {
  if (!dir) return null
  const want = path.resolve(dir)
  return agents.find(a => {
    if (a.deletedAt || a.id === exceptId || a.runtime === 'docker' || (a.hostId != null && !isSelf(a.hostId))) return false
    const own = a.workingDirectory || a.sessions?.[0]?.workingDirectory
    return !!own && path.resolve(own) === want
  }) || null
}

export function folderTakenMessage(dir: string, owner: Agent): string {
  return `The folder ${dir} already belongs to agent "${owner.name}". Each agent needs its own folder: pick another one, or give this agent a git worktree of the same repo.`
}

function assertFolderFree(dir: string | null | undefined, exceptId: string | undefined, agents: Agent[]): void {
  const owner = folderOwner(dir, exceptId, agents)
  if (owner) throw new Error(folderTakenMessage(dir!, owner))
}

/**
 * Get agent by name from ANY host (global search)
 * Use sparingly - prefer getAgentByName(name, hostId) for per-host lookups
 */
export function getAgentByNameAnyHost(name: string): Agent | null {
  const agents = loadAgents()
  // Exclude soft-deleted agents from name lookups
  return agents.find(a => !a.deletedAt && a.name?.toLowerCase() === name.toLowerCase()) || null
}

/**
 * Get agent by alias (DEPRECATED - use getAgentByName)
 * Kept for backward compatibility during migration
 *
 * @param alias - Agent alias or name (case-insensitive)
 * @param hostId - Optional host ID for per-host lookup
 */
export function getAgentByAlias(alias: string, hostId?: string): Agent | null {
  const agents = loadAgents()
  const normalizedAlias = alias.toLowerCase()

  // Determine if target is self (handles hostname changes from dock/WiFi switching)
  const targetIsSelf = hostId ? isSelf(hostId) : true
  const targetHostId = hostId?.toLowerCase()

  // Try name first (on specific host), then deprecated alias field; exclude soft-deleted
  return agents.find(a =>
    !a.deletedAt &&
    (a.name?.toLowerCase() === normalizedAlias ||
     a.alias?.toLowerCase() === normalizedAlias) &&
    (targetIsSelf
      ? (a.hostId != null && isSelf(a.hostId))
      : a.hostId?.toLowerCase() === targetHostId)
  ) || null
}

/**
 * Get agent by alias from ANY host (global search)
 * DEPRECATED - use getAgentByAlias(alias, hostId) for per-host lookups
 */
export function getAgentByAliasAnyHost(alias: string): Agent | null {
  const agents = loadAgents()
  const normalizedAlias = alias.toLowerCase()
  // Exclude soft-deleted agents from alias lookups
  return agents.find(a =>
    !a.deletedAt &&
    (a.name?.toLowerCase() === normalizedAlias ||
     a.alias?.toLowerCase() === normalizedAlias)
  ) || null
}

/**
 * Get agent by tmux session name
 * Uses parseSessionName to extract agent name from session (e.g., "website_1" → "website")
 *
 * @param sessionName - tmux session name
 * @param hostId - Optional host ID for per-host lookup
 */
export function getAgentBySession(sessionName: string, hostId?: string): Agent | null {
  const { agentName } = parseSessionName(sessionName)
  return getAgentByName(agentName, hostId)
}

/**
 * Find the agent whose current Claude Code session matches this session id.
 * Used to correlate OTLP telemetry (each metric carries a `session.id`) back to
 * an agent. Returns null when no agent owns the session.
 */
export function getAgentByClaudeSessionId(sessionId: string): Agent | null {
  if (!sessionId) return null
  const agents = loadAgents()
  return agents.find(a => !a.deletedAt && a.claudeSessionId === sessionId) || null
}

/** Tells the webhooks, without waiting: a slow or failing one never touches the change itself. */
function announce(event: Parameters<typeof emitAgentEvent>[0], agent: Agent): void {
  emitAgentEvent(event, agent.id, agent.name || agent.alias || 'unknown', agent.hostId || getSelfHostId())
    .catch(err => console.error(`[Webhook] Failed to emit ${event}:`, err))
}

/** What the server writes about an agent while it runs; a change to only these is not an agent.updated. */
const RUN_STATE_FIELDS = new Set(['status', 'sessions', 'lastActive', 'lastRuntime', 'launchCount', 'metrics', 'claudeSessionId', 'runtimeMode', 'runtimeSwitchedAt', 'crashRestarts', 'crashFailedAt'])

/**
 * Create a new agent
 */
/**
 * The other computer that has an agent with this name, from the directory, or null (B061 rule 4, AMP spec 03).
 * Entries whose home is this computer are left out, so a recreate or an overwrite here still works, and so are homes
 * not in hosts.json (B063 rule 1, the same filter as the message route): a retired computer does not hold a name. Best effort:
 * two computers that never meet can still both make a name; the Doctor shows those.
 */
export function nameTakenElsewhere(name: string | undefined, sameAgentId?: string): string | null {
  if (!name) return null
  try {
    // The same agent listed on another computer is a move (transfer, re-registration), not a second agent
    const home = agentsNamed(name).filter(a => !sameAgentId || a.id !== sameAgentId).map(a => a.home).find((h): h is string => typeof h === 'string' && !isSelf(h) && !!getHostById(h))
    return home || null
  } catch { return null }
}

export function createAgent(request: CreateAgentRequest): Agent {
  const agents = loadAgents()

  // Support both new 'name' and deprecated 'alias'
  // Normalize to lowercase for case-insensitive consistency
  const agentName = (request.name || request.alias)?.toLowerCase()
  if (!agentName) {
    throw new Error('Agent name is required')
  }

  // Validate agent name: only alphanumeric, hyphens, underscores, forward slashes, and dots
  // This prevents shell injection via crafted names (GHSA-mf7j-vfrr-jmfh)
  if (!/^[a-zA-Z0-9/_.-]+$/.test(agentName)) {
    throw new Error('Agent name must only contain alphanumeric characters, hyphens, underscores, dots, and forward slashes')
  }
  // AMP 03 "Reserved names": _provider is the provider's own address
  if (agentName === '_provider') throw new Error("The name '_provider' is reserved for the provider's own notices")

  // Determine deployment type. A remote agent (another machine, driven over its API) brings its cloud block
  let remoteCloud: RemoteCloudConfig | null = null
  // Its vault entry names derive from its id, so the id is chosen first (services/agents-core-service.ts createRemoteAgent)
  if (request.deployment?.cloud?.provider === REMOTE_PROVIDER) {
    const checked = validateRemoteDeployment(request.deployment.cloud, request.id || '')
    if (!checked.ok) throw new Error(checked.error)
    remoteCloud = checked.cloud
  }
  const deploymentType: DeploymentType = remoteCloud ? 'cloud' : (request.deploymentType || 'local')

  // Get host information FIRST (needed for uniqueness check)
  // Use hostname as hostId for cross-host compatibility
  // ALWAYS normalize hostId to canonical format (lowercase, no .local suffix)
  const selfHost = getSelfHost()
  const selfHostIdValue = getSelfHostId()
  // Normalize any provided hostId, or use self host
  const hostId = request.hostId
    ? request.hostId.toLowerCase().replace(/\.local$/, '')
    : (selfHost?.id || selfHostIdValue)
  const hostName = selfHost?.name || selfHostIdValue
  // NEVER use localhost - use actual IP from selfHost or hostname
  const hostUrl = selfHost?.url || `http://${selfHostIdValue}:23000`

  // Check if name already exists ON THIS HOST (like email: auth@host1 ≠ auth@host2)
  const existing = getAgentByName(agentName, hostId)
  if (existing) {
    throw new Error(`Agent "${agentName}" already exists on host "${hostId}"`)
  }
  // The folder is on the agent's own host; a docker agent's folder is only mounted into its container
  // A remote agent's folder is in its own machine
  if (isSelf(hostId) && request.runtime !== 'docker' && !remoteCloud) assertFolderFree(request.workingDirectory, undefined, agents)

  // Create initial sessions array
  const sessions: AgentSession[] = []
  if (request.createSession) {
    const sessionIndex = request.sessionIndex || 0
    sessions.push({
      index: sessionIndex,
      status: 'offline',
      workingDirectory: request.workingDirectory,
      createdAt: new Date().toISOString(),
    })
  }

  // Use client-provided ID (offline-first) or generate one
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const agentId = (request.id && UUID_RE.test(request.id)) ? request.id : uuidv4()

  // UUID uniqueness invariant: caller-supplied IDs bypass the name-only guard
  // and can otherwise create dup-UUID phantoms (active OR soft-deleted predecessor).
  if (agents.some(a => a.id === agentId)) {
    throw new Error(`Agent with id "${agentId}" already exists in registry`)
  }

  // Get already used labels and avatars on this host
  const { labels: usedLabels, avatars: usedAvatars } = getUsedLabelsAndAvatars(hostId)

  // Auto-generate unique persona name if not provided, matching avatar gender
  let label = request.label || request.displayName
  if (!label) {
    label = generateUniquePersonaName(agentId, usedLabels)
  }

  // Auto-generate unique avatar URL if not provided
  let avatar = request.avatar
  if (!avatar) {
    avatar = generateUniqueAvatarUrl(agentId, usedAvatars)
  }

  // Create agent with new schema
  const agent: Agent = {
    id: agentId,
    name: agentName,
    label,
    avatar,
    ...(request.kind ? { kind: request.kind } : {}),
    ...(request.platform ? { platform: request.platform } : {}),
    ...(request.registrationStatus ? { registrationStatus: request.registrationStatus } : {}),
    workingDirectory: request.workingDirectory,
    sessions,
    hostId,
    hostName,
    hostUrl,
    program: request.program,
    model: request.model,
    taskDescription: request.taskDescription,
    programArgs: request.programArgs || '',
    ...(request.programKind ? { programKind: request.programKind } : {}),
    ...(request.copilotHome ? { copilotHome: request.copilotHome } : {}),
    ...(request.launchOptions && Object.keys(request.launchOptions).length > 0 ? { launchOptions: request.launchOptions } : {}),
    permissionMode: request.permissionMode || 'supervised',
    ...(request.credential ? { credential: request.credential } : {}),
    ...typeFields(request.type, request.brain, installedBases()),
    runtime: request.runtime || 'tmux',
    launchCount: 0,
    tags: normalizeTags(request.tags),
    capabilities: [],
    owner: request.owner,
    // Every agent starts with a manager: the one it was given, else its owner (a person, as `owner` is set at creation)
    humanManager: request.humanManager?.trim() || (request.managerAgentId ? undefined : request.owner),
    managerAgentId: request.managerAgentId?.trim().toLowerCase() || undefined,
    role: request.role || 'member',
    team: request.team,
    documentation: request.documentation,
    metadata: request.metadata,
    deployment: {
      type: deploymentType,
      // No status: only a hibernate stores 'stopped', which the listing reads as hibernated (liveRuntime)
      ...(remoteCloud && { cloud: { ...remoteCloud } }),
      ...(deploymentType === 'local' && {
        local: {
          hostname: os.hostname(),
          platform: os.platform(),
        }
      })
    },
    metrics: {
      totalSessions: 0,
      totalMessages: 0,
      totalTasksCompleted: 0,
      uptimeHours: 0,
      totalApiCalls: 0,
      totalTokensUsed: 0,
      estimatedCost: 0,
      lastCostUpdate: new Date().toISOString(),
    },
    tools: {
      // Keep tools object for backward compatibility with other tools
      // Session is now in agent.sessions array
    },
    status: 'offline',
    createdAt: new Date().toISOString(),
    lastActive: new Date().toISOString(),
    preferences: {
      defaultWorkingDirectory: request.workingDirectory,
    }
  }

  agents.push(agent)
  if (!saveAgents(agents)) {
    throw new Error(getRegistryError()
      ? 'The agent registry cannot be read, so new agents are not saved. Open the Doctor to fix it.'
      : 'Could not save the agent registry')
  }
  invalidateAgentCache()
  console.log(`[Agents] Created ${agent.name} (${agent.id}), program ${JSON.stringify(agent.program || '')}`)

  // Let detached sessions in this dir self-identify (statusline + AMP).
  writeAgentDirHint(agent.name, agent.workingDirectory)
  trustProjectDirectory(agent.workingDirectory, agent.credential)
  installTypeSkills(agent)
  announce('agent.created', agent)

  return agent
}

/** The skills of the agent's custom type into its folder (lib/agent-types.mjs); a failure never blocks the agent */
function installTypeSkills(agent: Agent): void {
  try {
    const r = applyTypeSkills(agent)
    if (r.installed.length || r.removed.length || r.skipped.length) console.log(`[Registry] ${agent.name}: type skills installed [${r.installed}] removed [${r.removed}] kept the agent's own [${r.skipped}]`)
  } catch (err) {
    console.warn(`[Registry] ${agent.name}: could not install its type's skills:`, (err as Error).message)
  }
}

/** Record a remote agent's state after a wake or hibernate (deployment.cloud.status); nothing else in deployment */
export function setRemoteCloudStatus(id: string, status: 'running' | 'stopped' | 'error'): void {
  const agents = loadAgents()
  const a = agents.find(x => x.id === id)
  if (!a || a.deployment?.type !== 'cloud' || a.deployment.cloud?.provider !== REMOTE_PROVIDER) return
  if (a.deployment.cloud.status === status) return
  a.deployment.cloud.status = status
  saveAgents(agents)
}

/** A remote agent's token rotation record (F154): times only; null clears it. updateAgent never writes deployment */
export function setRemoteRotation(id: string, rotation: { since: string; until: string } | null): boolean {
  const agents = loadAgents()
  const a = agents.find(x => x.id === id)
  if (!a || a.deployment?.type !== 'cloud' || a.deployment.cloud?.provider !== REMOTE_PROVIDER) return false
  const cloud = a.deployment.cloud as unknown as Record<string, unknown>
  if (rotation) cloud.rotation = rotation
  else delete cloud.rotation
  saveAgents(agents)
  return true
}

/**
 * Replace one owner's MCP servers on an agent (per-agent MCP config): the other owners' entries stay. Read, change and
 * save in one synchronous step, so two writers cannot interleave. Null when the agent is not here.
 */
export function setAgentMcpServers(id: string, owner: string, servers: AgentMcpServer[]): Agent | null {
  const agents = loadAgents()
  const a = agents.find(x => x.id === id && !x.deletedAt)
  if (!a) return null
  const kept = (a.mcp?.servers || []).filter(s => s.owner !== owner)
  const all = [...kept, ...servers.map(s => ({ ...s, owner }))]
  if (all.length) a.mcp = { servers: all, updatedAt: new Date().toISOString() }
  else delete a.mcp
  return saveAgents(agents) ? a : null
}

/**
 * Update an agent
 */
export function updateAgent(id: string, updates: UpdateAgentRequest): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === id)

  if (index === -1) {
    return null
  }

  // Support both new 'name' and deprecated 'alias'
  // Normalize to lowercase for case-insensitive consistency
  const newName = (updates.name || updates.alias)?.toLowerCase()
  const currentName = agents[index].name || agents[index].alias
  const agentHostId = agents[index].hostId || getSelfHostId()

  // Check name uniqueness ON THIS HOST if being updated
  if (newName && newName.toLowerCase() !== currentName?.toLowerCase()) {
    const existing = getAgentByName(newName, agentHostId)
    if (existing && existing.id !== id) {
      throw new Error(`Agent "${newName}" already exists on host "${agentHostId}"`)
    }

    // Also rename the tmux session if it exists
    if (currentName) {
      try {
        if (sessionExistsSync(currentName)) {
          renameSessionSync(currentName, newName)
          console.log(`[Agent Registry] Renamed tmux session: ${currentName} -> ${newName}`)
        }
      } catch (err) {
        console.error(`[Agent Registry] Failed to rename tmux session:`, err)
        // Don't fail the agent update if tmux rename fails
      }
    }
  }

  // Normalize tags if being updated
  if (updates.tags) {
    updates.tags = normalizeTags(updates.tags)
  }

  // Build update object. deployment is never taken from an update: it decides where the agent runs and where a
  // remote agent's bearer is sent (a PATCH could aim it at any address). Set at creation, or by setRemoteCloudStatus.
  // Nor is id: a PATCH carrying another id made a second record with that id.
  const { deployment: _ignoredDeployment, id: _ignoredId, ...safeUpdates } = updates as UpdateAgentRequest & { deployment?: unknown; id?: unknown }
  void _ignoredDeployment
  void _ignoredId
  const updateData: Partial<Agent> = {
    ...safeUpdates,
    // Map deprecated fields to new fields
    ...(newName && { name: newName }),
    ...(updates.label || updates.displayName ? { label: updates.label || updates.displayName } : {}),
  } as Partial<Agent>
  // null clears a manager field (undefined drops it from the JSON)
  if (updates.humanManager === null) updateData.humanManager = undefined
  if (updates.title === null || updates.title === '') updateData.title = undefined
  if (updates.voice === null) updateData.voice = undefined
  // A custom type is stored as its built-in base plus customType (lib/agent-types.mjs); simple is stored as no type
  if (updates.type !== undefined) {
    const fields: { type?: AgentType; customType?: string } = typeFields(updates.type, undefined, installedBases())
    updateData.type = fields.type
    updateData.customType = fields.customType
  }
  if (updates.brain === null || (updates.type !== undefined && updateData.type !== 'jarvis')) updateData.brain = undefined
  if (updates.credential === null) updateData.credential = undefined
  if (updates.devicePeople === null) updateData.devicePeople = undefined
  if (updates.deviceNetworks === null) updateData.deviceNetworks = undefined
  if (updates.managerAgentId === null) updateData.managerAgentId = undefined
  // null clears the Copilot launch fields
  if ((updates as any).programKind === null) updateData.programKind = undefined
  if ((updates as any).copilotHome === null) updateData.copilotHome = undefined

  // Remove deprecated fields from update
  delete (updateData as any).alias
  delete (updateData as any).displayName

  // A new working directory is also the folder a wake falls back to: keep the
  // preference and the first session in step, unless the caller set them.
  if (updates.workingDirectory && updates.workingDirectory !== agents[index].workingDirectory) {
    const own = agents[index]
    if (own.runtime !== 'docker' && (own.hostId == null || isSelf(own.hostId))) assertFolderFree(updates.workingDirectory, id, agents)
    updates.preferences = {
      ...updates.preferences,
      defaultWorkingDirectory: updates.preferences?.defaultWorkingDirectory ?? updates.workingDirectory,
    }
    if (agents[index].sessions) {
      agents[index].sessions = agents[index].sessions!.map(sess =>
        sess.index === 0 ? { ...sess, workingDirectory: updates.workingDirectory } : sess
      )
    }
  }

  // Update agent
  const before = agents[index]
  agents[index] = {
    ...agents[index],
    ...updateData,
    documentation: {
      ...agents[index].documentation,
      ...updates.documentation
    },
    metadata: {
      ...agents[index].metadata,
      ...updates.metadata
    },
    preferences: {
      ...agents[index].preferences,
      ...updates.preferences
    },
    lastActive: new Date().toISOString()
  }

  const saved = saveAgents(agents)
  invalidateAgentCache()
  const changed = Object.keys({ ...updates, ...updateData }).some(key => !RUN_STATE_FIELDS.has(key)
    && JSON.stringify(before[key as keyof Agent]) !== JSON.stringify(agents[index][key as keyof Agent]))
  if (saved && changed) announce('agent.updated', agents[index])
  // A new type brings its skills and takes the old type's away
  if (updates.type !== undefined) installTypeSkills(agents[index])
  return agents[index]
}

/** Removes an agent's metadata, except `amp`: the server alone writes that. False when there is no such agent. */
export function clearAgentMetadata(id: string): boolean {
  const agents = loadAgents()
  const agent = agents.find(a => a.id === id)
  if (!agent) return false
  agent.metadata = agent.metadata?.amp ? { amp: agent.metadata.amp } : {}
  agent.lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()
  return true
}

/** Remembers how each agent was just seen running: one write for a whole listing, and lastActive stays as it was. */
export function recordLastRuntimes(seen: Map<string, NonNullable<Agent['lastRuntime']>>): void {
  const agents = loadAgents()
  for (const agent of agents) {
    const runtime = seen.get(agent.id)
    if (runtime) agent.lastRuntime = runtime
  }
  saveAgents(agents)
  invalidateAgentCache()
}

/**
 * Update agent metrics
 */
export function updateAgentMetrics(id: string, metrics: UpdateAgentMetricsRequest): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === id)

  if (index === -1) {
    return null
  }

  agents[index].metrics = {
    ...agents[index].metrics,
    ...metrics,
    lastCostUpdate: new Date().toISOString()
  }

  agents[index].lastActive = new Date().toISOString()

  saveAgents(agents)
  return agents[index]
}

/**
 * Increment agent metric by a specific amount
 */
export function incrementAgentMetric(
  id: string,
  metric: keyof Omit<UpdateAgentMetricsRequest, 'customMetrics'>,
  amount: number = 1
): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === id)

  if (index === -1) {
    return false
  }

  if (!agents[index].metrics) {
    agents[index].metrics = {}
  }

  // Type-safe assignment for numeric metrics only
  const currentValue = (agents[index].metrics![metric] as number) || 0
  ;(agents[index].metrics! as any)[metric] = currentValue + amount
  agents[index].metrics!.lastCostUpdate = new Date().toISOString()
  agents[index].lastActive = new Date().toISOString()

  return saveAgents(agents)
}

/**
 * Kill all tmux sessions belonging to an agent.
 * Extracted from deleteAgent() so it can be reused by both soft-delete and hard-delete paths.
 */
function killAgentSessions(agent: Agent): void {
  const agentName = agent.name
  if (!agentName) return

  // Kill sessions for all indices in the sessions array
  const sessions = agent.sessions || []
  for (const session of sessions) {
    const sessionName = computeSessionName(agentName, session.index)
    killSessionSync(sessionName)
    console.log(`[Agent Registry] Killed tmux session: ${sessionName}`)
  }

  // Also try to kill the base session name (in case sessions array is empty)
  if (sessions.length === 0) {
    killSessionSync(agentName)
    console.log(`[Agent Registry] Killed tmux session: ${agentName}`)
  }
}

/**
 * Create a backup of all agent data before permanent deletion.
 * Backup location: ~/.aimaestro/backups/agents/{id}-{timestamp}/
 * Backs up: agent data dir, legacy message dirs, AMP dir, registry entry, AMP index entry.
 */
/** The running device controller stops using a deleted or moved agent's key (it lives in server.mjs; B046). */
export function dropAgentDevices(id: string): void {
  try {
    (globalThis as unknown as { _deviceHost?: { dropAgent?(id: string): void } })._deviceHost?.dropAgent?.(id)
  } catch (error) {
    console.warn(`[Agent Registry] Could not drop the devices of ${id}:`, error)
  }
}

/** How long a deleted agent can be restored (AMP 22.5.5) */
export const RESTORE_DAYS = 30
const ampDirOf = (id: string) => path.join(os.homedir(), '.agent-messaging', 'agents', id)
/** A deleted agent's mail and identity wait here: outside agents/, so nothing delivers to it or reads it */
export const deletedAmpDirOf = (id: string) => path.join(os.homedir(), '.agent-messaging', 'deleted', id)

/** Until when a deleted agent can be restored, or null when it is not deleted or its time is over */
export function restorableUntil(agent: Pick<Agent, 'deletedAt'>, now = Date.now()): string | null {
  const until = Date.parse(agent.deletedAt || '') + RESTORE_DAYS * 86_400_000
  return until > now ? new Date(until).toISOString() : null
}

/** The deleted agents of this host that can still be restored, newest first; `mail`: its messages were kept */
export function listRestorableAgents(): { id: string; name: string; label?: string; deletedAt: string; restorableUntil: string; mail: boolean }[] {
  return loadAgents()
    .flatMap(a => {
      const until = restorableUntil(a)
      return until && (!a.hostId || isSelf(a.hostId))
        ? [{ id: a.id, name: a.name, label: a.label, deletedAt: a.deletedAt!, restorableUntil: until, mail: fs.existsSync(deletedAmpDirOf(a.id)) }]
        : []
    })
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
}

/** Bring a deleted agent back: same id, name, key and mail, asleep. Throws when its name or folder has a new owner. */
export function restoreAgent(id: string): Agent {
  const agents = loadAgents()
  const agent = agents.find(a => a.id === id)
  if (!agent || !restorableUntil(agent)) throw new Error('This agent cannot be restored')
  if (getAgentByName(agent.name)) throw new Error(`Another agent is now called "${agent.name}". Rename or delete it first.`)
  assertFolderFree(agent.runtime === 'docker' ? null : agent.workingDirectory || agent.sessions?.[0]?.workingDirectory, id, agents)

  const kept = deletedAmpDirOf(id)
  const moved = fs.existsSync(kept)
  if (moved) {
    fs.mkdirSync(path.dirname(ampDirOf(id)), { recursive: true })
    fs.renameSync(kept, ampDirOf(id)) // fails, changing nothing, when a messaging folder is already there
  }
  delete agent.deletedAt
  agent.status = 'offline'
  agent.sessions = (agent.sessions || []).map(s => ({ ...s, status: 'offline' as const }))
  if (!saveAgents(agents)) {
    if (moved) fs.renameSync(ampDirOf(id), kept)
    throw new Error('The agent list could not be saved')
  }
  invalidateAgentCache()
  if (moved) updateIndex(agent.name, id)
  announce('agent.created', agent)
  console.log(`[Agent Registry] Restored agent ${agent.name} (id: ${id})`)
  return agent
}

/** Remove the kept mail and identity of agents whose time to be restored is over. Only of agents the registry knows as deleted. */
export function purgeDeletedMail(now = Date.now()): number {
  let purged = 0
  for (const a of loadAgents()) {
    if (!a.deletedAt || !(Date.parse(a.deletedAt) + RESTORE_DAYS * 86_400_000 <= now) || !fs.existsSync(deletedAmpDirOf(a.id))) continue
    fs.rmSync(deletedAmpDirOf(a.id), { recursive: true, force: true })
    purged++
  }
  return purged
}

function backupAgentData(agent: Agent): string | null {
  const agentName = agent.name
  const backupBaseDir = path.join(AIMAESTRO_DIR, 'backups', 'agents')
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = path.join(backupBaseDir, `${agent.id}-${timestamp}`)

  try {
    fs.mkdirSync(backupDir, { recursive: true })

    // Backup agent data directory (~/.aimaestro/agents/{id}/)
    const agentDir = path.join(AGENTS_DIR, agent.id)
    if (fs.existsSync(agentDir)) {
      const backupAgentDir = path.join(backupDir, 'agent-data')
      // Never the key its devices trust (B046). The device list and the pictures stay
      const deviceKey = path.join(agentDir, 'devices', 'identity.json')
      fs.cpSync(agentDir, backupAgentDir, { recursive: true, dereference: true, filter: src => src !== deviceKey })
    }

    // Backup legacy message directories (~/.aimaestro/messages/{inbox,sent,archived}/{id}/)
    const messagesDir = path.join(AIMAESTRO_DIR, 'messages')
    for (const folder of ['inbox', 'sent', 'archived']) {
      const msgDir = path.join(messagesDir, folder, agent.id)
      if (fs.existsSync(msgDir)) {
        const backupMsgDir = path.join(backupDir, 'messages', folder)
        fs.cpSync(msgDir, backupMsgDir, { recursive: true, dereference: true })
      }
    }

    // Backup AMP directory (~/.agent-messaging/agents/{id}/)
    const ampUuidDir = [ampDirOf(agent.id), deletedAmpDirOf(agent.id)].find(d => fs.existsSync(d)) || ampDirOf(agent.id)
    if (fs.existsSync(ampUuidDir)) {
      const backupAmpDir = path.join(backupDir, 'amp-data')
      fs.cpSync(ampUuidDir, backupAmpDir, { recursive: true, dereference: true })
    }

    // Save registry entry as JSON (for restore)
    fs.writeFileSync(
      path.join(backupDir, 'registry-entry.json'),
      JSON.stringify(agent, null, 2)
    )

    // Save AMP name-to-UUID index entry (for restore)
    const ampIndexEntry = {
      agentName: agentName,
      agentId: agent.id,
      backedUpAt: new Date().toISOString(),
    }
    fs.writeFileSync(
      path.join(backupDir, 'amp-index-entry.json'),
      JSON.stringify(ampIndexEntry, null, 2)
    )

    console.log(`[Agent Registry] Backed up agent ${agentName} to ${backupDir}`)
    // Retention runs only here, right after a new backup. It never throws.
    pruneAgentBackups()
    return backupDir
  } catch (backupError) {
    console.warn(`[Agent Registry] Could not create pre-delete backup for ${agentName}:`, backupError)
    // Return null but do NOT block deletion — backup is best-effort
    return null
  }
}

/**
 * Delete an agent.
 *
 * @param id - Agent UUID
 * @param hard - If false (default), soft-delete: kill tmux sessions and mark agent as deleted
 *               in the registry. Its data stays, and its mail and identity wait 30 days for restoreAgent().
 *               If true, hard-delete: create a backup first, then permanently remove all data.
 */
export function deleteAgent(id: string, hard: boolean = false, opts: { keepSessions?: boolean } = {}): boolean {
  const agents = loadAgents()
  const agentToDelete = agents.find(a => a.id === id)

  if (!agentToDelete) {
    return false // Agent not found
  }

  const agentName = agentToDelete.name

  // Kill all tmux sessions belonging to this agent (both soft and hard delete)
  if (!opts.keepSessions) killAgentSessions(agentToDelete)

  if (!hard) {
    // --- Soft-delete path: mark as deleted, preserve agent data on disk, take AMP out of reach ---
    const agentIndex = agents.findIndex(a => a.id === id)
    const alreadyDeleted = !!agentToDelete.deletedAt
    agents[agentIndex].deletedAt ||= new Date().toISOString() // the 30 days count from the first delete
    agents[agentIndex].status = 'deleted'
    const saved = saveAgents(agents)
    invalidateAgentCache()
    if (saved && !alreadyDeleted) announce('agent.deleted', agentToDelete)
    dropAgentDevices(id)

    // Out of the messaging folder and the index, so a deleted agent receives nothing
    try {
      if (fs.existsSync(ampDirOf(id))) {
        fs.mkdirSync(path.dirname(deletedAmpDirOf(id)), { recursive: true, mode: 0o700 })
        fs.rmSync(deletedAmpDirOf(id), { recursive: true, force: true })
        fs.renameSync(ampDirOf(id), deletedAmpDirOf(id))
      }
      if (agentName) {
        removeFromIndex(agentName)
        console.log(`[Agent Registry] Removed ${agentName} from AMP index on soft-delete`)
      }
    } catch (ampError) {
      console.warn(`[Agent Registry] Could not clean up AMP for soft-deleted agent ${id}:`, ampError)
    }

    console.log(`[Agent Registry] Soft-deleted agent ${agentName} (id: ${id})`)
    return true
  }

  // --- Hard-delete path: backup first, then permanently remove all data ---

  // Create automatic backup before any destructive operation
  backupAgentData(agentToDelete)

  // Remove agent from registry
  const filtered = agents.filter(a => a.id !== id)
  const saved = saveAgents(filtered)
  invalidateAgentCache()
  // Purging an agent that was deleted before is not a second deletion
  if (saved && !agentToDelete.deletedAt) announce('agent.deleted', agentToDelete)
  dropAgentDevices(id)

  // Clean up agent-specific directory (database, etc.)
  const agentDir = path.join(AGENTS_DIR, id)
  if (fs.existsSync(agentDir)) {
    try {
      fs.rmSync(agentDir, { recursive: true })
    } catch (error) {
      console.error(`[Agent Registry] Failed to clean up agent directory ${id}:`, error)
    }
  }

  // Clean up message directories for this agent (legacy location)
  const messageBaseDir = path.join(AIMAESTRO_DIR, 'messages')
  const messageBoxes = ['inbox', 'sent', 'archived']

  for (const box of messageBoxes) {
    const boxDir = path.join(messageBaseDir, box, id)
    if (fs.existsSync(boxDir)) {
      try {
        fs.rmSync(boxDir, { recursive: true })
        console.log(`[Agent Registry] Cleaned up ${box} messages for agent ${id}`)
      } catch (error) {
        console.error(`[Agent Registry] Failed to clean up ${box} messages for agent ${id}:`, error)
      }
    }
  }

  // Clean up AMP directory (UUID dir) and remove from index
  try {
    const ampAgentsDir = path.join(os.homedir(), '.agent-messaging', 'agents')
    const uuidDir = path.join(ampAgentsDir, id)

    fs.rmSync(deletedAmpDirOf(id), { recursive: true, force: true })
    // Remove UUID directory
    if (fs.existsSync(uuidDir)) {
      fs.rmSync(uuidDir, { recursive: true })
      console.log(`[Agent Registry] Cleaned up AMP UUID dir for agent ${id}`)
    }

    // Remove from name→UUID index
    if (agentName) {
      removeFromIndex(agentName)
      console.log(`[Agent Registry] Removed ${agentName} from AMP index`)
    }
  } catch (ampError) {
    console.warn(`[Agent Registry] Could not clean up AMP directories for agent ${id}:`, ampError)
  }

  return true
}

/**
 * List all agents (summary view)
 * By default excludes soft-deleted agents. Pass includeDeleted=true to include them.
 */
export function listAgents(includeDeleted: boolean = false): AgentSummary[] {
  const agents = loadAgents()
  const filtered = includeDeleted ? agents : agents.filter(a => !a.deletedAt)

  return filtered.map(a => {
    const agentName = a.name || 'unknown'
    const sessions: AgentSession[] = a.sessions || []

    // Find first online session for deprecated currentSession field
    const onlineSession = sessions.find(s => s.status === 'online')
    const currentSession = onlineSession ? computeSessionName(agentName, onlineSession.index) : undefined

    return {
      id: a.id,
      name: agentName,
      label: a.label,
      avatar: a.avatar,
      kind: memberKind(a),
      platform: memberPlatform(a),
      hostId: a.hostId || getSelfHostId(),
      hostUrl: a.hostUrl,
      status: a.status,
      lastActive: a.lastActive,
      sessions,
      deployment: a.deployment,
      deletedAt: a.deletedAt,
      // DEPRECATED: for backward compatibility
      alias: agentName,
      currentSession,
    }
  })
}

/**
 * Update agent status
 */
export function updateAgentStatus(id: string, status: Agent['status']): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === id)

  if (index === -1) {
    return false
  }

  // Prevent accidentally resurrecting soft-deleted agents
  if (agents[index].deletedAt && status !== 'deleted') {
    return false
  }

  agents[index].status = status
  agents[index].lastActive = new Date().toISOString()

  const saved = saveAgents(agents)
  if (saved) invalidateAgentCache()
  return saved
}

/**
 * Link a session to an agent
 * Uses parseSessionName to determine session index from tmux session name
 */
export function linkSession(agentId: string, sessionName: string, workingDirectory?: string): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return false
  }

  // Parse session name to get index
  const { index: sessionIndex } = parseSessionName(sessionName)

  // Initialize sessions array if needed
  if (!agents[index].sessions) {
    agents[index].sessions = []
  }

  // Find or create session entry
  const existingSessionIdx = agents[index].sessions.findIndex(s => s.index === sessionIndex)
  const sessionData: AgentSession = {
    index: sessionIndex,
    status: 'online',
    workingDirectory,
    createdAt: new Date().toISOString(),
    lastActive: new Date().toISOString(),
  }

  if (existingSessionIdx >= 0) {
    agents[index].sessions[existingSessionIdx] = sessionData
  } else {
    agents[index].sessions.push(sessionData)
  }

  // Update agent-level working directory if not set, and not another agent's
  if (!agents[index].workingDirectory && !folderOwner(workingDirectory, agentId, agents)) {
    agents[index].workingDirectory = workingDirectory
  }

  agents[index].status = 'active'
  agents[index].lastActive = new Date().toISOString()

  const saved = saveAgents(agents)
  if (saved) invalidateAgentCache()
  // Let detached sessions in this dir self-identify (statusline + AMP).
  writeAgentDirHint(agents[index].name, agents[index].workingDirectory)
  trustProjectDirectory(agents[index].workingDirectory, agents[index].credential)
  return saved
}

/**
 * Update just the working directory for an agent's session
 * Used when the live tmux pwd differs from the stored workingDirectory
 */
export function updateAgentWorkingDirectory(agentId: string, workingDirectory: string, sessionIndex: number = 0): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return false
  }

  const oldWd = agents[index].workingDirectory
  if (oldWd === workingDirectory) {
    return true // No change needed
  }
  // The pane cd'd into another agent's folder: that is a visit, not a move
  const owner = folderOwner(workingDirectory, agentId, agents)
  if (owner) {
    console.log(`[Agent Registry] Not moving ${agentId.substring(0, 8)} to ${workingDirectory}: it belongs to ${owner.name}`)
    return false
  }

  console.log(`[Agent Registry] Updating workingDirectory for ${agentId.substring(0, 8)}:`)
  console.log(`[Agent Registry]   Old: ${oldWd}`)
  console.log(`[Agent Registry]   New: ${workingDirectory}`)

  // Update agent-level working directory
  agents[index].workingDirectory = workingDirectory
  agents[index].lastActive = new Date().toISOString()

  // Also update specific session if it exists
  if (agents[index].sessions) {
    const sessionIdx = agents[index].sessions.findIndex(s => s.index === sessionIndex)
    if (sessionIdx >= 0) {
      agents[index].sessions[sessionIdx].workingDirectory = workingDirectory
      agents[index].sessions[sessionIdx].lastActive = new Date().toISOString()
    }
  }

  // Also update preferences if they exist
  if (agents[index].preferences) {
    agents[index].preferences.defaultWorkingDirectory = workingDirectory
  }

  // NOTE: intentionally do NOT write the detached-session identity hint here.
  // This runs on transient tmux pwd sync (index-delta), so an agent that cd's
  // around would scatter/churn settings.local.json hints across subdirs. The
  // hint is written only at stable provisioning points: createAgent + linkSession.
  return saveAgents(agents)
}

/**
 * Unlink session from agent (mark as offline)
 * If sessionIndex provided, only marks that session offline
 * If no sessionIndex, marks all sessions offline
 */
export function unlinkSession(agentId: string, sessionIndex?: number): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return false
  }

  // Update sessions array
  if (agents[index].sessions) {
    if (sessionIndex !== undefined) {
      // Mark specific session offline
      const sessionIdx = agents[index].sessions.findIndex(s => s.index === sessionIndex)
      if (sessionIdx >= 0) {
        agents[index].sessions[sessionIdx].status = 'offline'
        agents[index].sessions[sessionIdx].lastActive = new Date().toISOString()
      }
    } else {
      // Mark all sessions offline
      agents[index].sessions.forEach(s => {
        s.status = 'offline'
        s.lastActive = new Date().toISOString()
      })
    }
  }

  // Check if any sessions are still online
  const hasOnlineSession = agents[index].sessions?.some(s => s.status === 'online') ?? false
  agents[index].status = hasOnlineSession ? 'active' : 'offline'
  agents[index].lastActive = new Date().toISOString()

  const saved = saveAgents(agents)
  if (saved) invalidateAgentCache()
  return saved
}

/**
 * Normalize tags to lowercase for case-insensitive handling
 */
function normalizeTags(tags?: string[]): string[] {
  if (!tags || tags.length === 0) return []
  return tags.map(tag => tag.toLowerCase())
}

/**
 * Search agents by query (name, label, taskDescription, tags)
 */
export function searchAgents(query: string): Agent[] {
  const agents = loadAgents()
  const lowerQuery = query.toLowerCase()

  return agents.filter(a => {
    if (a.deletedAt) return false
    const agentName = a.name || ''
    const agentLabel = a.label || ''
    return (
      agentName.toLowerCase().includes(lowerQuery) ||
      agentLabel.toLowerCase().includes(lowerQuery) ||
      a.taskDescription?.toLowerCase().includes(lowerQuery) ||
      a.tags?.some(tag => tag.toLowerCase().includes(lowerQuery))
    )
  })
}

/**
 * Resolve name/alias to agent ID
 * Supports formats: "name", "name@host", "uuid"
 * Used for messaging and other operations that reference agents by name
 *
 * @param nameOrId - Agent name, name@host, or UUID
 * @param defaultHostId - Optional default host if not specified in nameOrId
 */
export function resolveAlias(nameOrId: string, defaultHostId?: string): string | null {
  // Check for name@host format
  if (nameOrId.includes('@')) {
    const [name, hostId] = nameOrId.split('@')
    const agent = getAgentByName(name, hostId)
    return agent?.id || null
  }

  // Try by UUID first (globally unique)
  const byId = getAgent(nameOrId)
  if (byId) {
    return byId.id
  }

  // Try by name on specified or self host
  const hostId = defaultHostId || getSelfHostId()
  const agent = getAgentByName(nameOrId, hostId)
  return agent?.id || null
}

/**
 * Rename agent
 * Updates the agent name (which affects all derived session names)
 */
export function renameAgent(agentId: string, newName: string): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return false
  }

  // Get agent's host for per-host uniqueness check
  const agentHostId = agents[index].hostId || getSelfHostId()

  // Normalize to lowercase for case-insensitive consistency
  const normalizedNewName = newName.toLowerCase()

  // Check if new name already exists ON THIS HOST
  const existing = getAgentByName(normalizedNewName, agentHostId)
  if (existing && existing.id !== agentId) {
    console.error(`[Agent Registry] Cannot rename: agent "${normalizedNewName}" already exists on host "${agentHostId}"`)
    return false
  }

  const oldName = agents[index].name || agents[index].alias
  console.log(`[Agent Registry] Renaming agent from "${oldName}" to "${normalizedNewName}"`)

  agents[index].name = normalizedNewName
  // Clear deprecated alias
  delete agents[index].alias
  agents[index].lastActive = new Date().toISOString()

  const saved = saveAgents(agents)
  if (saved) invalidateAgentCache(oldName || undefined)
  if (saved && oldName !== normalizedNewName) announce('agent.updated', agents[index])

  // Update AMP name→UUID index and config.json
  if (saved && oldName) {
    try {
      renameInIndex(oldName, normalizedNewName, agentId)
      console.log(`[Agent Registry] Updated AMP index: ${oldName} -> ${normalizedNewName} (${agentId})`)

      // Update config.json name field inside the UUID dir
      const ampAgentsDir = path.join(os.homedir(), '.agent-messaging', 'agents')
      const configPath = path.join(ampAgentsDir, agentId, 'config.json')
      if (fs.existsSync(configPath)) {
        try {
          const configData = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
          if (configData.agent) {
            configData.agent.name = normalizedNewName
            if (configData.agent.address && typeof configData.agent.address === 'string') {
              const atIdx = configData.agent.address.indexOf('@')
              if (atIdx !== -1) {
                configData.agent.address = `${normalizedNewName}${configData.agent.address.substring(atIdx)}`
              }
            }
          }
          fs.writeFileSync(configPath, JSON.stringify(configData, null, 2))
        } catch {
          // Best-effort config update
        }
      }
    } catch (ampError) {
      console.warn(`[Agent Registry] Could not update AMP index for rename:`, ampError)
    }
  }

  return saved
}

/**
 * @deprecated Use renameAgent instead
 * Kept for backward compatibility
 */
export function renameAgentSession(oldSessionName: string, newSessionName: string): boolean {
  // Parse old session name to find agent
  const { agentName: oldAgentName } = parseSessionName(oldSessionName)
  const { agentName: newAgentName } = parseSessionName(newSessionName)

  const agent = getAgentByName(oldAgentName)
  if (!agent) {
    return false
  }

  // If agent name changed, rename the agent
  if (oldAgentName !== newAgentName) {
    return renameAgent(agent.id, newAgentName)
  }

  return true // Same agent name, nothing to do
}

/**
 * Delete agent by session name
 * Parses session name to find agent, then deletes it
 * @param hard - If true, permanently delete (with backup). Default false (soft-delete).
 */
export function deleteAgentBySession(sessionName: string, hard: boolean = false): boolean {
  const agent = getAgentBySession(sessionName)
  if (!agent) {
    return false
  }

  return deleteAgent(agent.id, hard)
}

/**
 * Add a session to an existing agent (for multi-session support)
 * Returns the new session index
 */
export function addSessionToAgent(agentId: string, workingDirectory?: string, role?: string): number | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  // Initialize sessions array if needed
  if (!agents[index].sessions) {
    agents[index].sessions = []
  }

  // Find next available index
  const existingIndices = agents[index].sessions.map(s => s.index)
  let nextIndex = 0
  while (existingIndices.includes(nextIndex)) {
    nextIndex++
  }

  // Add new session
  agents[index].sessions.push({
    index: nextIndex,
    status: 'offline',
    workingDirectory: workingDirectory || agents[index].workingDirectory,
    role,
    createdAt: new Date().toISOString(),
  })

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)

  return nextIndex
}

/**
 * Remove a session from an agent
 */
export function removeSessionFromAgent(agentId: string, sessionIndex: number): boolean {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return false
  }

  if (!agents[index].sessions) {
    return false
  }

  const sessionIdx = agents[index].sessions.findIndex(s => s.index === sessionIndex)
  if (sessionIdx === -1) {
    return false
  }

  // Kill the tmux session first
  const agentName = agents[index].name || agents[index].alias
  if (agentName) {
    const sessionName = computeSessionName(agentName, sessionIndex)
    try {
      killSessionSync(sessionName)
      console.log(`[Agent Registry] Killed tmux session: ${sessionName}`)
    } catch (error) {
      // Session might not exist
    }
  }

  // Remove from array
  agents[index].sessions.splice(sessionIdx, 1)
  agents[index].lastActive = new Date().toISOString()

  return saveAgents(agents)
}

// ============================================================================
// Email Identity Management
// ============================================================================

import type { EmailAddress, EmailIndexResponse, EmailConflictError, AMPAddress, AMPAddressIndexEntry } from '@/types/agent'

/**
 * Normalize email address for case-insensitive comparison
 */
function normalizeEmail(email: string): string {
  return email.toLowerCase().trim()
}

/**
 * Validate email format (basic RFC 5322 validation)
 */
function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  return emailRegex.test(email) && email.length <= 254
}

/**
 * Get email index - mapping of all email addresses to agent identity
 * Used by external gateways to build routing tables
 */
export function getEmailIndex(): EmailIndexResponse {
  const agents = loadAgents()
  const index: EmailIndexResponse = {}

  for (const agent of agents) {
    if (agent.deletedAt) continue
    const agentName = agent.name || 'unknown'
    const addresses = agent.tools?.email?.addresses || []

    // Handle legacy single-address format
    if (agent.tools?.email?.address && addresses.length === 0) {
      const legacyEmail = normalizeEmail(agent.tools.email.address)
      index[legacyEmail] = {
        agentId: agent.id,
        agentName,
        hostId: agent.hostId || getSelfHostId(),
        primary: true,
      }
    }

    // Handle new multi-address format
    for (const addr of addresses) {
      const email = normalizeEmail(addr.address)
      index[email] = {
        agentId: agent.id,
        agentName,
        hostId: agent.hostId || getSelfHostId(),
        displayName: addr.displayName,
        primary: addr.primary || false,
        metadata: addr.metadata,
      }
    }
  }

  return index
}

/**
 * Find agent by email address (local lookup only)
 * Returns agent ID if found, null otherwise
 */
export function findAgentByEmail(email: string): string | null {
  const normalizedEmail = normalizeEmail(email)
  const agents = loadAgents()

  for (const agent of agents) {
    if (agent.deletedAt) continue
    // Check legacy single-address format
    if (agent.tools?.email?.address) {
      if (normalizeEmail(agent.tools.email.address) === normalizedEmail) {
        return agent.id
      }
    }

    // Check new multi-address format
    const addresses = agent.tools?.email?.addresses || []
    for (const addr of addresses) {
      if (normalizeEmail(addr.address) === normalizedEmail) {
        return agent.id
      }
    }
  }

  return null
}

/**
 * Check if an email address is available (not claimed by any agent)
 * Checks local registry only - cross-host check happens at API layer
 */
export function isEmailAddressAvailableLocally(email: string, excludeAgentId?: string): boolean {
  const ownerId = findAgentByEmail(email)
  if (!ownerId) return true
  if (excludeAgentId && ownerId === excludeAgentId) return true
  return false
}

/**
 * Add an email address to an agent
 * Returns the updated agent or throws an error if address is already claimed
 */
export function addEmailAddress(
  agentId: string,
  emailAddress: EmailAddress
): Agent {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    throw new Error(`Agent not found: ${agentId}`)
  }

  const normalizedEmail = normalizeEmail(emailAddress.address)

  // Validate email format
  if (!isValidEmail(normalizedEmail)) {
    throw new Error(`Invalid email format: ${emailAddress.address}`)
  }

  // Check uniqueness locally
  const existingOwnerId = findAgentByEmail(normalizedEmail)
  if (existingOwnerId && existingOwnerId !== agentId) {
    const existingOwner = getAgent(existingOwnerId)
    const error: EmailConflictError = {
      error: 'conflict',
      message: `Email address ${normalizedEmail} is already claimed`,
      claimedBy: {
        agentName: existingOwner?.name || existingOwner?.alias || 'unknown',
        hostId: existingOwner?.hostId || getSelfHostId(),
      }
    }
    throw error
  }

  // Initialize tools.email if needed
  if (!agents[index].tools) {
    agents[index].tools = {}
  }
  if (!agents[index].tools.email) {
    agents[index].tools.email = {
      enabled: true,
      addresses: [],
    }
  }
  if (!agents[index].tools.email.addresses) {
    agents[index].tools.email.addresses = []
  }

  // Check max addresses limit (10)
  if (agents[index].tools.email.addresses.length >= 10) {
    throw new Error('Maximum of 10 email addresses per agent')
  }

  // Check if address already exists on this agent
  const existingIdx = agents[index].tools.email.addresses.findIndex(
    a => normalizeEmail(a.address) === normalizedEmail
  )
  if (existingIdx >= 0) {
    throw new Error(`Email address ${normalizedEmail} already exists on this agent`)
  }

  // If this is marked as primary, unmark other primaries
  if (emailAddress.primary) {
    agents[index].tools.email.addresses.forEach(a => {
      a.primary = false
    })
  }

  // Add the address (normalized)
  agents[index].tools.email.addresses.push({
    ...emailAddress,
    address: normalizedEmail,
  })

  // If this is the first address, make it primary
  if (agents[index].tools.email.addresses.length === 1) {
    agents[index].tools.email.addresses[0].primary = true
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()

  return agents[index]
}

/**
 * Remove an email address from an agent
 */
export function removeEmailAddress(agentId: string, email: string): Agent {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    throw new Error(`Agent not found: ${agentId}`)
  }

  const normalizedEmail = normalizeEmail(email)

  if (!agents[index].tools?.email?.addresses) {
    throw new Error(`Agent has no email addresses`)
  }

  const addrIndex = agents[index].tools.email.addresses.findIndex(
    a => normalizeEmail(a.address) === normalizedEmail
  )

  if (addrIndex === -1) {
    throw new Error(`Email address not found: ${email}`)
  }

  const wasRemovePrimary = agents[index].tools.email.addresses[addrIndex].primary

  // Remove the address
  agents[index].tools.email.addresses.splice(addrIndex, 1)

  // If we removed the primary, make the first remaining address primary
  if (wasRemovePrimary && agents[index].tools.email.addresses.length > 0) {
    agents[index].tools.email.addresses[0].primary = true
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()

  return agents[index]
}

/**
 * Get all email addresses for an agent
 */
export function getAgentEmailAddresses(agentId: string): EmailAddress[] {
  const agent = getAgent(agentId)
  if (!agent) return []

  const addresses: EmailAddress[] = []

  // Handle legacy single-address format
  if (agent.tools?.email?.address && (!agent.tools.email.addresses || agent.tools.email.addresses.length === 0)) {
    addresses.push({
      address: agent.tools.email.address,
      primary: true,
    })
  }

  // Handle new multi-address format
  if (agent.tools?.email?.addresses) {
    addresses.push(...agent.tools.email.addresses)
  }

  return addresses
}

/**
 * Update an existing email address on an agent
 */
export function updateEmailAddress(
  agentId: string,
  email: string,
  updates: Partial<Omit<EmailAddress, 'address'>>
): Agent {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    throw new Error(`Agent not found: ${agentId}`)
  }

  const normalizedEmail = normalizeEmail(email)

  if (!agents[index].tools?.email?.addresses) {
    throw new Error(`Agent has no email addresses`)
  }

  const addrIndex = agents[index].tools.email.addresses.findIndex(
    a => normalizeEmail(a.address) === normalizedEmail
  )

  if (addrIndex === -1) {
    throw new Error(`Email address not found: ${email}`)
  }

  // If setting this as primary, unmark other primaries
  if (updates.primary) {
    agents[index].tools.email.addresses.forEach(a => {
      a.primary = false
    })
  }

  // Update the address
  agents[index].tools.email.addresses[addrIndex] = {
    ...agents[index].tools.email.addresses[addrIndex],
    ...updates,
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()

  return agents[index]
}

// ============================================================================
// AMP Address Identity Management
// ============================================================================

/**
 * Normalize AMP address for case-insensitive comparison
 */
function normalizeAMPAddress(address: string): string {
  return address.toLowerCase().trim()
}

/**
 * Validate AMP address format (name@domain)
 */
function isValidAMPAddress(address: string): boolean {
  const ampRegex = /^[a-z0-9][a-z0-9._-]*@[a-z0-9][a-z0-9.-]+$/
  return ampRegex.test(address.toLowerCase()) && address.length <= 254
}

/**
 * Get AMP address index - mapping of all AMP addresses to agent identity
 */
export function getAMPAddressIndex(): Record<string, AMPAddressIndexEntry> {
  const agents = loadAgents()
  const index: Record<string, AMPAddressIndexEntry> = {}

  for (const agent of agents) {
    if (agent.deletedAt) continue
    const agentName = agent.name || 'unknown'
    const addresses = agent.tools?.amp?.addresses || []

    // Handle legacy single-address in metadata
    if (agent.metadata?.amp?.address && addresses.length === 0) {
      const legacyAddr = normalizeAMPAddress(agent.metadata.amp.address)
      index[legacyAddr] = {
        agentId: agent.id,
        agentName,
        hostId: agent.hostId || getSelfHostId(),
        provider: 'aimaestro.local',
        type: 'local',
      }
    }

    for (const addr of addresses) {
      const ampAddr = normalizeAMPAddress(addr.address)
      index[ampAddr] = {
        agentId: agent.id,
        agentName,
        hostId: agent.hostId || getSelfHostId(),
        provider: addr.provider,
        type: addr.type,
      }
    }
  }

  return index
}

/**
 * Find agent by AMP address (local lookup only)
 * Returns agent ID if found, null otherwise
 */
export function findAgentByAMPAddress(address: string): string | null {
  const normalizedAddr = normalizeAMPAddress(address)
  const agents = loadAgents()

  for (const agent of agents) {
    if (agent.deletedAt) continue
    // Check legacy single-address in metadata
    if (agent.metadata?.amp?.address) {
      if (normalizeAMPAddress(agent.metadata.amp.address) === normalizedAddr) {
        return agent.id
      }
    }

    // Check new multi-address format
    const addresses = agent.tools?.amp?.addresses || []
    for (const addr of addresses) {
      if (normalizeAMPAddress(addr.address) === normalizedAddr) {
        return agent.id
      }
    }
  }

  return null
}

/**
 * Get all AMP addresses for an agent
 */
export function getAgentAMPAddresses(agentId: string): AMPAddress[] {
  const agent = getAgent(agentId)
  if (!agent) return []

  const addresses: AMPAddress[] = []

  // Handle legacy single-address in metadata
  if (agent.metadata?.amp?.address && (!agent.tools?.amp?.addresses || agent.tools.amp.addresses.length === 0)) {
    addresses.push({
      address: agent.metadata.amp.address,
      provider: 'aimaestro.local',
      type: 'local',
      primary: true,
      tenant: agent.metadata.amp.tenant,
      registeredAt: agent.metadata.amp.registeredAt,
    })
  }

  // Handle new multi-address format
  if (agent.tools?.amp?.addresses) {
    addresses.push(...agent.tools.amp.addresses)
  }

  return addresses
}

/**
 * Add an AMP address to an agent
 * Returns the updated agent or throws an error if address is already claimed
 */
export function addAMPAddress(
  agentId: string,
  ampAddress: AMPAddress
): Agent {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    throw new Error(`Agent not found: ${agentId}`)
  }

  const normalizedAddr = normalizeAMPAddress(ampAddress.address)

  // Validate address format
  if (!isValidAMPAddress(normalizedAddr)) {
    throw new Error(`Invalid AMP address format: ${ampAddress.address}`)
  }

  // Check uniqueness locally
  const existingOwnerId = findAgentByAMPAddress(normalizedAddr)
  if (existingOwnerId && existingOwnerId !== agentId) {
    const existingOwner = getAgent(existingOwnerId)
    throw new Error(`AMP address ${normalizedAddr} is already claimed by ${existingOwner?.name || 'unknown'}`)
  }

  // Initialize tools.amp if needed
  if (!agents[index].tools) {
    agents[index].tools = {}
  }
  if (!agents[index].tools.amp) {
    agents[index].tools.amp = {
      enabled: true,
      addresses: [],
    }
  }
  if (!agents[index].tools.amp.addresses) {
    agents[index].tools.amp.addresses = []
  }

  // Check max addresses limit (10)
  if (agents[index].tools.amp.addresses.length >= 10) {
    throw new Error('Maximum of 10 AMP addresses per agent')
  }

  // Check if address already exists on this agent
  const existingIdx = agents[index].tools.amp.addresses.findIndex(
    a => normalizeAMPAddress(a.address) === normalizedAddr
  )
  if (existingIdx >= 0) {
    // Update existing address instead of throwing
    agents[index].tools.amp.addresses[existingIdx] = {
      ...agents[index].tools.amp.addresses[existingIdx],
      ...ampAddress,
      address: normalizedAddr,
    }
    agents[index].lastActive = new Date().toISOString()
    saveAgents(agents)
    invalidateAgentCache()
    return agents[index]
  }

  // If this is marked as primary, unmark other primaries
  if (ampAddress.primary) {
    agents[index].tools.amp.addresses.forEach(a => {
      a.primary = false
    })
  }

  // Add the address (normalized)
  agents[index].tools.amp.addresses.push({
    ...ampAddress,
    address: normalizedAddr,
  })

  // If this is the first address, make it primary
  if (agents[index].tools.amp.addresses.length === 1) {
    agents[index].tools.amp.addresses[0].primary = true
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()

  return agents[index]
}

/**
 * Remove an AMP address from an agent
 */
export function removeAMPAddress(agentId: string, address: string): Agent {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    throw new Error(`Agent not found: ${agentId}`)
  }

  const normalizedAddr = normalizeAMPAddress(address)

  if (!agents[index].tools?.amp?.addresses) {
    throw new Error(`Agent has no AMP addresses`)
  }

  const addrIndex = agents[index].tools.amp.addresses.findIndex(
    a => normalizeAMPAddress(a.address) === normalizedAddr
  )

  if (addrIndex === -1) {
    throw new Error(`AMP address not found: ${address}`)
  }

  const wasRemovePrimary = agents[index].tools.amp.addresses[addrIndex].primary

  // Remove the address
  agents[index].tools.amp.addresses.splice(addrIndex, 1)

  // If we removed the primary, make the first remaining address primary
  if (wasRemovePrimary && agents[index].tools.amp.addresses.length > 0) {
    agents[index].tools.amp.addresses[0].primary = true
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()

  return agents[index]
}

/**
 * Update an existing AMP address on an agent
 */
export function updateAMPAddress(
  agentId: string,
  address: string,
  updates: Partial<Omit<AMPAddress, 'address'>>
): Agent {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    throw new Error(`Agent not found: ${agentId}`)
  }

  const normalizedAddr = normalizeAMPAddress(address)

  if (!agents[index].tools?.amp?.addresses) {
    throw new Error(`Agent has no AMP addresses`)
  }

  const addrIndex = agents[index].tools.amp.addresses.findIndex(
    a => normalizeAMPAddress(a.address) === normalizedAddr
  )

  if (addrIndex === -1) {
    throw new Error(`AMP address not found: ${address}`)
  }

  // If setting this as primary, unmark other primaries
  if (updates.primary) {
    agents[index].tools.amp.addresses.forEach(a => {
      a.primary = false
    })
  }

  // Update the address
  agents[index].tools.amp.addresses[addrIndex] = {
    ...agents[index].tools.amp.addresses[addrIndex],
    ...updates,
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)
  invalidateAgentCache()

  return agents[index]
}

// ============================================================================
// Skills Management
// ============================================================================

import type { AgentSkillsConfig, AgentCustomSkill } from '@/types/agent'

/**
 * Default AI Maestro skills included with every agent
 */
export const DEFAULT_AI_MAESTRO_SKILLS = [
  'agent-messaging',
  'docs-search',
  'graph-query',
  'memory-search',
  'planning',
]

/**
 * Get skills configuration for an agent
 * Returns default config if agent has no skills configured
 */
export function getAgentSkills(agentId: string): AgentSkillsConfig | null {
  const agent = getAgent(agentId)
  if (!agent) return null

  return agent.skills || {
    marketplace: [],
    aiMaestro: {
      enabled: true,
      skills: DEFAULT_AI_MAESTRO_SKILLS,
    },
    custom: [],
  }
}

/**
 * Add marketplace skills to an agent
 * @param agentId - Agent ID
 * @param skillsToAdd - Array of skill objects to add
 * @returns Updated agent or null if agent not found
 */
export function addMarketplaceSkills(
  agentId: string,
  skillsToAdd: Array<{
    id: string
    marketplace: string
    plugin: string
    name: string
    version?: string
  }>
): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  // Initialize skills if not present
  if (!agents[index].skills) {
    agents[index].skills = {
      marketplace: [],
      aiMaestro: {
        enabled: true,
        skills: DEFAULT_AI_MAESTRO_SKILLS,
      },
      custom: [],
    }
  }

  const now = new Date().toISOString()

  for (const skill of skillsToAdd) {
    // Check if already installed
    const existing = agents[index].skills!.marketplace.find(s => s.id === skill.id)
    if (existing) {
      // Update version if provided
      if (skill.version) {
        existing.version = skill.version
      }
      continue
    }

    // Add new skill
    agents[index].skills!.marketplace.push({
      id: skill.id,
      marketplace: skill.marketplace,
      plugin: skill.plugin,
      name: skill.name,
      version: skill.version,
      installedAt: now,
    })
  }

  agents[index].lastActive = now
  saveAgents(agents)

  return agents[index]
}

/**
 * Remove marketplace skills from an agent
 * @param agentId - Agent ID
 * @param skillIds - Array of skill IDs to remove
 * @returns Updated agent or null if agent not found
 */
export function removeMarketplaceSkills(agentId: string, skillIds: string[]): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  if (!agents[index].skills?.marketplace) {
    return agents[index]
  }

  agents[index].skills!.marketplace = agents[index].skills!.marketplace.filter(
    s => !skillIds.includes(s.id)
  )

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)

  return agents[index]
}

/**
 * Add a custom skill to an agent
 * Custom skills are stored in the agent's folder: ~/.aimaestro/agents/{id}/skills/
 * @param agentId - Agent ID
 * @param skill - Custom skill to add
 * @returns Updated agent or null if agent not found
 */
export function addCustomSkill(
  agentId: string,
  skill: {
    name: string
    content: string
    description?: string
  }
): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  // Initialize skills if not present
  if (!agents[index].skills) {
    agents[index].skills = {
      marketplace: [],
      aiMaestro: {
        enabled: true,
        skills: DEFAULT_AI_MAESTRO_SKILLS,
      },
      custom: [],
    }
  }

  const now = new Date().toISOString()

  // Check if skill with same name exists
  const existingIndex = agents[index].skills!.custom.findIndex(
    s => s.name.toLowerCase() === skill.name.toLowerCase()
  )

  // Write skill file to agent's folder
  const agentSkillsDir = path.join(AGENTS_DIR, agentId, 'skills', skill.name)
  const skillFilePath = path.join(agentSkillsDir, 'SKILL.md')
  const relativePath = path.join('skills', skill.name)

  try {
    fs.mkdirSync(agentSkillsDir, { recursive: true })
    fs.writeFileSync(skillFilePath, skill.content, 'utf-8')
  } catch (error) {
    console.error('Failed to write custom skill file:', error)
    return null
  }

  const customSkill: AgentCustomSkill = {
    name: skill.name,
    path: relativePath,
    description: skill.description,
    createdAt: existingIndex >= 0 ? agents[index].skills!.custom[existingIndex].createdAt : now,
    updatedAt: now,
  }

  if (existingIndex >= 0) {
    // Update existing
    agents[index].skills!.custom[existingIndex] = customSkill
  } else {
    // Add new
    agents[index].skills!.custom.push(customSkill)
  }

  agents[index].lastActive = now
  saveAgents(agents)

  return agents[index]
}

/**
 * Remove a custom skill from an agent
 * Also deletes the skill file from disk
 * @param agentId - Agent ID
 * @param skillName - Name of the custom skill to remove
 * @returns Updated agent or null if agent not found
 */
export function removeCustomSkill(agentId: string, skillName: string): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  if (!agents[index].skills?.custom) {
    return agents[index]
  }

  // Find the skill
  const skillIndex = agents[index].skills!.custom.findIndex(
    s => s.name.toLowerCase() === skillName.toLowerCase()
  )

  if (skillIndex === -1) {
    return agents[index]
  }

  // Get the path and try to delete the file
  const skill = agents[index].skills!.custom[skillIndex]
  const skillDir = path.join(AGENTS_DIR, agentId, skill.path)

  try {
    if (fs.existsSync(skillDir)) {
      fs.rmSync(skillDir, { recursive: true })
    }
  } catch (error) {
    console.error('Failed to delete custom skill folder:', error)
    // Continue anyway to remove from registry
  }

  // Remove from registry
  agents[index].skills!.custom.splice(skillIndex, 1)

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)

  return agents[index]
}

/**
 * Update AI Maestro skills configuration for an agent
 * @param agentId - Agent ID
 * @param config - New AI Maestro config
 * @returns Updated agent or null if agent not found
 */
export function updateAiMaestroSkills(
  agentId: string,
  config: {
    enabled?: boolean
    skills?: string[]
  }
): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  // Initialize skills if not present
  if (!agents[index].skills) {
    agents[index].skills = {
      marketplace: [],
      aiMaestro: {
        enabled: true,
        skills: DEFAULT_AI_MAESTRO_SKILLS,
      },
      custom: [],
    }
  }

  if (config.enabled !== undefined) {
    agents[index].skills!.aiMaestro.enabled = config.enabled
  }

  if (config.skills !== undefined) {
    agents[index].skills!.aiMaestro.skills = config.skills
  }

  agents[index].lastActive = new Date().toISOString()
  saveAgents(agents)

  return agents[index]
}

// ============================================================================
// HOST ID NORMALIZATION (Phase 1: AMP Protocol Fix)
// ============================================================================

/**
 * Normalize a hostId to canonical format for AMP compatibility
 * - Lowercase for case-insensitive consistency
 * - Strip .local suffix (macOS Bonjour/mDNS)
 * - Convert legacy 'local' to actual hostname
 *
 * @param hostId - Raw host ID (could be 'local', 'Juans-MacBook-Pro.local', etc.)
 * @returns Canonical hostId (lowercase, no .local suffix)
 */
export function normalizeHostId(hostId: string | undefined): string {
  const selfHostId = getSelfHostId()

  // Handle undefined or empty
  if (!hostId || hostId === '' || hostId === 'local') {
    return selfHostId
  }

  // Migrate stale hostnames: if isSelf() recognizes this hostId (via aliases/IPs)
  // but it doesn't match the current hostname, update it to the canonical self ID.
  // This handles hostname drift (e.g. milo-dock.internal → shanes-m3-pro-mbp).
  if (isSelf(hostId) && hostId.toLowerCase().replace(/\.local$/, '') !== selfHostId) {
    return selfHostId
  }

  // Normalize: lowercase and strip .local suffix
  return hostId.toLowerCase().replace(/\.local$/, '')
}

/**
 * Check if a hostId needs normalization
 * @param hostId - Host ID to check
 * @returns true if hostId is not in canonical format
 */
export function needsHostIdNormalization(hostId: string | undefined): boolean {
  if (!hostId) return true
  if (hostId === 'local') return true
  if (hostId !== hostId.toLowerCase()) return true
  if (hostId.endsWith('.local')) return true
  // Stale self-hostname: isSelf() recognizes it but it doesn't match current hostname
  const selfHostId = getSelfHostId()
  if (isSelf(hostId) && hostId.toLowerCase().replace(/\.local$/, '') !== selfHostId) return true
  return false
}

/**
 * Normalize all agent hostIds to canonical format
 * Fixes agents with:
 * - Legacy 'local' hostId
 * - Mixed case hostIds (e.g., 'Juans-MacBook-Pro')
 * - .local suffix (e.g., 'juans-macbook-pro.local')
 *
 * @returns { updated: number, skipped: number, agents: { id: string, name: string, oldHostId: string, newHostId: string }[] }
 */
export function normalizeAllAgentHostIds(): {
  updated: number
  skipped: number
  agents: { id: string, name: string, oldHostId: string, newHostId: string }[]
} {
  const agents = loadAgents()
  const result = {
    updated: 0,
    skipped: 0,
    agents: [] as { id: string, name: string, oldHostId: string, newHostId: string }[]
  }

  let hasChanges = false

  for (const agent of agents) {
    const oldHostId = agent.hostId || 'local'
    const newHostId = normalizeHostId(agent.hostId)

    if (oldHostId !== newHostId) {
      agent.hostId = newHostId
      // Also normalize hostName and hostUrl if they reference this host
      if (agent.hostName) {
        agent.hostName = normalizeHostId(agent.hostName)
      }
      result.updated++
      result.agents.push({
        id: agent.id,
        name: agent.name || 'unknown',
        oldHostId,
        newHostId
      })
      hasChanges = true
    } else {
      result.skipped++
    }
  }

  if (hasChanges) {
    saveAgents(agents)
    console.log(`[Agent Registry] Normalized ${result.updated} agent hostIds`)
  }

  return result
}

/**
 * Get agents grouped by hostId for mesh directory
 * @returns Map of hostId -> array of agents
 */
export function getAgentsByHost(includeDeleted: boolean = false): Map<string, Agent[]> {
  const agents = loadAgents()
  const byHost = new Map<string, Agent[]>()

  for (const agent of agents) {
    // Skip soft-deleted agents unless caller explicitly requests them
    if (!includeDeleted && agent.deletedAt) continue
    const hostId = normalizeHostId(agent.hostId)
    if (!byHost.has(hostId)) {
      byHost.set(hostId, [])
    }
    byHost.get(hostId)!.push(agent)
  }

  return byHost
}

/**
 * Get a summary of hostId inconsistencies for diagnosis
 * @returns Summary of all unique hostIds and agent counts
 */
export function diagnoseHostIds(): {
  canonical: string
  hostIds: { hostId: string, count: number, needsNormalization: boolean }[]
  totalAgents: number
  agentsNeedingNormalization: number
} {
  const agents = loadAgents()
  const canonical = getSelfHostId()
  const hostIdCounts = new Map<string, number>()

  for (const agent of agents) {
    const hostId = agent.hostId || 'local'
    hostIdCounts.set(hostId, (hostIdCounts.get(hostId) || 0) + 1)
  }

  const hostIds = Array.from(hostIdCounts.entries()).map(([hostId, count]) => ({
    hostId,
    count,
    needsNormalization: needsHostIdNormalization(hostId)
  }))

  const agentsNeedingNormalization = hostIds
    .filter(h => h.needsNormalization)
    .reduce((sum, h) => sum + h.count, 0)

  return {
    canonical,
    hostIds,
    totalAgents: agents.length,
    agentsNeedingNormalization
  }
}

// ============================================================================
// MESH-WIDE AGENT OPERATIONS (Phase 2: AMP Registration Enforcement)
// ============================================================================

/**
 * Check if an agent name exists locally (on this host)
 * @param name - Agent name to check
 * @returns Agent if found, null otherwise
 */
export function checkLocalAgentExists(name: string): Agent | null {
  const selfHostId = getSelfHostId()
  return getAgentByName(name, selfHostId)
}

/**
 * Check if an agent name exists anywhere in the mesh
 * This queries all known peer hosts to ensure mesh-wide uniqueness
 *
 * @param name - Agent name to check
 * @param timeout - Timeout in ms for peer queries (default: 5000)
 * @returns { exists: boolean, host?: string, agent?: AgentSummary }
 */
export async function checkMeshAgentExists(
  name: string,
  timeout: number = 5000
): Promise<{
  exists: boolean
  host?: string
  agent?: AgentSummary
  checkedHosts: string[]
  failedHosts: string[]
}> {
  const { getPeerHosts } = await import('./hosts-config')

  const result = {
    exists: false,
    host: undefined as string | undefined,
    agent: undefined as AgentSummary | undefined,
    checkedHosts: [] as string[],
    failedHosts: [] as string[]
  }

  // Check locally first — exact name, then alias. Never part of a name (B061). A pending agent here does not
  // hide an approved one on another computer: it is the answer only when no other is found.
  const selfHostId = getSelfHostId()
  const localAgent = getAgentByName(name, selfHostId)
    || getAgentByAlias(name, selfHostId)
    || getAgentByNameAnyHost(name)
    || getAgentByAliasAnyHost(name)
  const pendingHere = localAgent?.registrationStatus === 'pending' ? localAgent : null
  if (localAgent && !pendingHere) {
    result.exists = true
    result.host = selfHostId
    result.agent = {
      id: localAgent.id,
      name: localAgent.name || '',
      label: localAgent.label,
      hostId: localAgent.hostId || selfHostId,
      status: localAgent.status,
      lastActive: localAgent.lastActive,
      sessions: localAgent.sessions || [],
      deployment: localAgent.deployment
    }
    result.checkedHosts.push(selfHostId)
    return result
  }
  result.checkedHosts.push(selfHostId)

  // A connected peer's /mesh copy answers with the same rules the peer itself uses (lib/messageQueue.ts
  // resolveAgent): id, exact name, alias, then a session name ("website_1"). Never part of a name (B061).
  // Its list is complete, so a connected peer is never asked; only peers off the mesh are.
  const normalizedName = name.toLowerCase()
  const { findInMesh } = await import('./owning-host')
  const usable = (a: any) => a.registrationStatus !== 'pending' && !a.deletedAt
  const nameOf = (a: any) => (a.name || '').toLowerCase()
  const sessionBase = parseSessionName(name).agentName.toLowerCase()
  const hit = findInMesh(a => usable(a) && a.id === name)
    || findInMesh(a => usable(a) && nameOf(a) === normalizedName)
    || findInMesh(a => usable(a) && (a.alias || '').toLowerCase() === normalizedName)
    || findInMesh(a => usable(a) && nameOf(a) === sessionBase)
  if (hit) {
    result.exists = true
    result.host = hit.hostId
    const a = hit.agent
    result.agent = { id: a.id, name: a.name || a.alias || '', label: a.label, hostId: a.hostId || hit.hostId, status: a.status, lastActive: a.lastActive, sessions: a.sessions || [], deployment: a.deployment }
    result.checkedHosts.push(hit.hostId)
    return result
  }

  // Peers on the mesh have answered (no match); ask only the others
  const { peerAgents } = await import('@/services/shared-state')
  const peerHosts = getPeerHosts().filter(h => {
    if (peerAgents.get(h.id)?.connected) { result.checkedHosts.push(h.id); return false }
    return true
  })

  const checks = peerHosts.map(async (host) => {
    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), timeout)

      const response = await fetch(`${host.url}/api/agents/by-name/${encodeURIComponent(normalizedName)}`, {
        signal: controller.signal, headers: hostAuthHeaders(host)
      })
      clearTimeout(timeoutId)

      if (response.ok) {
        const data = await response.json()
        if (data.agent) {
          return { host: host.id, agent: data.agent, success: true }
        }
      }
      return { host: host.id, success: true }
    } catch (error) {
      return { host: host.id, success: false, error }
    }
  })

  const results = await Promise.all(checks)

  for (const checkResult of results) {
    if (checkResult.success) {
      result.checkedHosts.push(checkResult.host)
      if (checkResult.agent) {
        result.exists = true
        result.host = checkResult.host
        result.agent = checkResult.agent
        // Found a match, but continue to build full list of checked hosts
      }
    } else {
      result.failedHosts.push(checkResult.host)
    }
  }

  // Nobody else has the name: the pending agent here answers (the route then says it waits for approval)
  if (!result.exists && pendingHere) {
    result.exists = true
    result.host = selfHostId
    result.agent = { id: pendingHere.id, name: pendingHere.name || '', label: pendingHere.label, hostId: pendingHere.hostId || selfHostId, status: pendingHere.status, lastActive: pendingHere.lastActive, sessions: pendingHere.sessions || [], deployment: pendingHere.deployment }
  }
  return result
}

/**
 * Mark an agent as AMP-registered
 * Sets the ampRegistered flag and stores AMP metadata
 *
 * @param agentId - Agent ID
 * @param ampData - AMP registration data
 */
export function markAgentAsAMPRegistered(
  agentId: string,
  ampData: {
    address: string
    tenant: string
    fingerprint: string
    did?: string | null
    registeredAt: string
    apiKeyHash?: string
  }
): Agent | null {
  const agents = loadAgents()
  const index = agents.findIndex(a => a.id === agentId)

  if (index === -1) {
    return null
  }

  // Set AMP-registered flag and metadata
  agents[index].ampRegistered = true
  agents[index].metadata = {
    ...agents[index].metadata,
    amp: {
      ...agents[index].metadata?.amp,
      address: ampData.address,
      tenant: ampData.tenant,
      fingerprint: ampData.fingerprint,
      ...(ampData.did ? { did: ampData.did } : {}),
      registeredAt: ampData.registeredAt,
      apiKeyHash: ampData.apiKeyHash
    }
  }
  agents[index].lastActive = new Date().toISOString()

  // Backfill: also add the address to the AMP addresses collection if not already present
  if (ampData.address) {
    if (!agents[index].tools) {
      agents[index].tools = {}
    }
    if (!agents[index].tools.amp) {
      agents[index].tools.amp = { enabled: true, addresses: [] }
    }
    if (!agents[index].tools.amp.addresses) {
      agents[index].tools.amp.addresses = []
    }

    const normalizedAddr = ampData.address.toLowerCase().trim()
    const alreadyExists = agents[index].tools.amp.addresses.some(
      a => a.address.toLowerCase().trim() === normalizedAddr
    )
    if (!alreadyExists) {
      // Determine provider from address domain
      const domain = normalizedAddr.split('@')[1] || 'aimaestro.local'
      const isLocal = domain.includes('aimaestro.local')

      // If this is the first address, make it primary
      const isPrimary = agents[index].tools.amp.addresses.length === 0

      agents[index].tools.amp.addresses.push({
        address: normalizedAddr,
        provider: domain,
        type: isLocal ? 'local' : 'cloud',
        primary: isPrimary,
        tenant: ampData.tenant,
        registeredAt: ampData.registeredAt,
      })
    }
  }

  saveAgents(agents)
  return agents[index]
}

/**
 * Get all AMP-registered agents
 */
export function getAMPRegisteredAgents(): Agent[] {
  const agents = loadAgents()
  return agents.filter(a => !a.deletedAt && a.ampRegistered === true)
}

/**
 * Get all non-AMP-registered agents (legacy agents)
 */
export function getLegacyAgents(): Agent[] {
  const agents = loadAgents()
  return agents.filter(a => !a.deletedAt && a.ampRegistered !== true)
}
