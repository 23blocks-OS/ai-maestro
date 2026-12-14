import { promises as fs } from 'fs'
import { displayNameFor } from '@/lib/mesh-directory'
import { presentStoredMessage } from '@/lib/content-security'
import * as fsSync from 'fs'
import path from 'path'
import os from 'os'
import { getSelfHost, getSelfHostId, isSelf } from './hosts-config-server.mjs'
import { getAgentBySession, getAgentByName, getAgentByNameAnyHost, getAgentByAlias, getAgentByAliasAnyHost, getAgent } from './agent-registry'
import { parseSessionName, computeSessionName } from '@/types/agent'
import type { Agent } from '@/types/agent'

/**
 * Get this host's name for messages
 * Uses the hostname (e.g., 'macbook-pro', 'mac-mini') for cross-host compatibility
 */
function getSelfHostName(): string {
  try {
    const selfHost = getSelfHost()
    return selfHost.name || getSelfHostId() || 'unknown-host'
  } catch {
    return getSelfHostId() || 'unknown-host'
  }
}

export interface Message {
  id: string
  from: string           // Agent ID (or session name for backward compat)
  fromAlias?: string     // Agent name for addressing (e.g., "23blocks-api-auth")
  fromLabel?: string     // Agent display label (e.g., "API Authentication")
  fromSession?: string   // Actual session name (for delivery)
  fromHost?: string      // Host ID where sender resides (e.g., 'macbook-pro', 'mac-mini')
  fromVerified?: boolean // True if sender is a registered agent, false for external agents
  senderKind?: string    // Federation mail: 'contact' (see contactId) or 'unknown_outside'; a person: 'person'
  contactId?: string     // The saved contact this mail came from (/api/contacts)
  to: string             // Agent ID (or session name for backward compat)
  toAlias?: string       // Agent name for addressing
  toLabel?: string       // Agent display label
  toSession?: string     // Actual session name (for delivery)
  toHost?: string        // Host ID where recipient resides
  timestamp: string
  subject: string
  priority: 'low' | 'normal' | 'high' | 'urgent'
  status: 'unread' | 'read' | 'archived'
  content: {
    type: 'request' | 'response' | 'notification' | 'update'
    message: string
    context?: Record<string, any>
    attachments?: Array<{
      name: string
      path: string
      type: string
    }>
  }
  inReplyTo?: string
  forwardedFrom?: {
    originalMessageId: string
    originalFrom: string
    originalTo: string
    originalTimestamp: string
    forwardedBy: string
    forwardedAt: string
    forwardNote?: string
  }
  // AMP Protocol fields (for cryptographic verification)
  amp?: {
    signature?: string           // Ed25519 signature of envelope (base64)
    senderPublicKey?: string     // Sender's public key (hex)
    signatureVerified?: boolean  // True if signature was cryptographically verified
    ampAddress?: string          // Full AMP address (name@tenant.provider)
    envelopeId?: string          // Original AMP envelope ID
  }
}

export interface MessageSummary {
  id: string
  from: string
  fromAlias?: string
  fromLabel?: string      // Agent display label
  fromHost?: string
  fromVerified?: boolean  // True if sender is registered, false for external agents
  senderKind?: string     // As on Message
  contactId?: string
  to: string
  toAlias?: string
  toLabel?: string        // Agent display label
  toHost?: string
  timestamp: string
  subject: string
  priority: 'low' | 'normal' | 'high' | 'urgent'
  status: 'unread' | 'read' | 'archived'
  type: 'request' | 'response' | 'notification' | 'update'
  preview: string
  viaSlack?: boolean  // True if message originated from Slack bridge
}

interface ResolvedAgent {
  agentId: string
  alias: string
  displayName?: string
  sessionName?: string  // Current tmux session (may be null if offline)
  hostId?: string       // Host ID (e.g., 'macbook-pro', 'mac-mini')
  hostUrl?: string      // Full URL to reach this agent's host (e.g., 'http://localhost:23000')
}

const AMP_AGENTS_DIR = path.join(os.homedir(), '.agent-messaging', 'agents')
const CLEANUP_FLAG = path.join(os.homedir(), '.agent-messaging', '.cleanup-old-duplicates-done')

// === One-time cleanup: remove old-format duplicate messages (msg-*.json) ===
// Migration scripts created dash-format copies alongside underscore-format originals.
// The dash copies lack proper status fields, causing phantom unread counts.
// Runs once on first message read, then writes a flag file to never run again.
let _cleanupTriggered = false
function triggerOldDuplicateCleanup(): void {
  if (_cleanupTriggered) return
  _cleanupTriggered = true

  // Check flag file synchronously to avoid async race
  try {
    fsSync.accessSync(CLEANUP_FLAG)
    return // Already done
  } catch {
    // Not done yet — run cleanup in background
  }

  // Run cleanup async, non-blocking
  ;(async () => {
    let totalDeleted = 0
    try {
      const agents = await fs.readdir(AMP_AGENTS_DIR)
      for (const agentId of agents) {
        if (agentId.startsWith('.')) continue
        for (const box of ['inbox', 'sent']) {
          const boxDir = path.join(AMP_AGENTS_DIR, agentId, 'messages', box)
          let senderDirs: string[]
          try { senderDirs = await fs.readdir(boxDir) } catch { continue }
          for (const senderDir of senderDirs) {
            const senderPath = path.join(boxDir, senderDir)
            let stat
            try { stat = await fs.stat(senderPath) } catch { continue }
            if (!stat.isDirectory()) continue
            let files: string[]
            try { files = await fs.readdir(senderPath) } catch { continue }
            for (const file of files) {
              if (file.startsWith('msg-') && file.endsWith('.json')) {
                try {
                  await fs.unlink(path.join(senderPath, file))
                  totalDeleted++
                } catch { /* best effort */ }
              }
            }
          }
        }
      }

      // Write flag file
      await fs.mkdir(path.dirname(CLEANUP_FLAG), { recursive: true })
      await fs.writeFile(CLEANUP_FLAG, `Cleaned ${totalDeleted} old-format duplicates at ${new Date().toISOString()}\n`)

      if (totalDeleted > 0) {
        console.log(`[MessageQueue] Cleaned ${totalDeleted} old-format duplicate messages (one-time migration)`)
      }
    } catch (error) {
      console.error('[MessageQueue] Old duplicate cleanup failed (non-fatal):', error)
    }
  })()
}

// === AMP Per-Agent Directory Support (AMP Protocol) ===
// ALL directories are keyed by agent UUID. NEVER use agent names.

function getAMPInboxDir(agentUUID: string): string {
  return path.join(AMP_AGENTS_DIR, agentUUID, 'messages', 'inbox')
}

function getAMPSentDir(agentUUID: string): string {
  return path.join(AMP_AGENTS_DIR, agentUUID, 'messages', 'sent')
}

function extractAgentNameFromAddress(address: string): string {
  const atIndex = address.indexOf('@')
  if (atIndex === -1) return address
  return address.substring(0, atIndex)
}

function extractHostFromAddress(address: string): string | undefined {
  const atIndex = address.indexOf('@')
  if (atIndex === -1) return undefined
  const hostPart = address.substring(atIndex + 1)
  return hostPart.split('.')[0]
}

/** Normalize AMP message IDs (underscores) to internal format (dashes) */
function normalizeMessageId(id: string): string {
  return id.replace(/_/g, '-')
}

/** Convert an AMP envelope-format message to internal Message format */
const QUARANTINE_DIR = '.quarantine'

/**
 * Move a malformed message file to `<inbox>/.quarantine/` (never deleted) so it
 * is not re-read and re-logged on every poll. Logs one line with the file id.
 */
function quarantineMalformed(filePath: string, inboxRoot: string, id: string): void {
  try {
    const qDir = path.join(inboxRoot, QUARANTINE_DIR)
    fsSync.mkdirSync(qDir, { recursive: true })
    let dest = path.join(qDir, path.basename(filePath))
    if (fsSync.existsSync(dest)) dest = `${dest}.${Date.now()}`
    fsSync.renameSync(filePath, dest)
    console.warn(`[MessageQueue] Quarantined malformed message ${id} (missing required envelope fields) -> ${dest}`)
  } catch (error) {
    console.warn(`[MessageQueue] Malformed message ${id} could not be quarantined: ${(error as Error).message}`)
  }
}

function convertAMPToMessage(ampMsg: any, source?: { filePath: string; inboxRoot: string }): Message | null {
  const envelope = ampMsg.envelope
  const payload = ampMsg.payload
  if (!envelope || !payload) return null

  // Validate required envelope fields individually (defense-in-depth against malformed AMP messages)
  if (!envelope.id || !envelope.from || !envelope.to || !envelope.subject) {
    const badId = envelope.id || (source ? path.basename(source.filePath) : 'unknown')
    if (source) {
      quarantineMalformed(source.filePath, source.inboxRoot, badId)
    } else {
      console.warn(`[MessageQueue] Skipping message with missing required envelope fields: ${badId}`)
    }
    return null
  }

  const fromName = extractAgentNameFromAddress(envelope.from)
  const toName = extractAgentNameFromAddress(envelope.to)
  const fromHost = extractHostFromAddress(envelope.from)
  const toHost = extractHostFromAddress(envelope.to)
  const id = normalizeMessageId(envelope.id)
  const status = ampMsg.metadata?.status || ampMsg.local?.status || 'unread'
  const verification = ampMsg.local?.verification

  // B033: the name this host knows the sender by, never one the sender wrote; older messages ask the directory now
  const fromLabel = ampMsg.local?.from_name || displayNameFor(envelope.from)

  return {
    id,
    from: fromName,
    fromAlias: fromName,
    ...(fromLabel ? { fromLabel } : {}),
    fromHost,
    ...(verification?.sender_kind ? { senderKind: verification.sender_kind } : {}),
    ...(verification?.contact_id ? { contactId: verification.contact_id } : {}),
    to: toName,
    toAlias: toName,
    toHost,
    timestamp: envelope.timestamp || new Date().toISOString(),
    subject: envelope.subject,
    priority: envelope.priority || 'normal',
    status: status as Message['status'],
    content: {
      type: payload.type || 'notification',
      // Shown to agents (the sweeper, the poll) and people: wrapped by trust, the stored copy stays as signed
      message: presentStoredMessage(ampMsg),
      context: payload.context || undefined,
    },
    inReplyTo: envelope.in_reply_to || undefined,
  }
}

const STATUSES = new Set(['unread', 'read', 'archived'])
const PRIORITIES = new Set(['low', 'normal', 'high', 'urgent'])
const TYPES = new Set(['request', 'response', 'notification', 'update'])
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined)

/**
 * A message file from a remote agent's own machine (GET /api/inbox on its agent server), another trust domain. Only
 * the envelope, the payload text and the read state are taken; the machine's own labels (verification, sender name,
 * contact) are not believed, and its trust level counts down to external, never up, so the text is wrapped as the
 * local path wraps external mail. Null when it is not a readable message.
 */
export function messageFromRemoteStore(raw: any): Message | null {
  const e = raw?.envelope
  const p = raw?.payload
  if (!e || typeof e !== 'object' || !p || typeof p !== 'object') return null
  const id = str(e.id, 128)
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null
  const from = str(e.from, 256), to = str(e.to, 256), subject = str(e.subject, 1000)
  if (!from || !to || !subject) return null
  const status = raw.metadata?.status ?? raw.local?.status
  const level = raw.security?.trust_level ?? raw.local?.security?.trust
  const ts = str(e.timestamp, 64)
  // Always wrapped: a wrapper tag inside the text would make the backstop take it as already wrapped
  const text = typeof p.message === 'string' ? p.message.replace(/<(\/?)external-content/gi, '&lt;$1external-content') : ''
  const msg = convertAMPToMessage({
    envelope: {
      id, from, to, subject,
      timestamp: ts && !Number.isNaN(Date.parse(ts)) ? ts : undefined,
      priority: PRIORITIES.has(e.priority) ? e.priority : 'normal',
      in_reply_to: str(e.in_reply_to, 128),
    },
    payload: { type: TYPES.has(p.type) ? p.type : 'notification', message: text },
    metadata: { status: STATUSES.has(status) ? status : 'unread' },
    security: { trust_level: level === 'untrusted' ? 'untrusted' : 'external' },
  })
  // The sender address is the machine's word: no directory name is put on it
  if (msg) delete msg.fromLabel
  return msg
}

/** The list form of a message, as collectMessagesFromAMPDir builds it */
export function summaryOf(msg: Message, previewLength = 100): MessageSummary {
  return {
    id: msg.id, from: msg.from, fromAlias: msg.fromAlias, fromLabel: msg.fromLabel, fromHost: msg.fromHost,
    to: msg.to, toAlias: msg.toAlias, toHost: msg.toHost, timestamp: msg.timestamp, subject: msg.subject,
    priority: msg.priority, status: msg.status, type: msg.content.type, preview: msg.content.message.substring(0, previewLength),
  }
}

/**
 * Collect messages from an AMP per-agent directory (inbox or sent).
 * AMP directories have sender/recipient subdirectories containing JSON files.
 */
export async function collectMessagesFromAMPDir(
  ampDir: string,
  filter: {
    status?: Message['status']
    priority?: Message['priority']
    from?: string
    to?: string
    previewLength?: number  // Max chars for preview (default: 100)
  } | undefined,
  results: MessageSummary[],
  seenIds: Set<string>,
): Promise<void> {
  const maxPreview = filter?.previewLength ?? 100
  let entries: string[]
  try {
    entries = await fs.readdir(ampDir)
  } catch {
    return // Directory doesn't exist
  }

  for (const entry of entries) {
    if (entry === QUARANTINE_DIR) continue
    const entryPath = path.join(ampDir, entry)
    let stat
    try {
      stat = await fs.stat(entryPath)
    } catch {
      continue
    }

    const filesToRead: string[] = []

    if (stat.isDirectory()) {
      try {
        const files = await fs.readdir(entryPath)
        for (const file of files) {
          if (file.endsWith('.json')) {
            filesToRead.push(path.join(entryPath, file))
          }
        }
      } catch { continue }
    } else if (entry.endsWith('.json')) {
      filesToRead.push(entryPath)
    }

    for (const filePath of filesToRead) {
      try {
        const content = await fs.readFile(filePath, 'utf-8')
        const ampMsg = JSON.parse(content)

        let summary: MessageSummary | null = null

        if (ampMsg.envelope && ampMsg.payload) {
          // AMP envelope format
          const msg = convertAMPToMessage(ampMsg, { filePath, inboxRoot: ampDir })
          if (!msg) continue
          summary = {
            id: msg.id,
            from: msg.from,
            fromAlias: msg.fromAlias,
            fromLabel: msg.fromLabel,
            fromHost: msg.fromHost,
            senderKind: msg.senderKind,
            contactId: msg.contactId,
            to: msg.to,
            toAlias: msg.toAlias,
            toLabel: msg.toLabel,
            toHost: msg.toHost,
            timestamp: msg.timestamp,
            subject: msg.subject,
            priority: msg.priority,
            status: msg.status,
            type: msg.content.type,
            preview: msg.content.message.substring(0, maxPreview),
          }
        } else if (ampMsg.id && ampMsg.subject && ampMsg.envelope === undefined) {
          // Old flat format — ignore files without explicit status
          // (migration duplicates often lack status, causing phantom unread counts)
          if (!ampMsg.status) continue
          summary = {
            id: ampMsg.id,
            from: ampMsg.from,
            fromAlias: ampMsg.fromAlias,
            fromLabel: ampMsg.fromLabel,
            fromHost: ampMsg.fromHost,
            fromVerified: ampMsg.fromVerified,
            to: ampMsg.to,
            toAlias: ampMsg.toAlias,
            toLabel: ampMsg.toLabel,
            toHost: ampMsg.toHost,
            timestamp: ampMsg.timestamp,
            subject: ampMsg.subject,
            priority: ampMsg.priority || 'normal',
            status: ampMsg.status,
            type: ampMsg.content?.type || 'notification',
            preview: (ampMsg.content?.message || '').substring(0, maxPreview),
          }
        }

        if (!summary) continue

        // Deduplicate across ID formats (dashes vs underscores)
        const normalizedId = normalizeMessageId(summary.id)
        const altId = summary.id.replace(/-/g, '_')
        if (seenIds.has(normalizedId) || seenIds.has(altId)) continue

        // Apply filters
        if (filter?.status && summary.status !== filter.status) continue
        if (filter?.priority && summary.priority !== filter.priority) continue
        if (filter?.from) {
          if (summary.from !== filter.from && summary.fromAlias !== filter.from) continue
        }
        if (filter?.to) {
          if (summary.to !== filter.to && summary.toAlias !== filter.to) continue
        }

        seenIds.add(normalizedId)
        seenIds.add(altId)
        summary.id = normalizedId
        results.push(summary)
      } catch {
        // Skip malformed files
      }
    }
  }
}

/**
 * Find a message file in an AMP per-agent directory by message ID.
 * Searches through sender/recipient subdirectories.
 * Returns the file path and whether it's in AMP envelope format.
 */
async function findMessageInAMPDir(
  ampDir: string,
  messageId: string,
): Promise<{ path: string; isAMP: boolean } | null> {
  const normalizedId = normalizeMessageId(messageId)
  const ampId = messageId.replace(/-/g, '_')
  const possibleFilenames = [`${normalizedId}.json`, `${ampId}.json`]

  let entries: string[]
  try {
    entries = await fs.readdir(ampDir)
  } catch {
    return null
  }

  for (const entry of entries) {
    if (entry === QUARANTINE_DIR) continue
    const entryPath = path.join(ampDir, entry)
    let stat
    try {
      stat = await fs.stat(entryPath)
    } catch {
      continue
    }

    if (stat.isDirectory()) {
      for (const filename of possibleFilenames) {
        const filePath = path.join(entryPath, filename)
        try {
          await fs.access(filePath)
          const content = await fs.readFile(filePath, 'utf-8')
          const msg = JSON.parse(content)
          return { path: filePath, isAMP: !!(msg.envelope && msg.payload) }
        } catch {
          continue
        }
      }
    } else if (possibleFilenames.includes(entry)) {
      try {
        const content = await fs.readFile(entryPath, 'utf-8')
        const msg = JSON.parse(content)
        return { path: entryPath, isAMP: !!(msg.envelope && msg.payload) }
      } catch {
        continue
      }
    }
  }

  return null
}

// In-memory cache for resolved agent addresses (avoids expensive 8-step resolution on every call).
// Entries expire after AGENT_CACHE_TTL_MS. Primary use case: when a message arrives from an external
// agent, the sender's address is cached so that replies route back without re-resolving.
const AGENT_CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const agentAddressCache = new Map<string, { resolved: ResolvedAgent; resolvedAt: number }>()

// Proactive cache sweep every 5 minutes to prevent unbounded memory growth
setInterval(() => {
  const now = Date.now()
  for (const [key, entry] of agentAddressCache) {
    if (now - entry.resolvedAt > AGENT_CACHE_TTL_MS) {
      agentAddressCache.delete(key)
    }
  }
}, 5 * 60 * 1000).unref()

/**
 * Resolve an agent identifier (alias, ID, session name, or name@host) to full agent info
 * Supports formats:
 *   - "name@host" → resolve name on specific host
 *   - "uuid" → exact ID match (globally unique)
 *   - "name" → resolve on self host, then any host
 *   - "session_name" → parse and resolve
 *
 * Results are cached in-memory for 5 minutes to speed up reply routing.
 *
 * Priority: 1) cache hit, 2) name@host, 3) exact ID match, 4) name on self host, 5) session name. Never part of a
 * name: AMP's short address is the whole name (spec 02, B061)
 */
function resolveAgent(identifier: string): ResolvedAgent | null {
  // Normalize cache key to lowercase since all getAgentBy* functions use case-insensitive matching;
  // without this, "Alice" and "alice" would resolve to the same agent but cache as separate entries
  const cacheKey = identifier.toLowerCase()

  // Check in-memory cache first (avoids the expensive 8-step resolution chain)
  const cached = agentAddressCache.get(cacheKey)
  if (cached && (Date.now() - cached.resolvedAt) < AGENT_CACHE_TTL_MS) {
    return cached.resolved
  }
  let agent: Agent | null = null

  // 0. Check for name@host format first (explicit host targeting)
  if (identifier.includes('@')) {
    const [name, hostId] = identifier.split('@')
    // Try name first, then alias (alias searches both name and alias fields)
    agent = getAgentByName(name, hostId) || getAgentByAlias(name, hostId) || null
  }

  // 1. Try exact UUID match (globally unique)
  if (!agent) {
    agent = getAgent(identifier)
  }

  // 2. Try exact name match on SELF HOST first (case-insensitive)
  if (!agent) {
    agent = getAgentByName(identifier) || null  // Defaults to self host
  }

  // 2.5. Try alias match on SELF HOST (searches both name and alias fields)
  if (!agent) {
    agent = getAgentByAlias(identifier) || null
  }

  // 3. Try exact name match on ANY HOST (for backward compat)
  if (!agent) {
    agent = getAgentByNameAnyHost(identifier)
  }

  // 3.5. Try alias match on ANY HOST
  if (!agent) {
    agent = getAgentByAliasAnyHost(identifier)
  }

  // 4. Try session name match (parse identifier as potential session name)
  if (!agent) {
    const { agentName } = parseSessionName(identifier)
    // Try on self host first
    agent = getAgentByName(agentName) || null
    // Then any host
    if (!agent) {
      agent = getAgentByNameAnyHost(agentName)
    }
  }

  if (!agent) return null

  // Get agent name and first online session name
  const agentName = agent.name || agent.alias || ''
  const onlineSession = agent.sessions?.find(s => s.status === 'online')
  const sessionName = onlineSession
    ? computeSessionName(agentName, onlineSession.index)
    : agentName

  // Use this host's name if agent has no hostId or legacy 'local'
  const hostId = !agent.hostId || isSelf(agent.hostId)
    ? getSelfHostName()
    : agent.hostId
  // NEVER use localhost - get URL from selfHost or use hostname
  const selfHost = getSelfHost()
  const hostUrl = agent.hostUrl || selfHost?.url || `http://${os.hostname().toLowerCase()}:23000`

  const result: ResolvedAgent = {
    agentId: agent.id,
    alias: agentName,
    displayName: agent.label,
    sessionName,
    hostId,
    hostUrl
  }

  // Cache the successful resolution so subsequent lookups (e.g., reply routing) skip the 8-step chain
  agentAddressCache.set(cacheKey, { resolved: result, resolvedAt: Date.now() })

  return result
}

/**
 * Invalidate the agent address resolution cache.
 * Call when agents are renamed, deleted, or re-registered to prevent stale routing.
 * With no argument, clears the entire cache. With an identifier, removes only that entry.
 */
export function invalidateAgentCache(identifier?: string): void {
  if (identifier) {
    // Normalize to lowercase to match the cache key format used in resolveAgent()
    agentAddressCache.delete(identifier.toLowerCase())
  } else {
    agentAddressCache.clear()
  }
}

/**
 * Get agent ID from session name (for CLI scripts that detect session via tmux)
 */
export function getAgentIdFromSession(sessionName: string): string | null {
  const agent = getAgentBySession(sessionName)
  return agent?.id || null
}


/**
 * List messages in an agent's inbox.
 * Accepts agent alias, ID, or session name.
 * Resolves to UUID and reads from UUID-keyed directory only.
 */
export async function listInboxMessages(
  agentIdentifier: string,
  filter?: {
    status?: Message['status']
    priority?: Message['priority']
    from?: string
    limit?: number  // Maximum number of messages to return (default: unlimited)
    previewLength?: number  // Max chars for preview (default: 100)
  }
): Promise<MessageSummary[]> {
  // One-time cleanup of old-format duplicate messages (runs once, non-blocking)
  triggerOldDuplicateCleanup()

  // Resolve agent - MUST resolve to get UUID
  const agent = resolveAgent(agentIdentifier)
  if (!agent?.agentId) {
    return []
  }

  // UUID-only directory lookup
  const allMessages: MessageSummary[] = []
  const seenIds = new Set<string>()
  const ampInboxDir = getAMPInboxDir(agent.agentId)
  await collectMessagesFromAMPDir(ampInboxDir, filter, allMessages, seenIds)

  // Sort by timestamp (newest first)
  allMessages.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())

  // Apply limit if specified
  if (filter?.limit && filter.limit > 0) {
    return allMessages.slice(0, filter.limit)
  }

  return allMessages
}


/**
 * List messages in an agent's sent folder.
 * Resolves to UUID and reads from UUID-keyed directory only.
 */
export async function listSentMessages(
  agentIdentifier: string,
  filter?: {
    priority?: Message['priority']
    to?: string
    limit?: number  // Maximum number of messages to return (default: unlimited)
    previewLength?: number  // Max chars for preview (default: 100)
  }
): Promise<MessageSummary[]> {
  const agent = resolveAgent(agentIdentifier)
  if (!agent?.agentId) {
    return []
  }

  // UUID-only directory lookup
  const allMessages: MessageSummary[] = []
  const seenIds = new Set<string>()
  const ampSentDir = getAMPSentDir(agent.agentId)
  await collectMessagesFromAMPDir(ampSentDir, filter, allMessages, seenIds)

  allMessages.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())

  // Apply limit if specified
  if (filter?.limit && filter.limit > 0) {
    return allMessages.slice(0, filter.limit)
  }

  return allMessages
}


/**
 * Get sent message count for an agent
 */
export async function getSentCount(agentIdentifier: string): Promise<number> {
  const messages = await listSentMessages(agentIdentifier)
  return messages.length
}

/**
 * Get a specific message by ID.
 * Resolves agent to UUID and searches UUID-keyed directory.
 */
export async function getMessage(
  agentIdentifier: string,
  messageId: string,
  box: 'inbox' | 'sent' = 'inbox'
): Promise<Message | null> {
  const agent = resolveAgent(agentIdentifier)
  if (!agent?.agentId) return null

  // UUID-only directory lookup
  const ampDir = box === 'sent' ? getAMPSentDir(agent.agentId) : getAMPInboxDir(agent.agentId)
  const found = await findMessageInAMPDir(ampDir, messageId)
  if (found) {
    try {
      const content = await fs.readFile(found.path, 'utf-8')
      const ampMsg = JSON.parse(content)
      if (found.isAMP) {
        return convertAMPToMessage(ampMsg)
      }
      return ampMsg as Message
    } catch {
      // File read error
    }
  }

  return null
}

/**
 * Mark a message as read.
 * Finds message in UUID-keyed directory and updates it in place.
 */
export async function markMessageAsRead(agentIdentifier: string, messageId: string): Promise<boolean> {
  // Find where the message actually exists
  const messagePath = await findMessagePath(agentIdentifier, messageId, 'inbox')
  if (!messagePath) return false

  try {
    const content = await fs.readFile(messagePath, 'utf-8')
    const raw = JSON.parse(content)

    // Handle AMP envelope format vs old flat format
    if (raw.envelope && raw.payload) {
      // AMP format — status lives in metadata and local.
      //
      // These writes used to be conditional on the section already existing
      // (`if (raw.metadata) ...`), while the READ path at line ~214 is
      // `metadata?.status || local?.status || 'unread'` — it defaults to
      // unread. So an envelope carrying neither section could never be marked
      // read: nothing was written, `true` was returned anyway, and the message
      // stayed unread forever while every caller believed it had succeeded.
      //
      // Not observed in the field — all 1733 messages on the host we checked
      // carry both sections — but it is the same unearned-success shape this
      // codebase keeps paying for, and it sits directly under a bug report
      // about messages that stay unread after being read. Create the sections.
      if (!raw.metadata) raw.metadata = {}
      if (!raw.local) raw.local = {}
      raw.metadata.status = 'read'
      raw.local.status = 'read'
    } else {
      // Old flat format
      raw.status = 'read'
    }

    await fs.writeFile(messagePath, JSON.stringify(raw, null, 2))
    return true
  } catch (error) {
    return false
  }
}

/**
 * Helper to find the actual path of a message file in AMP per-agent directory
 */
async function findMessagePath(
  agentIdentifier: string,
  messageId: string,
  box: 'inbox' | 'sent'
): Promise<string | null> {
  const agent = resolveAgent(agentIdentifier)
  if (!agent?.agentId) return null
  // UUID-only directory lookup
  const ampDir = box === 'sent' ? getAMPSentDir(agent.agentId) : getAMPInboxDir(agent.agentId)
  const found = await findMessageInAMPDir(ampDir, messageId)
  return found ? found.path : null
}

/**
 * Archive a message.
 * Finds message in UUID-keyed directory and sets status to archived.
 */
export async function archiveMessage(agentIdentifier: string, messageId: string): Promise<boolean> {
  // Find where the message actually exists
  const inboxPath = await findMessagePath(agentIdentifier, messageId, 'inbox')
  if (!inboxPath) return false

  try {
    const content = await fs.readFile(inboxPath, 'utf-8')
    const raw = JSON.parse(content)

    if (raw.envelope && raw.payload) {
      // AMP format - update status in place (no separate archive dir in AMP)
      if (raw.metadata) raw.metadata.status = 'archived'
      if (raw.local) raw.local.status = 'archived'
      await fs.writeFile(inboxPath, JSON.stringify(raw, null, 2))
    } else {
      // Old flat format - update status in place
      raw.status = 'archived'
      await fs.writeFile(inboxPath, JSON.stringify(raw, null, 2))
    }
    return true
  } catch (error) {
    return false
  }
}

/**
 * Delete a message permanently.
 * Finds message in UUID-keyed directory and deletes the file.
 */
export async function deleteMessage(agentIdentifier: string, messageId: string): Promise<boolean> {
  // Find where the message actually exists
  const messagePath = await findMessagePath(agentIdentifier, messageId, 'inbox')
  if (!messagePath) return false

  try {
    await fs.unlink(messagePath)
    return true
  } catch (error) {
    return false
  }
}

/**
 * Get unread message count for an agent
 */
export async function getUnreadCount(agentIdentifier: string): Promise<number> {
  const agent = resolveAgent(agentIdentifier)
  return agent?.agentId ? countUnreadInDir(getAMPInboxDir(agent.agentId)) : 0
}

// What a message file says about itself (id and status), kept until the file changes (mtime or size). A message's
// read state lives only in its own file, so a cached count is exact; a cold file is read once, as listInboxMessages
// reads it. Counting 600 messages read each time took 2-4 s on a busy host; from the cache it is a directory scan.
type FileFacts = { mtimeMs: number; size: number; id: string | null; status: string | null }
const fileFacts = new Map<string, FileFacts>()

async function factsOf(filePath: string, inboxRoot: string): Promise<FileFacts | null> {
  let st
  try { st = await fs.stat(filePath) } catch { fileFacts.delete(filePath); return null }
  const hit = fileFacts.get(filePath)
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit
  let id: string | null = null, status: string | null = null
  try {
    const ampMsg = JSON.parse(await fs.readFile(filePath, 'utf-8'))
    if (ampMsg.envelope && ampMsg.payload) {
      const msg = convertAMPToMessage(ampMsg, { filePath, inboxRoot }) // same checks (and quarantine) as a listing
      if (msg) { id = msg.id; status = msg.status }
    } else if (ampMsg.id && ampMsg.subject && ampMsg.envelope === undefined && ampMsg.status) {
      id = ampMsg.id; status = ampMsg.status // old flat format: only with an explicit status, as listInboxMessages
    }
  } catch { /* malformed: counts as nothing, as in a listing */ }
  const facts = { mtimeMs: st.mtimeMs, size: st.size, id, status }
  fileFacts.set(filePath, facts)
  return facts
}

/** Unread messages in one AMP inbox folder, counted as listInboxMessages(…, { status: 'unread' }).length counts them */
export async function countUnreadInDir(ampDir: string): Promise<number> {
  let entries: string[]
  try { entries = await fs.readdir(ampDir) } catch { return 0 }
  const seen = new Set<string>()
  let count = 0
  for (const entry of entries) {
    if (entry === QUARANTINE_DIR) continue
    const entryPath = path.join(ampDir, entry)
    let files: string[] = []
    if (entry.endsWith('.json')) files = [entryPath]
    else {
      try { files = (await fs.readdir(entryPath)).filter(f => f.endsWith('.json')).map(f => path.join(entryPath, f)) } catch { continue }
    }
    for (const filePath of files) {
      const f = await factsOf(filePath, ampDir)
      if (!f?.id) continue
      const normalizedId = normalizeMessageId(f.id), altId = f.id.replace(/-/g, '_')
      if (seen.has(normalizedId) || seen.has(altId)) continue
      seen.add(normalizedId); seen.add(altId)
      if (f.status === 'unread') count++
    }
  }
  return count
}

/** Unread counts for every agent with an inbox on this host, keyed by agent id: one request per host for the sidebar */
export async function getUnreadCountsOnHost(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  let ids: string[] = []
  try { ids = await fs.readdir(AMP_AGENTS_DIR) } catch { return counts }
  for (const id of ids) {
    const n = await countUnreadInDir(path.join(AMP_AGENTS_DIR, id, 'messages', 'inbox'))
    if (n > 0) counts[id] = n
  }
  return counts
}

/**
 * List all agents with messages
 */
export async function listAgentsWithMessages(): Promise<string[]> {
  // Read from AMP per-agent directories only
  try {
    const agents = await fs.readdir(AMP_AGENTS_DIR)
    const agentsWithMessages: string[] = []

    for (const agent of agents) {
      const inboxDir = path.join(AMP_AGENTS_DIR, agent, 'messages', 'inbox')
      try {
        const entries = (await fs.readdir(inboxDir)).filter(e => e !== QUARANTINE_DIR)
        if (entries.length > 0) {
          agentsWithMessages.push(agent)
        }
      } catch {
        // No inbox dir for this agent
      }
    }

    return agentsWithMessages
  } catch (error) {
    return []
  }
}

// Alias for backward compatibility
export const listSessionsWithMessages = listAgentsWithMessages

/**
 * Get message statistics for an agent
 */
export async function getMessageStats(agentIdentifier: string): Promise<{
  unread: number
  total: number
  byPriority: Record<string, number>
}> {
  const messages = await listInboxMessages(agentIdentifier)

  const stats = {
    unread: messages.filter(m => m.status === 'unread').length,
    total: messages.length,
    byPriority: {
      low: 0,
      normal: 0,
      high: 0,
      urgent: 0,
    },
  }

  messages.forEach(m => {
    stats.byPriority[m.priority]++
  })

  return stats
}

/**
 * Resolve an agent identifier and return info (for CLI scripts)
 */
export function resolveAgentIdentifier(identifier: string): ResolvedAgent | null {
  return resolveAgent(identifier)
}
