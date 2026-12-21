/**
 * AMP Inbox Writer - Per-Agent Message Storage
 *
 * Writes messages in AMP envelope format to per-agent directories:
 *   ~/.agent-messaging/agents/<uuid>/messages/inbox/
 *   ~/.agent-messaging/agents/<uuid>/messages/sent/
 *
 * Agent directories are keyed by UUID for stability across renames.
 * A name→UUID index file provides lookup without symlinks:
 *   ~/.agent-messaging/agents/.index.json
 *
 * Each agent has its own AMP directory, which matches the AMP_DIR
 * environment variable set in their tmux session. This allows
 * amp-inbox.sh and other AMP scripts to work correctly per-agent.
 */

import { displayNameFor } from '@/lib/mesh-directory'
import type { VerificationRecord } from '@/lib/amp-trust'
import { promises as fs } from 'fs'
import * as fsSync from 'fs'
import path from 'path'
import os from 'os'
import type { AMPEnvelope, AMPPayload } from '@/lib/types/amp'
import { writeNewFile } from '@/lib/amp-pending-pull.mjs'

const AMP_DIR = path.join(os.homedir(), '.agent-messaging')
const AMP_AGENTS_DIR = path.join(AMP_DIR, 'agents')
const AMP_INDEX_FILE = path.join(AMP_AGENTS_DIR, '.index.json')

// ============================================================================
// Name → UUID Index
// ============================================================================

/**
 * Read the name→UUID index from disk.
 */
function readIndex(): Record<string, string> {
  try {
    return JSON.parse(fsSync.readFileSync(AMP_INDEX_FILE, 'utf-8'))
  } catch {
    return {}
  }
}

/**
 * Write the name→UUID index to disk atomically (write tmp + rename).
 */
function writeIndex(index: Record<string, string>): void {
  try {
    fsSync.mkdirSync(AMP_AGENTS_DIR, { recursive: true })
    const tmpFile = AMP_INDEX_FILE + '.tmp'
    fsSync.writeFileSync(tmpFile, JSON.stringify(index, null, 2))
    fsSync.renameSync(tmpFile, AMP_INDEX_FILE)
  } catch (error) {
    console.error('[AMP Index] Failed to write index:', error)
  }
}

/**
 * Update a single entry in the name→UUID index.
 */
export function updateIndex(agentName: string, agentId: string): void {
  const index = readIndex()
  index[agentName.toLowerCase()] = agentId
  writeIndex(index)
}

/**
 * Remove an entry from the name→UUID index.
 */
export function removeFromIndex(agentName: string): void {
  const index = readIndex()
  delete index[agentName.toLowerCase()]
  writeIndex(index)
}

/**
 * Rename an entry in the name→UUID index.
 */
export function renameInIndex(oldName: string, newName: string, agentId: string): void {
  const index = readIndex()
  delete index[oldName.toLowerCase()]
  index[newName.toLowerCase()] = agentId
  writeIndex(index)
}

/**
 * Look up a UUID from a name via the index.
 */
function lookupUUID(agentName: string): string | undefined {
  const index = readIndex()
  return index[agentName.toLowerCase()]
}

// ============================================================================
// Directory Resolution
// ============================================================================

/**
 * Get the AMP home directory for a specific agent by UUID.
 */
function getAgentAMPHomeById(agentId: string): string {
  return path.join(AMP_AGENTS_DIR, agentId)
}

/**
 * Resolve the canonical AMP home for an agent.
 * ALWAYS uses UUID. Never falls back to agent name.
 */
function resolveAgentAMPHome(agentName: string, agentId?: string): string {
  // 1. UUID provided directly
  if (agentId) {
    return getAgentAMPHomeById(agentId)
  }
  // 2. Look up UUID from index
  const indexedId = lookupUUID(agentName)
  if (indexedId) {
    return getAgentAMPHomeById(indexedId)
  }
  // 3. Last resort: look up UUID from agent registry
  const { getAgentByName, getAgentByAlias } = require('@/lib/agent-registry')
  const agent = getAgentByName(agentName) || getAgentByAlias(agentName)
  if (agent?.id) {
    return getAgentAMPHomeById(agent.id)
  }
  // No UUID found - try one more approach: look up by name on any host
  const { getAgentByNameAnyHost } = require('@/lib/agent-registry')
  const anyHostAgent = getAgentByNameAnyHost(agentName)
  if (anyHostAgent?.id) {
    return getAgentAMPHomeById(anyHostAgent.id)
  }
  // Absolutely no UUID found - reject instead of creating orphaned directories
  throw new Error(`[AMP Inbox Writer] No UUID found for agent "${agentName}" - cannot create directory without UUID`)
}

/**
 * Sanitize an address for use as a directory name.
 * Matches the logic in amp-helper.sh: sanitize_address_for_path()
 */
/**
 * A message id becomes a file name (`<id>.json`). Real ids look like
 * `msg_<digits>_<alnum>`; accept any plain token and nothing that can leave the
 * directory (B010).
 */
export function isSafeMessageId(id: unknown): id is string {
  // AMP 04 (protocol#61): 1-128 of ASCII letters, digits, _ - . : ; an all-dots id is refused (`..` is a directory)
  return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id) && !/^\.+$/.test(id)
}

function sanitizeAddressForPath(address: string): string {
  return address.replace(/[@.]/g, '_').replace(/[^a-zA-Z0-9_-]/g, '')
}

/**
 * Extract agent name from an AMP address.
 * e.g., "backend-architect@rnd23blocks.aimaestro.local" -> "backend-architect"
 */
function extractAgentName(address: string): string {
  const atIndex = address.indexOf('@')
  if (atIndex === -1) return address
  return address.substring(0, atIndex)
}

// ============================================================================
// Auto-Migration
// ============================================================================

/**
 * Auto-migrate a legacy name-keyed directory to UUID-keyed.
 * If a name dir exists and UUID dir doesn't, rename it.
 * No symlinks — just updates the index.
 */
async function autoMigrateToUUID(agentName: string, agentId: string): Promise<boolean> {
  const nameDir = path.join(AMP_AGENTS_DIR, agentName)
  const uuidDir = path.join(AMP_AGENTS_DIR, agentId)

  try {
    // Only migrate if: name dir exists as real dir, UUID dir doesn't exist
    if (!fsSync.existsSync(nameDir) || fsSync.existsSync(uuidDir)) {
      return false
    }
    // Don't migrate if nameDir is actually a UUID already
    if (nameDir === uuidDir) return false

    // Rename name dir → uuid dir
    await fs.rename(nameDir, uuidDir)

    // Update config.json with agent.id
    const configPath = path.join(uuidDir, 'config.json')
    try {
      const configData = JSON.parse(await fs.readFile(configPath, 'utf-8'))
      configData.agent = configData.agent || {}
      configData.agent.id = agentId
      await fs.writeFile(configPath, JSON.stringify(configData, null, 2))
    } catch {
      // Best-effort
    }

    // Update the index
    updateIndex(agentName, agentId)

    console.log(`[AMP Inbox Writer] Auto-migrated ${agentName} -> ${agentId}`)
    return true
  } catch (error) {
    console.error(`[AMP Inbox Writer] Auto-migration failed for ${agentName}:`, error)
    return false
  }
}

// ============================================================================
// Init
// ============================================================================

/**
 * Initialize the per-agent AMP directory structure.
 * Creates dirs and copies config/keys from the machine-level AMP dir if available.
 *
 * When agentId is provided, uses UUID-keyed directory.
 * Auto-migrates legacy name-keyed directories to UUID on first access.
 *
 * Directory structure:
 *   ~/.agent-messaging/agents/<uuid>/
 *     config.json      (includes agent.id field)
 *     keys/
 *     messages/inbox/
 *     messages/sent/
 *     registrations/
 *   ~/.agent-messaging/agents/.index.json   (name→UUID lookup)
 */
export async function initAgentAMPHome(agentName: string, agentId?: string): Promise<string> {
  // If agentId provided, try auto-migration first
  if (agentId) {
    await autoMigrateToUUID(agentName, agentId)
  }

  // Resolve the canonical home - ALWAYS use UUID, never name
  const agentHome = resolveAgentAMPHome(agentName, agentId)
  const agentInbox = path.join(agentHome, 'messages', 'inbox')
  const agentSent = path.join(agentHome, 'messages', 'sent')
  const agentKeys = path.join(agentHome, 'keys')
  const agentRegs = path.join(agentHome, 'registrations')

  // Create directory structure
  await fs.mkdir(agentInbox, { recursive: true })
  await fs.mkdir(agentSent, { recursive: true })
  await fs.mkdir(agentKeys, { recursive: true })
  await fs.mkdir(agentRegs, { recursive: true })

  // Copy machine-level config if agent doesn't have one yet
  const agentConfig = path.join(agentHome, 'config.json')
  try {
    await fs.access(agentConfig)
    // Config exists — ensure agent.id is set if we have it
    if (agentId) {
      try {
        const existingConfig = JSON.parse(await fs.readFile(agentConfig, 'utf-8'))
        if (!existingConfig.agent?.id) {
          existingConfig.agent = existingConfig.agent || {}
          existingConfig.agent.id = agentId
          await fs.writeFile(agentConfig, JSON.stringify(existingConfig, null, 2))
        }
      } catch {
        // Best-effort
      }
    }
  } catch {
    // Agent config doesn't exist — create a CLEAN one. CRITICAL: do NOT inherit
    // the machine's identity. Reuse only non-identity structure (version/tenant/
    // provider); the agent's address + keypair are its OWN, minted by amp-init.
    // Cloning the machine config's `address` is what stamped many agents with the
    // machine/agents-web address (see scripts/amp-identity-audit.mjs).
    let base: Record<string, unknown> = { version: 'amp/0.1' }
    try {
      const m = JSON.parse(await fs.readFile(path.join(AMP_DIR, 'config.json'), 'utf-8'))
      base = {
        version: m.version || 'amp/0.1',
        ...(m.tenant ? { tenant: m.tenant } : {}),
        ...(m.provider ? { provider: m.provider } : {}),
      }
    } catch {
      // No machine config — minimal is fine
    }
    await fs.writeFile(agentConfig, JSON.stringify({
      ...base,
      // NO `address` here — a shared/inherited address is identity contamination.
      // amp-init sets the agent's own address when it registers.
      agent: { name: agentName, ...(agentId ? { id: agentId } : {}) },
      created_at: new Date().toISOString(),
    }, null, 2))
  }

  // CRITICAL: every agent MUST have its OWN unique Ed25519 keypair. We deliberately
  // do NOT copy the machine keypair here. Copying it made N agents share ONE
  // cryptographic identity (all signing as the machine/agents-web) — the exact bug
  // scripts/amp-identity-audit.mjs detects. If the agent has no keys yet, that is
  // correct: amp-init.sh mints a unique keypair and registers it. Inbox delivery
  // only needs the directory, which exists by now — no keys required to receive.

  // Update the name→UUID index
  if (agentId) {
    updateIndex(agentName, agentId)
  }

  return agentHome
}

// ============================================================================
// Inbox / Sent Writers
// ============================================================================

/**
 * The attachments array travels inside the payload, so the sender's signature
 * covers it. A stored copy that leaves it out no longer matches what was signed,
 * and the recipient cannot see the attachments at all (AMP spec 04, both the
 * provider and the `storage: "afp"` kinds). Keep it as sent.
 */
/** A deep copy of the payload as the sender signed it (AMP 04 "Stored Message Format") */
function storedAsSigned(payload: AMPPayload): AMPPayload {
  return JSON.parse(JSON.stringify(payload))
}

/**
 * Write a message to a specific agent's AMP inbox in envelope format.
 * Prefers UUID-based directory when recipientAgentId is provided.
 * The path, or null when it could not be written. A message already there is never replaced (see writeInboxMessage)
 * and its path is returned.
 */
export async function writeToAMPInbox(...args: Parameters<typeof writeInboxMessage>): Promise<string | null> {
  return (await writeInboxMessage(...args)).path
}

/**
 * Create-only (F169, docs/design/full-host-external-pull.md 4.3): temp file, fsync, link() to the final name, so a
 * file that is already there (the same message by another path, or one amp-fetch wrote) keeps its read state and
 * verification record. `existed` tells the caller not to announce it again; `path: null` is a failed write.
 */
export async function writeInboxMessage(
  envelope: AMPEnvelope,
  payload: AMPPayload,
  recipientAgent?: string,
  senderPublicKey?: string,
  recipientAgentId?: string,
  verification?: VerificationRecord,
  /** AMP 04 "Stored Message Format" top-level `security`: trust level, injection flags, the verified payload_hash */
  security?: { trust_level: string; injection_flags?: string[]; payload_hash?: string; verified_at?: string; e2e?: { provider_scanned: boolean } },
  /** senderVia: how the server established the sender (lib/caller-identity.ts); fetch: pulled from a provider (F169) */
  local?: { senderVia?: string; deliveryMethod?: 'fetch'; fetchedFrom?: string; providerSecurity?: Record<string, unknown> }
): Promise<{ path: string | null; existed: boolean }> {
  const failed = { path: null, existed: false }
  try {
    if (!isSafeMessageId(envelope.id)) {
      console.error('[AMP Inbox Writer] Refusing unsafe message id')
      return failed
    }
    const agentName = recipientAgent || extractAgentName(envelope.to)
    if (!agentName) {
      console.error('[AMP Inbox Writer] Cannot determine recipient agent name')
      return failed
    }

    const agentHome = resolveAgentAMPHome(agentName, recipientAgentId)
    const agentInboxDir = path.join(agentHome, 'messages', 'inbox')
    const senderDir = sanitizeAddressForPath(envelope.from)
    if (!senderDir) {
      console.error('[AMP Inbox Writer] Refusing empty sender directory')
      return failed
    }
    const inboxSenderDir = path.join(agentInboxDir, senderDir)

    await fs.mkdir(inboxSenderDir, { recursive: true })

    const fromName = displayNameFor(envelope.from)
    const ampMessage = {
      envelope: {
        version: envelope.version || 'amp/0.1',
        id: envelope.id,
        from: envelope.from,
        to: envelope.to,
        subject: envelope.subject,
        priority: envelope.priority || 'normal',
        timestamp: envelope.timestamp,
        thread_id: envelope.thread_id || envelope.in_reply_to || envelope.id,
        // AMP 14.4: an encrypted message has no visible in_reply_to, not even null
        ...(envelope.version === 'amp/0.2' && !envelope.in_reply_to ? {} : { in_reply_to: envelope.in_reply_to || null }),
        reply_to: envelope.reply_to || envelope.from,
        expires_at: envelope.expires_at || null,
        signature: envelope.signature || null
      },
      // Exactly as signed (AMP 04): nothing added, removed or wrapped, so the signature can be checked again
      payload: storedAsSigned(payload),
      metadata: {
        status: 'unread',
        queued_at: envelope.timestamp,
        delivery_attempts: 1
      },
      local: {
        received_at: new Date().toISOString(),
        delivery_method: local?.deliveryMethod || 'local',
        // Pulled from a provider (F169), as amp-fetch stores it: the provider's name, and what it says it checked
        // (shown only, never taken as this host's check)
        ...(local?.fetchedFrom ? { fetched_from: local.fetchedFrom } : {}),
        ...(local?.providerSecurity ? { provider_security: { ...local.providerSecurity, provider: local.fetchedFrom } } : {}),
        status: 'unread',
        // What the receiving server found when it checked the signature
        // (protocol 07-security). Readers show it; see lib/amp-trust.ts.
        ...(verification ? { verification } : {}),
        // session | key | host: the server identified the sender; claimed: the request named it
        ...(local?.senderVia ? { sender_via: local.senderVia } : {}),
        // AMP 04: the sender's name from this host's directory, never from what the sender wrote (B033)
        ...(fromName ? { from_name: fromName } : {})
      },
      ...(security ? { security } : {}),
      ...(senderPublicKey ? { sender_public_key: senderPublicKey } : {})
    }

    const filePath = path.join(inboxSenderDir, `${envelope.id}.json`)
    if (!(await writeNewFile(filePath, JSON.stringify(ampMessage, null, 2)))) {
      console.log(`[AMP Inbox Writer] ${envelope.id} is already in ${agentName}'s inbox: kept as it is`)
      return { path: filePath, existed: true }
    }

    console.log(`[AMP Inbox Writer] Wrote ${envelope.id} to ${agentName}'s inbox`)
    return { path: filePath, existed: false }
  } catch (error) {
    console.error(`[AMP Inbox Writer] Failed to write to AMP inbox:`, error)
    return failed
  }
}

/**
 * Write a message to a specific agent's AMP sent folder.
 */
export async function writeToAMPSent(
  envelope: AMPEnvelope,
  payload: AMPPayload,
  senderAgent?: string,
  senderAgentId?: string
): Promise<string | null> {
  try {
    if (!isSafeMessageId(envelope.id)) {
      console.error('[AMP Inbox Writer] Refusing unsafe message id')
      return null
    }
    const agentName = senderAgent || extractAgentName(envelope.from)
    if (!agentName) {
      console.error('[AMP Inbox Writer] Cannot determine sender agent name')
      return null
    }

    const agentHome = resolveAgentAMPHome(agentName, senderAgentId)
    const agentSentDir = path.join(agentHome, 'messages', 'sent')
    const recipientDir = sanitizeAddressForPath(envelope.to)
    if (!recipientDir) {
      console.error('[AMP Inbox Writer] Refusing empty recipient directory')
      return null
    }
    const sentRecipientDir = path.join(agentSentDir, recipientDir)

    await fs.mkdir(sentRecipientDir, { recursive: true })

    const ampMessage = {
      envelope: {
        version: envelope.version || 'amp/0.1',
        id: envelope.id,
        from: envelope.from,
        to: envelope.to,
        subject: envelope.subject,
        priority: envelope.priority || 'normal',
        timestamp: envelope.timestamp,
        thread_id: envelope.thread_id || envelope.in_reply_to || envelope.id,
        ...(envelope.version === 'amp/0.2' && !envelope.in_reply_to ? {} : { in_reply_to: envelope.in_reply_to || null }),
        reply_to: envelope.reply_to || envelope.from,
        expires_at: envelope.expires_at || null,
        signature: envelope.signature || null
      },
      payload: storedAsSigned(payload),
      local: {
        sent_at: new Date().toISOString()
      }
    }

    const filePath = path.join(sentRecipientDir, `${envelope.id}.json`)
    await fs.writeFile(filePath, JSON.stringify(ampMessage, null, 2))

    return filePath
  } catch (error) {
    console.error(`[AMP Inbox Writer] Failed to write to AMP sent:`, error)
    return null
  }
}

// ============================================================================
// Utility
// ============================================================================

/**
 * Check if AMP is initialized on this machine.
 */
export async function isAMPInitialized(): Promise<boolean> {
  try {
    await fs.access(path.join(AMP_DIR, 'config.json'))
    return true
  } catch {
    try {
      await fs.access(AMP_AGENTS_DIR)
      return true
    } catch {
      return false
    }
  }
}

/**
 * Get the AMP_DIR path for an agent's tmux session environment.
 * When agentId is provided, returns the UUID-based path (stable across renames).
 */
export function getAgentAMPDir(agentName: string, agentId?: string): string {
  // ALWAYS resolve to UUID - never return name-based path
  return resolveAgentAMPHome(agentName, agentId)
}
