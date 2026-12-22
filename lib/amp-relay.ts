/**
 * AMP Relay Queue
 *
 * Implements store-and-forward for agents not yet registered locally.
 * Messages are queued when the recipient cannot be found and can be
 * picked up later via the /v1/messages/pending endpoint.
 *
 * Storage: ~/.agent-messaging/relay/{agentId}/*.json
 * TTL: 7 days (configurable via AMP_RELAY_TTL_DAYS); an envelope's expires_at is capped at it
 * Caps per agent: AMP_RELAY_MAX_MESSAGES (1000) and AMP_RELAY_MAX_BYTES (50 MB); a full queue refuses
 *
 * Note: For locally registered agents, messages are written directly
 * to their per-agent AMP inbox (~/.agent-messaging/agents/<name>/messages/inbox/).
 * The relay queue is also where a remote agent (deployment cloud/remote, another machine) pulls its messages.
 */

import fs from 'fs'
import path from 'path'
import os from 'os'
import { AMP_RELAY_TTL_DAYS } from './types/amp'
import type { AMPEnvelope, AMPPayload, AMPPendingMessage, AMPPendingMessagesResponse } from './types/amp'
import type { VerificationRecord } from './amp-trust'

const AMP_BASE_DIR = path.join(os.homedir(), '.agent-messaging')
const RELAY_DIR = path.join(AMP_BASE_DIR, 'relay')

function envInt(name: string, fallback: number): number {
  const n = parseInt(process.env[name] || '', 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}
/** Per-agent caps: a full queue refuses new messages (RelayQueueFullError), it never drops old ones */
export const AMP_RELAY_MAX_MESSAGES = envInt('AMP_RELAY_MAX_MESSAGES', 1000)
export const AMP_RELAY_MAX_BYTES = envInt('AMP_RELAY_MAX_BYTES', 50 * 1024 * 1024)
/** Expiry cleanup runs on queue at most this often per agent, and always before a refusal */
const CLEANUP_INTERVAL_MS = 60_000
const lastCleanup = new Map<string, number>()

/** The agent's relay queue is at its cap: the sender is told, the message is not stored */
export class RelayQueueFullError extends Error {
  constructor(public readonly agentId: string, public readonly limit: 'messages' | 'bytes', public readonly max: number) {
    super(`The recipient's relay queue is full (${limit === 'messages' ? `${max} messages` : `${max} bytes`}); try again after it pulls`)
    this.name = 'RelayQueueFullError'
  }
}

/** When a sender whose message hit a full queue should try again */
const QUEUE_FULL_RETRY_AFTER_SECONDS = 300

/**
 * The answer for a sender whose message hit a full relay queue (AMP 22.5.4), on every path that queues (the route,
 * federation, the dashboard): 503, so another provider keeps the message and tries again. Null for any other error.
 */
export function queueFullRefusal(error: unknown) {
  if (!(error instanceof RelayQueueFullError)) return null
  return {
    data: { error: 'recipient_queue_full' as const, message: error.message, retry_after: QUEUE_FULL_RETRY_AFTER_SECONDS, details: { limit: error.limit, max: error.max } },
    status: 503,
    headers: { 'Retry-After': String(QUEUE_FULL_RETRY_AFTER_SECONDS) },
  }
}

/** Optional stored-entry fields (see AMPPendingMessage): what deliver() would have given the inbox */
export interface QueueTrust {
  verification?: VerificationRecord
  operator?: boolean
}

/** envelope.expires_at, if it is a date, capped at now + AMP_RELAY_TTL_DAYS; otherwise now + the TTL */
export function relayExpiry(expiresAt: unknown, now = new Date()): Date {
  const max = new Date(now.getTime() + AMP_RELAY_TTL_DAYS * 24 * 60 * 60 * 1000)
  const asked = typeof expiresAt === 'string' ? new Date(expiresAt) : null
  if (!asked || Number.isNaN(asked.getTime())) return max
  return asked < max ? asked : max
}

function queueUsage(dir: string): { count: number; bytes: number } {
  let count = 0, bytes = 0
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    try { bytes += fs.statSync(path.join(dir, f)).size; count++ } catch { /* removed meanwhile */ }
  }
  return { count, bytes }
}

// ============================================================================
// Directory Helpers
// ============================================================================

/**
 * Get the relay directory for an agent
 */
function getAgentRelayDir(agentId: string): string {
  return path.join(RELAY_DIR, agentId)
}

/**
 * The file of one queued message, or null when the id is not a plain file name. The id comes from the
 * caller (ack, envelope): without this check '../<other agent>/<id>' reaches another agent's queue.
 */
function messageFile(agentId: string, messageId: string): string | null {
  if (typeof messageId !== 'string' || !messageId || messageId.startsWith('.') || path.basename(messageId) !== messageId || messageId.includes('\\')) return null
  return path.join(getAgentRelayDir(agentId), `${messageId}.json`)
}

/**
 * Ensure relay directories exist
 */
function ensureRelayDir(agentId: string): void {
  const dir = getAgentRelayDir(agentId)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
}

// ============================================================================
// Relay Queue Operations
// ============================================================================

/**
 * Queue a message for later delivery
 * Called when the recipient agent is offline or unreachable
 */
export function queueMessage(
  agentId: string,
  envelope: AMPEnvelope,
  payload: AMPPayload,
  senderPublicKey: string,
  trust: QueueTrust = {}
): AMPPendingMessage {
  ensureRelayDir(agentId)
  const dir = getAgentRelayDir(agentId)

  const now = new Date()
  const pendingMessage: AMPPendingMessage = {
    id: envelope.id,
    envelope,
    payload,
    sender_public_key: senderPublicKey,
    queued_at: now.toISOString(),
    expires_at: relayExpiry(envelope.expires_at, now).toISOString(),
    delivery_attempts: 0,
    ...(trust.verification ? { verification: trust.verification } : {}),
    ...(trust.operator !== undefined ? { operator: trust.operator } : {}),
  }
  const text = JSON.stringify(pendingMessage, null, 2)
  const filePath = path.join(dir, `${envelope.id}.json`)
  const replacing = fs.existsSync(filePath) ? fs.statSync(filePath).size : -1

  // Expiry runs on queue too, not only when the agent pulls
  if (now.getTime() - (lastCleanup.get(agentId) || 0) >= CLEANUP_INTERVAL_MS) {
    lastCleanup.set(agentId, now.getTime())
    cleanupExpiredMessages(agentId)
  }
  const fits = () => {
    const u = queueUsage(dir)
    const count = u.count + (replacing >= 0 ? 0 : 1)
    const bytes = u.bytes - Math.max(replacing, 0) + Buffer.byteLength(text)
    if (count > AMP_RELAY_MAX_MESSAGES) return 'messages' as const
    if (bytes > AMP_RELAY_MAX_BYTES) return 'bytes' as const
    return null
  }
  let over = fits()
  if (over) { cleanupExpiredMessages(agentId); over = fits() }
  if (over) throw new RelayQueueFullError(agentId, over, over === 'messages' ? AMP_RELAY_MAX_MESSAGES : AMP_RELAY_MAX_BYTES)

  fs.writeFileSync(filePath, text, { mode: 0o600 })

  console.log(`[AMP Relay] Queued message ${envelope.id} for agent ${agentId.substring(0, 8)}...`)

  return pendingMessage
}

/**
 * Get pending messages for an agent
 * Optionally limited by count
 */
export function getPendingMessages(
  agentId: string,
  limit: number = 100
): AMPPendingMessagesResponse {
  const dir = getAgentRelayDir(agentId)

  if (!fs.existsSync(dir)) {
    return { messages: [], count: 0, remaining: 0 }
  }

  const files = fs.readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .sort() // Sort by filename (which includes timestamp)

  const now = new Date()
  const messages: AMPPendingMessage[] = []
  let totalValid = 0

  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(dir, file), 'utf-8')
      const msg = JSON.parse(content) as AMPPendingMessage

      // Skip expired messages (will be cleaned up later)
      if (new Date(msg.expires_at) < now) continue

      totalValid++
      if (messages.length < limit) {
        messages.push(msg)
      }
    } catch (error) {
      console.error(`[AMP Relay] Failed to read message file ${file}:`, error)
    }
  }

  return {
    messages,
    count: messages.length,
    remaining: Math.max(0, totalValid - messages.length)
  }
}

/**
 * Acknowledge receipt of a message (delete from relay queue)
 */
export function acknowledgeMessage(agentId: string, messageId: string): boolean {
  const filePath = messageFile(agentId, messageId)

  if (!filePath || !fs.existsSync(filePath)) {
    return false
  }

  try {
    fs.unlinkSync(filePath)
    console.log(`[AMP Relay] Acknowledged message ${messageId} for agent ${agentId.substring(0, 8)}...`)
    return true
  } catch (error) {
    console.error(`[AMP Relay] Failed to acknowledge message ${messageId}:`, error)
    return false
  }
}

/**
 * Acknowledge multiple messages at once
 */
export function acknowledgeMessages(agentId: string, messageIds: string[]): number {
  let acknowledged = 0

  for (const messageId of messageIds) {
    if (acknowledgeMessage(agentId, messageId)) {
      acknowledged++
    }
  }

  return acknowledged
}

/**
 * Get a specific pending message
 */
export function getPendingMessage(agentId: string, messageId: string): AMPPendingMessage | null {
  const filePath = messageFile(agentId, messageId)

  if (!filePath || !fs.existsSync(filePath)) {
    return null
  }

  try {
    const content = fs.readFileSync(filePath, 'utf-8')
    const msg = JSON.parse(content) as AMPPendingMessage

    // Check if expired
    if (new Date(msg.expires_at) < new Date()) {
      // Delete expired message
      fs.unlinkSync(filePath)
      return null
    }

    return msg
  } catch (error) {
    console.error(`[AMP Relay] Failed to read message ${messageId}:`, error)
    return null
  }
}

/**
 * Update delivery attempt count for a message
 */
export function recordDeliveryAttempt(agentId: string, messageId: string): boolean {
  const filePath = messageFile(agentId, messageId)

  if (!filePath || !fs.existsSync(filePath)) {
    return false
  }

  try {
    const content = fs.readFileSync(filePath, 'utf-8')
    const msg = JSON.parse(content) as AMPPendingMessage

    msg.delivery_attempts = (msg.delivery_attempts || 0) + 1
    msg.last_attempt_at = new Date().toISOString()

    fs.writeFileSync(filePath, JSON.stringify(msg, null, 2))
    return true
  } catch (error) {
    console.error(`[AMP Relay] Failed to update delivery attempt for ${messageId}:`, error)
    return false
  }
}

/**
 * Check if an agent has any non-expired pending messages
 */
export function hasPendingMessages(agentId: string): boolean {
  const dir = getAgentRelayDir(agentId)

  if (!fs.existsSync(dir)) {
    return false
  }

  const now = new Date()
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))

  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(dir, file), 'utf-8')
      const msg = JSON.parse(content) as AMPPendingMessage
      if (new Date(msg.expires_at) >= now) {
        return true
      }
    } catch {
      // Skip invalid files
    }
  }

  return false
}

/**
 * Get count of pending messages for an agent
 */
export function getPendingCount(agentId: string): number {
  const dir = getAgentRelayDir(agentId)

  if (!fs.existsSync(dir)) {
    return 0
  }

  const now = new Date()
  let count = 0

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))

  for (const file of files) {
    try {
      const content = fs.readFileSync(path.join(dir, file), 'utf-8')
      const msg = JSON.parse(content) as AMPPendingMessage

      if (new Date(msg.expires_at) >= now) {
        count++
      }
    } catch {
      // Skip invalid files
    }
  }

  return count
}

// ============================================================================
// Cleanup Operations
// ============================================================================

/**
 * Clean up expired messages from an agent's relay queue
 */
export function cleanupExpiredMessages(agentId: string): number {
  const dir = getAgentRelayDir(agentId)

  if (!fs.existsSync(dir)) {
    return 0
  }

  const now = new Date()
  let cleaned = 0

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))

  for (const file of files) {
    const filePath = path.join(dir, file)
    try {
      const content = fs.readFileSync(filePath, 'utf-8')
      const msg = JSON.parse(content) as AMPPendingMessage

      if (new Date(msg.expires_at) < now) {
        fs.unlinkSync(filePath)
        cleaned++
      }
    } catch (error) {
      // Try to delete invalid files
      try {
        fs.unlinkSync(filePath)
        cleaned++
      } catch {
        // Ignore
      }
    }
  }

  if (cleaned > 0) {
    console.log(`[AMP Relay] Cleaned up ${cleaned} expired messages for agent ${agentId.substring(0, 8)}...`)
  }

  return cleaned
}

/**
 * Clean up all expired messages across all agents
 * Should be run periodically (e.g., hourly)
 */
export function cleanupAllExpiredMessages(): { agents: number; messages: number } {
  if (!fs.existsSync(RELAY_DIR)) {
    return { agents: 0, messages: 0 }
  }

  let totalAgents = 0
  let totalMessages = 0

  const agentDirs = fs.readdirSync(RELAY_DIR)

  for (const agentId of agentDirs) {
    const agentDir = path.join(RELAY_DIR, agentId)
    if (fs.statSync(agentDir).isDirectory()) {
      const cleaned = cleanupExpiredMessages(agentId)
      if (cleaned > 0) {
        totalAgents++
        totalMessages += cleaned
      }

      // Remove empty directories
      const remaining = fs.readdirSync(agentDir)
      if (remaining.length === 0) {
        fs.rmdirSync(agentDir)
      }
    }
  }

  if (totalMessages > 0) {
    console.log(`[AMP Relay] Total cleanup: ${totalMessages} messages from ${totalAgents} agents`)
  }

  return { agents: totalAgents, messages: totalMessages }
}

/**
 * Delete all messages for an agent (used when agent is deregistered)
 */
export function deleteAgentRelayQueue(agentId: string): boolean {
  const dir = getAgentRelayDir(agentId)

  if (!fs.existsSync(dir)) {
    return true
  }

  try {
    fs.rmSync(dir, { recursive: true })
    console.log(`[AMP Relay] Deleted relay queue for agent ${agentId.substring(0, 8)}...`)
    return true
  } catch (error) {
    console.error(`[AMP Relay] Failed to delete relay queue for ${agentId}:`, error)
    return false
  }
}
