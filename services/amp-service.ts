/**
 * AMP Service
 *
 * Pure business logic extracted from app/api/v1/** routes.
 * No HTTP concepts (Request, Response, NextResponse, headers) leak into this module.
 * API routes become thin wrappers that call these functions.
 *
 * Covers:
 *   GET    /api/v1/health                    -> getHealthStatus
 *   GET    /api/v1/info                      -> getProviderInfo
 *   POST   /api/v1/register                  -> registerAgent
 *   POST   /api/v1/route                     -> routeMessage
 *   GET    /api/v1/messages                   -> listPendingMessages (alias)
 *   GET    /api/v1/messages/pending           -> listPendingMessages
 *   DELETE /api/v1/messages/pending           -> acknowledgePendingMessage
 *   DELETE /api/v1/messages/pending/:id       -> acknowledgePendingMessage
 *   POST   /api/v1/messages/pending/ack       -> batchAcknowledgeMessages (spec path)
 *   POST   /api/v1/messages/pending           -> batchAcknowledgeMessages (compat alias)
 *   POST   /api/v1/messages/:id/read          -> sendReadReceipt
 *   GET    /api/v1/agents                     -> listAMPAgents
 *   GET    /api/v1/agents/me                  -> getAgentSelf
 *   GET    /api/v1/agents/me/card             -> getAgentCard
 *   PATCH  /api/v1/agents/me                  -> updateAgentSelf
 *   DELETE /api/v1/agents/me                  -> deleteAgentSelf
 *   GET    /api/v1/agents/resolve/:address    -> resolveAgentAddress
 *   DELETE /api/v1/auth/revoke-key            -> revokeKey
 *   POST   /api/v1/auth/rotate-key            -> rotateKey
 *   POST   /api/v1/auth/rotate-keys           -> rotateKeypair
 *   POST   /api/v1/federation/deliver         -> deliverFederated
 */

import { agentsNamed, loadDirectory, lookupAddress, lookupAgentName, lookupEntity, valuesOf } from '@/lib/mesh-directory'
import { recordAddressWarning } from '@/lib/address-warnings'
import { parseSessionName, type Agent } from '@/types/agent'
import { enqueue as enqueueOutbox, type OutboxItem } from '@/lib/mesh-outbox'
import { recordAmpRefusal } from '@/lib/amp-refusals'
import { maybeWakeRemote } from '@/lib/remote-wake-hook'
import { hostAuthHeaders } from '@/lib/access-token.mjs'
import { agentParty, askNotPossible, checkPolicy, holdForApproval, resolveParty } from '@/lib/policy-check'
import { loadPolicy, policyDeniedResult, type PolicyParty } from '@/lib/policy'
import crypto from 'crypto'
import {
  MAX_ATTACHMENT_SIZE,
  MAX_TOTAL_ATTACHMENT_SIZE,
  MAX_ATTACHMENTS_PER_MESSAGE,
} from '@/lib/amp-attachments'
import fs from 'fs'
import path from 'path'
import os from 'os'

import { loadAgents, createAgent, getAgent, getAgentByName, getAgentByAlias, getAgentByNameAnyHost, updateAgent, deleteAgent, markAgentAsAMPRegistered, checkMeshAgentExists, getAMPRegisteredAgents, folderOwner, nameTakenElsewhere } from '@/lib/agent-registry'
import { authenticateRequest, createApiKey, hashApiKey, extractApiKeyFromHeader, revokeApiKey, rotateApiKey, revokeAllKeysForAgent } from '@/lib/amp-auth'
import { saveKeyPair, loadKeyPair, loadAllRegistrations, calculateFingerprint, verifySignature, generateKeyPair } from '@/lib/amp-keys'
import { checkKnownKey, recordKnownKey, rotateKnownKey } from '@/lib/amp-known-keys'
import { deriveDidKey } from '@/lib/amp-did'
import { withoutAmp } from '@/lib/request-metadata'
import { agentHasAddress, findAgentByAddress } from '@/lib/agent-addresses'
import { revokeFingerprint, isRevoked, endDeregistration } from '@/lib/amp-revocation'
import { acceptOnce } from '@/lib/amp-replay'
import { sendOnce } from '@/lib/amp-idempotency'
import { verifyProviderRequest, senderBelongsToProvider, publicHexFromPem } from '@/lib/amp-federation-auth'
import type { FetchProviderDocument } from '@/lib/amp-federation-auth'
import { buildVerification, checkSignature, signedPayload, signingString, tenantOf, sameTenantAddress } from '@/lib/amp-trust'
import { pinSender, senderKey, type PullRegistration } from '@/lib/amp-sender-key'
import type { SignatureCheck, VerificationRecord } from '@/lib/amp-trust'
import { canonicalStringify } from '@/lib/amp-canonical-json'
import { queueMessage, getPendingMessages, acknowledgeMessage, acknowledgeMessages, cleanupAllExpiredMessages, queueFullRefusal, type QueueTrust } from '@/lib/amp-relay'
import { deliver, deliversBySpec, pushBySpec } from '@/lib/message-delivery'
import { emitPersonMessage } from '@/lib/webhook-service'
import { isRemoteAgent } from '@/lib/remote-agent-client'
import { liveRuntime } from '@/lib/agent-runtime-kind.mjs'
import { agentActivity } from '@/services/shared-state'
import { initAgentAMPHome, isSafeMessageId } from '@/lib/amp-inbox-writer'
import { deliverViaWebSocket } from '@/lib/amp-websocket'
import { resolveAgentIdentifier } from '@/lib/messageQueue'
import { getSelfHostId, getSelfHost, getHostById, isSelf, getOrganization } from '@/lib/hosts-config-server.mjs'
import { AMP_PROTOCOL_VERSION, getAMPProviderDomain, buildAMPAddress } from '@/lib/types/amp'
import type {
  AMPHealthResponse,
  AMPInfoResponse,
  AMPRegistrationRequest,
  AMPRegistrationResponse,
  AMPRouteRequest,
  AMPRouteResponse,
  AMPPendingMessagesResponse,
  AMPAgentResolveResponse,
  AMPKeyRotationResponse,
  AMPEnvelope,
  AMPPayload,
  AMPKeypairRotationRequest,
} from '@/lib/types/amp'
import { type ServiceResult } from '@/services/service-errors'
import { personIdFromAddress } from '@/lib/person-address'
import { checkProviderNotice, getProviderKey, isProviderAddress, providerKeyOfHost, PROVIDER_NAME } from '@/lib/provider-key'
import { personKeyFor, personHostFor } from '@/lib/person-keys'
import { personAddress } from '@/lib/person-address'
import { saveMessage as savePersonMessage } from '@/lib/person-mailbox'
import { getPerson } from '@/lib/people-registry'
import { pushApproval, pushMessage } from '@/lib/push-expo'
import { checkPersonSend, personNonces, rawKeyToHex } from '@/lib/person-signing'
import { findContactByAddress, isHttpUrl, isOneLine } from '@/services/contacts-service'
import { isApprovalRequired, pendingRegistrationCount, MAX_PENDING_REGISTRATIONS } from '@/services/amp-registrations-service'
import { type Caller, refusal } from '@/lib/caller-identity'
import { checkRegisterProof } from '@/lib/amp-register-proof'
import { acceptE2EUpload, encryptedShapeRefusal, effectivePolicy, isEncryptedPayload, plaintextRefusal, recipientsRefusal, servedE2E, validKeys, E2EE_CAPABILITY, type StoredE2E } from '@/lib/amp-e2ee'

// ---------------------------------------------------------------------------
// Module-level state (shared across requests, lives in the service)
// ---------------------------------------------------------------------------

/** Track server start time for uptime calculation */
const SERVER_START_TIME = Date.now()

// ── Route rate limiter (in-memory, per-agent) ──────────────────────────────

const MESH_DISCOVERY_TIMEOUT_MS = 3000
const FORWARD_TIMEOUT_MS = 10000
const MAX_PAYLOAD_SIZE = 1024 * 1024  // 1 MB
const ROUTE_RATE_LIMIT_MAX = 60
const ROUTE_RATE_LIMIT_WINDOW_MS = 60_000

const routeRateLimitMap = new Map<string, { count: number; resetAt: number }>()

interface RateLimitResult {
  allowed: boolean
  limit: number
  remaining: number
  resetAt: number
}

function checkRouteRateLimit(agentId: string): RateLimitResult {
  const now = Date.now()
  const entry = routeRateLimitMap.get(agentId)

  if (!entry || now > entry.resetAt) {
    routeRateLimitMap.set(agentId, { count: 1, resetAt: now + ROUTE_RATE_LIMIT_WINDOW_MS })
    return { allowed: true, limit: ROUTE_RATE_LIMIT_MAX, remaining: ROUTE_RATE_LIMIT_MAX - 1, resetAt: now + ROUTE_RATE_LIMIT_WINDOW_MS }
  }

  if (entry.count >= ROUTE_RATE_LIMIT_MAX) {
    return { allowed: false, limit: ROUTE_RATE_LIMIT_MAX, remaining: 0, resetAt: entry.resetAt }
  }

  entry.count++
  // Periodic cleanup: remove expired entries every 100 checks
  if (entry.count % 100 === 0) {
    for (const [key, val] of routeRateLimitMap) {
      if (now > val.resetAt) routeRateLimitMap.delete(key)
    }
  }
  return { allowed: true, limit: ROUTE_RATE_LIMIT_MAX, remaining: ROUTE_RATE_LIMIT_MAX - entry.count, resetAt: entry.resetAt }
}

// ── Federation rate limiter (in-memory, per-provider) ──────────────────────

const FEDERATION_RATE_LIMIT_MAX = 120
const FEDERATION_RATE_LIMIT_WINDOW_MS = 60_000

const federationRateLimitMap = new Map<string, { count: number; resetAt: number }>()

function checkFederationRateLimit(providerKey: string): { allowed: boolean; remaining: number } {
  const now = Date.now()
  const entry = federationRateLimitMap.get(providerKey)

  if (!entry || now > entry.resetAt) {
    federationRateLimitMap.set(providerKey, { count: 1, resetAt: now + FEDERATION_RATE_LIMIT_WINDOW_MS })
    return { allowed: true, remaining: FEDERATION_RATE_LIMIT_MAX - 1 }
  }

  if (entry.count >= FEDERATION_RATE_LIMIT_MAX) {
    return { allowed: false, remaining: 0 }
  }

  entry.count++
  if (entry.count % 100 === 0) {
    for (const [key, val] of federationRateLimitMap) {
      if (now > val.resetAt) federationRateLimitMap.delete(key)
    }
  }
  return { allowed: true, remaining: FEDERATION_RATE_LIMIT_MAX - entry.count }
}

// ── Pending messages lazy cleanup ──────────────────────────────────────────

let _lastCleanupAt = 0
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000

function lazyCleanup() {
  const now = Date.now()
  if (now - _lastCleanupAt > CLEANUP_INTERVAL_MS) {
    _lastCleanupAt = now
    try { cleanupAllExpiredMessages() } catch { /* non-fatal */ }
  }
}

// ── Federation replay protection (file-based) ─────────────────────────────

const FEDERATION_DIR = path.join(os.homedir(), '.aimaestro', 'federation', 'delivered')
let lastFederationCleanup = 0
const FEDERATION_CLEANUP_INTERVAL = 3600_000  // 1 hour
const FEDERATION_MAX_AGE = 86400_000  // 24 hours

function ensureFederationDir() {
  if (!fs.existsSync(FEDERATION_DIR)) {
    fs.mkdirSync(FEDERATION_DIR, { recursive: true })
  }
}

function cleanupOldFederationEntries() {
  const now = Date.now()
  if (now - lastFederationCleanup < FEDERATION_CLEANUP_INTERVAL) return
  lastFederationCleanup = now

  try {
    const files = fs.readdirSync(FEDERATION_DIR)
    for (const file of files) {
      const filePath = path.join(FEDERATION_DIR, file)
      try {
        const stat = fs.statSync(filePath)
        if (now - stat.mtimeMs > FEDERATION_MAX_AGE) {
          fs.unlinkSync(filePath)
        }
      } catch {
        // Ignore individual file errors
      }
    }
  } catch {
    // Directory may not exist yet
  }
}

function trackMessageId(id: string): boolean {
  ensureFederationDir()
  cleanupOldFederationEntries()

  const safeFilename = Buffer.from(id).toString('base64url')
  const filePath = path.join(FEDERATION_DIR, safeFilename)

  if (fs.existsSync(filePath)) {
    return false // Replay detected
  }

  try {
    fs.writeFileSync(filePath, id, 'utf-8')
  } catch {
    // If write fails, allow message through (fail open for delivery)
  }

  return true
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Extract raw public key bytes from PEM format.
 * Returns hex string of the 32-byte Ed25519 public key.
 */
function extractPublicKeyHex(pemKey: string): string | null {
  try {
    const { createPublicKey } = require('crypto')
    const pubKeyObj = createPublicKey(pemKey)

    if (pubKeyObj.asymmetricKeyType !== 'ed25519') {
      return null
    }

    const rawPubKey = pubKeyObj.export({ type: 'spki', format: 'der' })
    const publicKeyBytes = rawPubKey.subarray(12)
    return publicKeyBytes.toString('hex')
  } catch {
    return null
  }
}

/**
 * Validate agent name format.
 * Must be 1-63 chars, alphanumeric + hyphens, cannot start/end with hyphen.
 */
function isValidAgentName(name: string): boolean {
  const nameRegex = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$|^[a-z0-9]$/
  return nameRegex.test(name.toLowerCase())
}

/**
 * Generate alternative name suggestions when a name is taken.
 */
function generateNameSuggestions(baseName: string): string[] {
  const adjectives = ['cosmic', 'stellar', 'quantum', 'cyber', 'nexus', 'prime', 'alpha', 'beta']
  const nouns = ['wolf', 'hawk', 'phoenix', 'dragon', 'titan', 'spark', 'nova', 'pulse']

  const suggestions: string[] = []

  suggestions.push(`${baseName}-2`)
  suggestions.push(`${baseName}-3`)

  const randAdj = adjectives[Math.floor(Math.random() * adjectives.length)]
  const randNoun = nouns[Math.floor(Math.random() * nouns.length)]
  suggestions.push(`${baseName}-${randAdj}-${randNoun}`)

  return suggestions.slice(0, 3)
}

/**
 * Decode a User Key (uk_...) to extract owner and tenant info.
 * Format: uk_{base64({owner_id}:{tenant_id}:{random})}
 */
function decodeUserKey(token: string): { ownerId: string; tenantId: string } | null {
  if (!token.startsWith('uk_')) return null

  try {
    const decoded = Buffer.from(token.substring(3), 'base64').toString('utf-8')
    const parts = decoded.split(':')
    if (parts.length >= 2) {
      return { ownerId: parts[0], tenantId: parts[1] }
    }
  } catch {
    // Invalid format
  }
  return null
}

/**
 * Parse an AMP address into components.
 *
 * Address format: name@[scope.]tenant.provider
 * Examples:
 *   alice@rnd23blocks.aimaestro.local  -> { name: "alice", tenant: "rnd23blocks", provider: "aimaestro.local" }
 *   bob@myrepo.github.rnd23blocks.aimaestro.local -> { name: "bob", tenant: "rnd23blocks", provider: "aimaestro.local", scope: "myrepo.github" }
 *
 * Returns null if the address cannot be parsed (e.g. bare name with no @).
 */
/** An agent of this host by its exact name, alias or session name ("website_1"); never part of a name (B061) */
function exactLocalAgent(name: string): Agent | null {
  const self = getSelfHostId()
  const byId = getAgent(name)
  return getAgentByName(name, self) || getAgentByAlias(name, self) || (byId && livesHere(byId) ? byId : null)
    || getAgentByName(parseSessionName(name).agentName, self) || null
}

/** An agent of this computer: its host is empty, this one, or an old id of this one that no host config names */
function livesHere(agent: Agent): boolean {
  return !agent.hostId || isSelf(agent.hostId) || !getHostById(agent.hostId)
}

/** Agents whose name ends with this one ("crm" for "api-crm"), for a not-found answer: never delivered to */
function closeNames(name: string): string[] {
  const n = name.toLowerCase()
  const names = new Set<string>()
  for (const a of loadAgents()) if (!a.deletedAt && a.name && a.name.toLowerCase().split(/[-_]/).at(-1) === n && a.name.toLowerCase() !== n) names.add(a.name)
  try {
    for (const e of Object.values(loadDirectory())) {
      const v = e?.fields ? valuesOf(e) : null
      if (v && e.type === 'agent' && v.deleted !== true && typeof v.name === 'string' && v.name.toLowerCase().split(/[-_]/).at(-1) === n && v.name.toLowerCase() !== n) names.add(v.name)
    }
  } catch { /* only a hint */ }
  return [...names].sort().slice(0, 5)
}

function parseAMPAddress(address: string): {
  name: string
  tenant: string
  provider: string
  scope?: string
} | null {
  const atIndex = address.indexOf('@')
  if (atIndex === -1) return null

  const name = address.substring(0, atIndex)
  const domain = address.substring(atIndex + 1)
  const parts = domain.split('.')

  if (parts.length < 2) return null

  const provider = parts.slice(-2).join('.')
  const tenantParts = parts.slice(0, -2)

  if (tenantParts.length === 0) return null

  const tenant = tenantParts[tenantParts.length - 1]
  const scope = tenantParts.length > 1 ? tenantParts.slice(0, -1).join('.') : undefined

  return { name, tenant, provider, scope }
}

/** Generate a unique message ID: msg_{timestamp}_{random} */
function generateMessageId(): string {
  const timestamp = Date.now()
  const random = Math.random().toString(36).substring(2, 9)
  return `msg_${timestamp}_${random}`
}

/** The outbox's forward (lib/mesh-outbox.ts): the same forward as the route, to the host the message waits for */
export async function forwardOutboxItem(item: OutboxItem): Promise<{ ok: boolean; status?: number; error?: string }> {
  const host = getHostById(item.hostId)
  if (!host) return { ok: false, status: 404, error: `host ${item.hostId} is no longer configured` }
  const r = await forwardToHost({ id: host.id, url: host.url }, item.recipient, item.envelope as any, item.body as any, getSelfHostId(), item.senderPublicPem, item.agentId)
  if (r.denied) return { ok: false, status: r.status || 403, error: r.denied.message }
  return { ok: r.ok, status: r.status, error: r.error }
}

/**
 * Forward a message to a remote mesh host via HTTP.
 */
async function forwardToHost(
  remoteHost: { url: string; id: string },
  recipientName: string,
  envelope: AMPEnvelope,
  body: AMPRouteRequest,
  selfHostId: string,
  senderPublicPem?: string,
  /** The agent this host chose: the receiving host delivers to it and does not choose again (B061) */
  agentId?: string
): Promise<{ ok: boolean; result?: Record<string, unknown>; error?: string; status?: number; denied?: { error: string; message: string }; held?: Record<string, unknown>; refused?: { status: number; data: { error: string; message: string } } }> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), FORWARD_TIMEOUT_MS)

  try {
    const response = await fetch(`${remoteHost.url}/api/v1/route`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-From': selfHostId,
        'X-AMP-Envelope-Id': envelope.id,
        ...hostAuthHeaders(remoteHost),
        ...(envelope.signature ? { 'X-AMP-Signature': envelope.signature } : {}),
      },
      body: JSON.stringify({
        from: envelope.from,
        to: recipientName,
        subject: body.subject,
        payload: body.payload,
        priority: body.priority,
        in_reply_to: body.in_reply_to,
        signature: envelope.signature,
        // AMP 14.9.2 check 5: the route lock travels with the message
        ...(body.options ? { options: body.options } : {}),
        // A person's message carries the key id; the next host looks the key up and checks it itself
        ...(body.key_id ? { key_id: body.key_id, sender_kind: 'person' } : {}),
        // The receiving host checks the signature with this key (protocol 07).
        ...(senderPublicPem ? { sender_public_key: senderPublicPem } : {}),
        _forwarded: {
          original_from: envelope.from,
          original_to: envelope.to,
          forwarded_by: selfHostId,
          forwarded_at: envelope.timestamp,
          ...(agentId ? { agent_id: agentId } : {}),
        }
      })
    })

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'unknown')
      return { ok: false, error: `Remote host returned ${response.status}: ${errorText}`, status: response.status, denied: policyDenial(response.status, errorText), refused: e2eRefusalOf(response.status, errorText) }
    }

    const result = await response.json()
    // The other host's rules quarantine it (F118, AMP 07): it waits there, nothing to retry
    if (response.status === 202 && result?.status === 'quarantined') return { ok: true, result, held: result }
    return { ok: true, result }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return { ok: false, error: `Forward to ${remoteHost.id} timed out after ${FORWARD_TIMEOUT_MS}ms` }
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * AMP 14.9.7 / 14.9.2: the recipient's host refused it for a reason the sender must act on (re-resolve, encrypt, send
 * by the external rules). Passed on as it is, never queued for a retry and never reported as delivered.
 */
const E2E_REFUSALS = new Set(['encryption_key_invalid', 'encryption_required', 'encryption_not_allowed', 'encryption_not_supported', 'recipient_not_internal'])
function e2eRefusalOf(status: number, text: string): { status: number; data: { error: string; message: string } } | undefined {
  if (status < 400 || status >= 500) return undefined
  try {
    const d = JSON.parse(text)
    return E2E_REFUSALS.has(d?.error) ? { status, data: { error: d.error, message: typeof d.message === 'string' ? d.message : d.error } } : undefined
  } catch { return undefined }
}

/** The other host's policy refused it (F042): a final answer with its reason, never queued for a retry. policy_denied: a host before 0.106.233 */
function policyDenial(status: number, text: string): { error: string; message: string } | undefined {
  if (status !== 403) return undefined
  try {
    const d = JSON.parse(text)
    return (d?.error === 'forbidden' || d?.error === 'policy_denied') && typeof d.message === 'string' ? { error: 'forbidden', message: d.message } : undefined
  } catch { return undefined }
}

/**
 * F042: this host's rules for a sender and recipient; a 403 the sender can read, or null. An ask (F118) quarantines
 * the message with everything deliverRouted needs, and answers 202 `quarantined` (AMP 05/07); with no `hold`
 * (federation) an ask is refused, because nothing can wait for it there yet.
 */
function policyRefusal(from: PolicyParty, to: PolicyParty, envelopeFrom: string, hold?: RoutedDelivery): ServiceResult<AMPRouteResponse> | null {
  let decision = checkPolicy(from, to, 'message')
  if (decision.allowed) return null
  if (decision.effect === 'ask') {
    decision = hold
      ? holdForApproval(decision, from, to, 'message', { path: 'amp-route', payload: hold })
      : askNotPossible(decision, 'a message from another provider cannot wait for an approval yet')
  }
  console.warn(`[AMP Route] ${decision.quarantine?.held ? 'QUARANTINED' : 'REJECTED'} — policy: ${decision.reason}`)
  const refused = policyDeniedResult(decision)
  if (decision.quarantine?.held && hold) return { ...refused, data: { id: hold.envelope.id, ...refused.data } }
  return { ...refused, data: { ...refused.data, details: { ...refused.data.details, from: envelopeFrom } } }
}

/**
 * Everything the route knows once it has checked the sender and found the recipient: what deliverRouted needs to
 * deliver. Plain data, so a message held for approval (F118) is delivered later through this same code.
 */
export interface RoutedDelivery {
  envelope: AMPEnvelope
  body: AMPRouteRequest
  senderAgentId?: string
  senderName: string
  forwardedFrom: string | null
  isMeshForwarded: boolean
  fromThisHost: boolean
  personSender: string | null
  personKeyHex?: string
  /** The key the signature was checked against (the sender's own, the mesh-forwarded one, or a person's device key) */
  checkKeyHex?: string
  verification: VerificationRecord
  /** A person recipient (AMP spec 13.5) */
  personRecipient?: string
  recipientName?: string
  resolvedHostId?: string
  resolvedAgentId?: string
}

/** Options for deliverLocally() */
interface LocalDeliveryOptions {
  envelope: AMPEnvelope
  payload: AMPPayload
  localAgent: { id: string; name?: string; alias?: string; hostId?: string; sessions?: Array<{ status: string }> }
  recipientAgentName: string
  senderAgent: { id: string; hostId?: string } | null
  senderName: string
  forwardedFrom: string | null
  senderPublicKeyHex: string | undefined
  body: AMPRouteRequest
  verification?: VerificationRecord
}

/**
 * Deliver a message to a local agent via unified deliver() function.
 *
 * RETURNS the result — callers must check it. deliver() reports failure by
 * returning `{delivered: false, error}` (no recipient UUID, inbox write
 * failed), and this used to discard that, so the route answered 200
 * `{status: 'delivered'}` for a message that was never written. amp-send then
 * printed a success line with an id it had generated locally, and the message
 * went nowhere with nothing anywhere saying so.
 */
async function deliverLocally(opts: LocalDeliveryOptions): Promise<{ delivered: boolean; error?: string }> {
  const { envelope, payload, recipientAgentName, senderAgent, senderName, forwardedFrom, senderPublicKeyHex, body, verification } = opts

  const result = await deliver({
    envelope,
    payload,
    recipientAgentName,
    senderPublicKeyHex,
    senderName,
    senderHost: senderAgent?.hostId || forwardedFrom || 'unknown',
    recipientAgentId: opts.localAgent.id,
    verification,
    subject: body.subject,
    priority: body.priority,
    messageType: payload.type,
  })

  if (!result.delivered) {
    console.error(
      `[AMP] Local delivery FAILED for ${recipientAgentName}: ${result.error || 'unknown'}`
    )
  }
  return { delivered: result.delivered, error: result.error }
}

// ===========================================================================
// PUBLIC API -- called by API routes
// ===========================================================================

/** The stored session status. Not for a remote agent: nothing updates it when its machine stops, so its heartbeat says. */
function isOnline(agent: any): boolean {
  if (isRemoteAgent(agent)) return liveRuntime(agent, { heartbeatTs: agentActivity.get(agent.id) }) !== null
  return !!agent.sessions?.some((s: any) => s.status === 'online')
}

// ---------------------------------------------------------------------------
// GET /api/v1/health
// ---------------------------------------------------------------------------

export function getHealthStatus({ full = false }: { full?: boolean } = {}): ServiceResult<AMPHealthResponse | { status: 'healthy' }> {
  // F058: behind the access gate, a caller without a credential learns only that the provider answers
  if (!full) return { data: { status: 'healthy' }, status: 200, headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' } }
  const organization = getOrganization() || undefined
  const providerDomain = getAMPProviderDomain(organization)

  try {
    const agents = loadAgents()
    const onlineAgents = agents.filter(isOnline).length

    const uptimeSeconds = Math.floor((Date.now() - SERVER_START_TIME) / 1000)

    return {
      data: {
        status: 'healthy',
        version: AMP_PROTOCOL_VERSION,
        provider: providerDomain,
        federation: false,
        agents_online: onlineAgents,
        uptime_seconds: uptimeSeconds
      },
      status: 200,
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' }
    }
  } catch (error) {
    console.error('[AMP Health] Error:', error)

    return {
      data: {
        status: 'unhealthy',
        version: AMP_PROTOCOL_VERSION,
        provider: providerDomain,
        federation: false,
        agents_online: 0,
        uptime_seconds: Math.floor((Date.now() - SERVER_START_TIME) / 1000)
      },
      status: 503
    }
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/info
// ---------------------------------------------------------------------------

export function getProviderInfo(): ServiceResult<AMPInfoResponse> {
  const organization = getOrganization() || undefined
  const providerDomain = getAMPProviderDomain(organization)
  // 07 "Provider Notices": the key that signs the provider's own messages, found by discovery
  const providerKey = getProviderKey()

  return {
    data: {
      provider: providerDomain,
      version: `amp/${AMP_PROTOCOL_VERSION}`,
      public_key: providerKey?.publicPem,
      fingerprint: providerKey?.fingerprint,
      capabilities: [
        'registration',
        'local-delivery',
        'relay-queue',
        'mesh-routing',
        'attachments',
        // AMP spec 04, "AFP Attachments": the provider carries an attachment
        // that references an Agent Files Protocol object and never fetches,
        // scans or rewrites it.
        'attachments:afp',
        // 07 "Policy Holds": reason `policy`, reviewers, decisions by REST or signed reply, signed provider notices
        ...(providerKey ? ['quarantine:policy'] : []),
        // AMP 14: carries, never reads, end-to-end encrypted payloads; serves agents' encryption keys
        E2EE_CAPABILITY,
      ],
      // Spec section 9: providers advertise their attachment limits here, and
      // section 5 REQUIRES a provider without antivirus infrastructure to
      // declare `av_scanning: false` rather than let recipients assume files
      // were scanned. We run the mandatory checks (size, digest, blocked types,
      // magic bytes) and no AV, which is why attachments come back
      // `basic_clean` and never `clean`.
      attachment_limits: {
        max_attachment_size: MAX_ATTACHMENT_SIZE,
        max_total_attachment_size: MAX_TOTAL_ATTACHMENT_SIZE,
        max_attachments_per_message: MAX_ATTACHMENTS_PER_MESSAGE,
        av_scanning: false,
        injection_scanning: false,
        // AMP 14.10: an encrypted attachment is ciphertext here, so only its size and digest are checked
        encrypted_attachment_checks: ['size', 'digest'],
      },
      registration_modes: [isApprovalRequired() ? 'admin' : 'open'],
      rate_limits: {
        messages_per_minute: 60,
        api_requests_per_minute: 100
      }
    },
    status: 200,
    headers: { 'Cache-Control': 'public, max-age=300' }
  }
}

/** AMP 14: what the agent uploaded (bindings, revocations, policy), kept as sent in its registry entry */
function storedE2EOf(agent: { metadata?: Record<string, any> } | null | undefined): StoredE2E | undefined {
  return agent?.metadata?.amp?.e2e as StoredE2E | undefined
}

function saveE2E(agentId: string, e2e: StoredE2E): void {
  const agent = getAgent(agentId)
  if (!agent) return
  updateAgent(agentId, { metadata: { ...agent.metadata, amp: { ...(agent.metadata?.amp || {}), e2e } } } as any)
}

/**
 * AMP 14 at the recipient's provider: an encrypted payload must name the recipient's current keys (14.9.7); a
 * plaintext one must be allowed by the recipient's effective policy for its class (14.9.5). `_provider` is exempt.
 */
function recipientE2ERefusal(payload: unknown, agent: { id: string; metadata?: Record<string, any> }, cls: 'internal' | 'external', verifiedNotice: boolean) {
  const stored = storedE2EOf(agent)
  const keys = validKeys(stored, loadKeyPair(agent.id)?.publicPem)
  if (isEncryptedPayload(payload)) return recipientsRefusal(payload, keys)
  // Only a provider notice whose provider signature verified; a sender merely named _provider is not exempt
  if (verifiedNotice) return null
  return plaintextRefusal('recipient', effectivePolicy(stored, keys.length > 0), cls)
}

/** What an agent's resolution, self view and card carry for AMP 14, checked again now (keys expire) */
function e2eFor(agent: { id: string; metadata?: Record<string, any> }, identityPublicPem?: string) {
  return servedE2E(storedE2EOf(agent), identityPublicPem ?? loadKeyPair(agent.id)?.publicPem)
}

// ---------------------------------------------------------------------------
// POST /api/v1/register
// ---------------------------------------------------------------------------

type ExistingClaim =
  | { refused: { status: number; data: { error: string; message: string; details?: Record<string, unknown>; field?: string } }; by: string; reset?: undefined }
  | { refused?: undefined; reset: boolean; by: string }

/**
 * May this request register a name that already exists on this host (AMP spec 03, "Registering an Existing
 * Name")? The public key alone is not enough: it is public. Accepted from:
 *   - this server itself (an in-process call, or `via: host`), as before; it may also reset the key;
 *   - the agent itself: its own session, its own API key, or a proof signed by its registered key.
 * A registry agent with no AMP registration yet has no key to prove: only its own session adopts it.
 * There is no administrator credential over HTTP, so `reset: true` is refused there (spec: a provider
 * without one does not offer a reset).
 */
function existingNameClaim(
  body: AMPRegistrationRequest,
  caller: Caller | undefined,
  existing: { id: string; metadata?: Record<string, any> },
  key: { provider: string; name: string; tenant: string; fingerprint: string; publicKeyHex: string },
): ExistingClaim {
  const amp = existing.metadata?.amp as { registeredVia?: string; fingerprint?: string } | undefined
  const hasAMP = !!amp?.registeredVia
  const sameKey = hasAMP && !!amp?.fingerprint && amp.fingerprint === key.fingerprint
  const by = caller?.kind || 'host'
  const nameTaken = (hint: string): ExistingClaim => ({
    by,
    refused: {
      status: 409,
      data: { error: 'name_taken', message: `Agent name '${key.name}' is already registered${hint}`, details: { suggestions: generateNameSuggestions(key.name) } },
    },
  })

  // This server's own call (a Docker agent's bootstrap, the subconscious): as before
  if (!caller || (caller.kind === 'operator' && caller.via === 'host')) {
    if (body.reset === true) return { reset: true, by: 'host' }
    return hasAMP && !sameKey ? nameTaken('') : { reset: false, by: 'host' }
  }

  if (body.reset === true) {
    return { by, refused: { status: 403, data: { error: 'forbidden', field: 'reset', message: `This provider offers no key reset over the API. To give '${key.name}' a new key, delete the agent and register it again` } } }
  }
  if (hasAMP && !sameKey) return nameTaken(' with another key')

  const self = caller.kind === 'agent' && caller.agentId === existing.id
  if (!hasAMP) {
    // Adoption: no key to prove, so only the agent's own session
    if (self && caller.via === 'session') return { reset: false, by: 'its own session' }
    return nameTaken(': it is an agent on this host, and only its own session can register it')
  }
  if (self) return { reset: false, by: `its own ${caller.via === 'key' ? 'API key' : 'session'}` }

  // The same key, from anyone else: a proof of possession of that key
  const subject = { provider: key.provider, tenant: key.tenant, name: key.name, fingerprint: key.fingerprint }
  if (body.proof === undefined || body.proof === null) {
    return {
      by,
      refused: {
        status: 401,
        data: { error: 'proof_required', message: `Agent name '${key.name}' is registered; prove possession of its key`, details: subject },
      },
    }
  }
  const check = checkRegisterProof({ proof: body.proof, subject, publicKeyHex: key.publicKeyHex })
  if (!check.ok) return { by, refused: { status: 401, data: { error: 'invalid_proof', field: 'proof', message: check.message } } }
  return { reset: false, by: 'proof of its key' }
}

export async function registerAgent(
  body: AMPRegistrationRequest,
  authHeader: string | null,
  /** Who server.mjs found calling (lib/caller-identity.ts); absent for this host's own in-process calls */
  caller?: Caller
): Promise<ServiceResult<AMPRegistrationResponse>> {
  try {
    // Check for User Key authentication (D5)
    let userKeyInfo: { ownerId: string; tenantId: string } | null = null
    if (authHeader?.startsWith('Bearer uk_')) {
      userKeyInfo = decodeUserKey(authHeader.substring(7))
      if (!userKeyInfo) {
        return {
          data: { error: 'unauthorized', message: 'Invalid User Key format' },
          status: 401
        }
      }
      if (!body.tenant) {
        body.tenant = userKeyInfo.tenantId
      }
    }

    // Validate required fields
    if (!body.tenant || typeof body.tenant !== 'string') {
      return {
        data: { error: 'missing_field', message: 'tenant is required (or provide a User Key via Authorization header)', field: 'tenant' },
        status: 400
      }
    }

    if (!body.name || typeof body.name !== 'string') {
      return {
        data: { error: 'missing_field', message: 'name is required', field: 'name' },
        status: 400
      }
    }

    if (!body.public_key || typeof body.public_key !== 'string') {
      return {
        data: { error: 'missing_field', message: 'public_key is required', field: 'public_key' },
        status: 400
      }
    }

    if (!body.key_algorithm || body.key_algorithm !== 'Ed25519') {
      return {
        data: { error: 'invalid_field', message: 'key_algorithm must be "Ed25519"', field: 'key_algorithm' },
        status: 400
      }
    }

    // Who this member is: top-level fields, or metadata until clients send them
    const kind = body.kind ?? body.metadata?.kind
    if (kind !== undefined && kind !== 'agent' && kind !== 'assistant') {
      return {
        data: { error: 'invalid_field', message: "kind must be 'agent' or 'assistant'", field: 'kind' },
        status: 400
      }
    }
    const platform = body.platform ?? body.metadata?.platform
    if (platform !== undefined && !isOneLine(platform, 64)) {
      return {
        data: { error: 'invalid_field', message: 'platform must be one line of text, at most 64 characters', field: 'platform' },
        status: 400
      }
    }
    // A name, never a path: the owner's wake runs what is stored here
    if (body.program !== undefined && (typeof body.program !== 'string' || !/^[\w .+-]{1,64}$/.test(body.program))) {
      return {
        data: { error: 'invalid_field', message: 'program must be a program name of at most 64 characters', field: 'program' },
        status: 400
      }
    }
    if (body.avatar !== undefined && !isHttpUrl(body.avatar)) {
      return {
        data: { error: 'invalid_field', message: 'avatar must be an http or https URL', field: 'avatar' },
        status: 400
      }
    }

    // Normalize name to lowercase
    const normalizedName = body.name.toLowerCase()

    // 03 "Reserved names": _provider is the provider's own address (07 "Provider Notices")
    if (normalizedName === PROVIDER_NAME) {
      return {
        data: { error: 'name_taken', message: `The name '${PROVIDER_NAME}' is reserved for the provider's own notices` } as any,
        status: 409
      }
    }

    // Validate name format
    if (!isValidAgentName(normalizedName)) {
      return {
        data: { error: 'invalid_field', message: 'name must be 1-63 characters, alphanumeric and hyphens only, cannot start or end with hyphen', field: 'name' },
        status: 400
      }
    }

    // Validate public key format
    const publicKeyHex = extractPublicKeyHex(body.public_key)
    if (!publicKeyHex) {
      return {
        data: { error: 'invalid_field', message: 'Invalid public key format. Must be PEM-encoded Ed25519 public key.', field: 'public_key' },
        status: 400
      }
    }

    // Calculate fingerprint + canonical did:key. The did is DERIVED from the key
    // by the server (never client-supplied), so an agent's identity cannot drift
    // from its key — the structural guarantee the UUID never had.
    const fingerprint = calculateFingerprint(publicKeyHex)
    const did = deriveDidKey(publicKeyHex)

    // AMP 14.3.3: one binding that does not verify refuses the whole registration, before anything is stored
    const e2eCheck = acceptE2EUpload(body, body.public_key, undefined)
    if (!e2eCheck.ok) return e2eCheck.refusal as ServiceResult<AMPRegistrationResponse>

    // Get host info
    const selfHost = getSelfHost()
    const selfHostIdValue = selfHost?.id || getSelfHostId()

    // Get organization from hosts config
    const configOrg = getOrganization()

    // PHASE 2: Require organization to be set before AMP registration
    if (!configOrg) {
      return {
        data: {
          error: 'organization_not_set',
          message: 'Organization must be configured before registering agents. Please complete the AI Maestro setup first.',
          field: 'organization',
          details: { setup_url: '/setup' }
        },
        status: 400
      }
    }

    // Use the configured organization (ignore client-provided tenant if it differs)
    const tenant = configOrg
    if (body.tenant && body.tenant !== configOrg) {
      return {
        data: {
          error: 'invalid_field',
          message: `This AI Maestro instance is configured for organization '${configOrg}'. Cannot register under '${body.tenant}'.`,
          field: 'tenant',
          details: { expected_tenant: configOrg }
        },
        status: 400
      }
    }

    // Check if public key fingerprint is already used by a different agent
    const ampAgents = getAMPRegisteredAgents()
    const duplicateKeyAgent = ampAgents.find((a: any) =>
      a.metadata?.amp?.fingerprint === fingerprint &&
      a.name?.toLowerCase() !== normalizedName
    )
    if (duplicateKeyAgent) {
      return {
        data: {
          error: 'key_already_registered',
          message: 'This public key is already associated with another agent',
          details: { fingerprint }
        },
        status: 409
      }
    }

    // Check if name already exists in this tenant (on this host)
    const existingAgent = getAgentByName(normalizedName, selfHostIdValue)
    let agent: ReturnType<typeof createAgent>

    // A reset by this server itself: the old API keys are revoked and the presented key replaces the old one
    let reset: { oldFingerprint: string | undefined; address: string | undefined } | null = null

    if (existingAgent) {
      const claim = existingNameClaim(body, caller, existingAgent, { provider: getAMPProviderDomain(tenant), name: normalizedName, tenant, fingerprint, publicKeyHex })
      if (claim.refused) {
        console.warn(`[AMP Register] Refused '${normalizedName}': ${claim.refused.data.error} (${claim.by})`)
        return claim.refused as ServiceResult<AMPRegistrationResponse>
      }
      agent = existingAgent
      if (claim.reset) {
        reset = { oldFingerprint: existingAgent.metadata?.amp?.fingerprint, address: existingAgent.metadata?.amp?.address }
        console.log(`[AMP Register] Host reset of '${normalizedName}' (${agent.id.substring(0, 8)}...): key ${reset.oldFingerprint || 'none'} -> ${fingerprint}`)
      } else if (existingAgent.metadata?.amp?.registeredVia) {
        console.log(`[AMP Register] Re-registering agent '${normalizedName}' (same key fingerprint, re-issuing API key, by ${claim.by})`)
      } else {
        console.log(`[AMP Register] Adopting existing agent '${normalizedName}' (${agent.id.substring(0, 8)}..., by ${claim.by})`)
      }
    } else {
      // A name is unique across the computers (B061 rule 4, spec 03)
      const takenOn = nameTakenElsewhere(normalizedName, body.agent_id)
      if (takenOn) {
        return {
          data: { error: 'name_taken', message: `Agent name '${normalizedName}' is already registered on ${takenOn}`, details: { suggestions: generateNameSuggestions(normalizedName) } } as any,
          status: 409,
        }
      }
      // With register open to anyone behind the gate (F058), the waiting list must stay something the owner can review
      if (isApprovalRequired() && pendingRegistrationCount() >= MAX_PENDING_REGISTRATIONS) {
        return {
          data: { error: 'pending_limit', message: `${MAX_PENDING_REGISTRATIONS} registrations are already waiting for the owner's approval; try again later` } as any,
          status: 429,
        }
      }
      // An AMP identity needs no folder; one another agent owns is left out rather than refusing the registration.
      // An assistant lives elsewhere: no folder here is its own.
      let ampFolder = kind === 'assistant' ? undefined : body.metadata?.working_directory as string || undefined
      const ampFolderOwner = folderOwner(ampFolder)
      if (ampFolderOwner) {
        console.log(`[AMP Register] '${normalizedName}' registered without folder ${ampFolder}: it belongs to ${ampFolderOwner.name}`)
        ampFolder = undefined
      }
      try {
        agent = createAgent({
          id: body.agent_id,
          name: normalizedName,
          label: body.alias,
          avatar: body.avatar,
          kind,
          platform: platform as string | undefined,
          // Only a record made here can wait: an agent already in the registry was never in doubt
          registrationStatus: isApprovalRequired() ? 'pending' : undefined,
          program: body.program ?? '',
          taskDescription: body.metadata?.description as string || `AMP-registered agent: ${normalizedName}`,
          workingDirectory: ampFolder,
          runtime: 'api',
          createSession: false,
          metadata: {
            amp: {
              tenant,
              scope: body.scope,
              delivery: body.delivery,
              fingerprint,
              did,
              registeredVia: 'amp-v1-api',
              registeredAt: new Date().toISOString()
            },
            ...withoutAmp(body.metadata)
          }
        })
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : 'Failed to create agent'
        return {
          data: { error: 'internal_error', message: errorMessage },
          status: 500
        }
      }
    }

    // Store the public key
    try {
      saveKeyPair(agent.id, {
        privatePem: '',
        publicPem: body.public_key,
        publicHex: publicKeyHex,
        fingerprint
      })
    } catch (err) {
      console.error('[AMP Register] Failed to save public key:', err)
    }

    // Initialize AMP home directory and update .index.json with name→UUID mapping
    // Without this, amp-inbox.sh resolves to a name-based directory instead of the UUID directory
    // where the server writes incoming messages
    try {
      await initAgentAMPHome(normalizedName, agent.id)
    } catch (err) {
      console.warn('[AMP Register] Failed to init AMP home:', err)
    }

    // Get provider domain based on organization
    const providerDomain = getAMPProviderDomain(tenant)

    if (reset) {
      const revoked = revokeAllKeysForAgent(agent.id)
      console.log(`[AMP Register] Host reset of '${normalizedName}': ${revoked} old API key(s) revoked`)
    }

    // The key of a deleted agent, registered again: it works again
    endDeregistration(fingerprint)

    // Generate API key. A pending member gets it now, so that approval needs no second step on its side.
    const pending = agent.registrationStatus === 'pending'
    const apiKey = createApiKey(agent.id, tenant, `${normalizedName}@${providerDomain}`, pending ? 'pending' : 'active')

    // Mark agent as AMP-registered
    const registeredAt = new Date().toISOString()
    const fullAddress = body.scope?.repo && body.scope?.platform
      ? `${normalizedName}@${body.scope.repo}.${body.scope.platform}.${providerDomain}`
      : `${normalizedName}@${providerDomain}`

    // STRUCTURAL GUARD: an AMP address must belong to exactly one agent. Reject if
    // a *different* agent already owns it. Together with the duplicate-key check
    // above, this makes shared identity impossible via the registration path — the
    // contamination that scripts/amp-identity-audit.mjs was built to catch entered
    // by copying key files underneath this layer, never through here.
    const addressOwner = getAMPRegisteredAgents().find((a: any) =>
      ((a.metadata?.amp?.address as string) || '').toLowerCase() === fullAddress.toLowerCase() &&
      a.id !== agent.id
    )
    if (addressOwner) {
      return {
        data: {
          error: 'address_already_registered',
          message: `AMP address '${fullAddress}' is already owned by a different agent`,
          details: { address: fullAddress, ownerId: addressOwner.id }
        },
        status: 409
      }
    }

    markAgentAsAMPRegistered(agent.id, {
      address: fullAddress,
      tenant,
      fingerprint,
      did,
      registeredAt,
      apiKeyHash: hashApiKey(apiKey)
    })

    // AMP 14.3.3 / 14.11: what the agent sent replaces its list; leaving the fields out keeps what is stored
    const e2eBefore = storedE2EOf(getAgent(agent.id))
    const e2eSaved = acceptE2EUpload(body, body.public_key, e2eBefore)
    if (e2eSaved.ok && e2eSaved.value && e2eSaved.value !== e2eBefore) saveE2E(agent.id, e2eSaved.value)

    // A reset that changed the key: the ledger follows the new key, and the old one is revoked (as rotate-keys does)
    if (reset && reset.oldFingerprint && reset.oldFingerprint !== fingerprint) {
      const at = new Date().toISOString()
      try { rotateKnownKey(fullAddress, fingerprint, at) } catch { /* best-effort */ }
      try { revokeFingerprint(reset.oldFingerprint, reset.address || fullAddress, 'admin_action', fingerprint, at) } catch { /* best-effort */ }
    }

    // Build response
    const hostEndpoint = selfHost?.url || `http://localhost:23000`

    const response: AMPRegistrationResponse = {
      address: fullAddress,
      short_address: `${normalizedName}@${providerDomain}`,
      local_name: normalizedName,
      agent_id: agent.id,
      tenant_id: tenant,
      tenant,
      api_key: apiKey,
      provider: {
        name: providerDomain,
        endpoint: `${hostEndpoint}/api/v1`,
        route_url: `${hostEndpoint}/api/v1/route`
      },
      fingerprint,
      registered_at: registeredAt,
      ...(pending ? { status: 'pending' as const, message: 'Waiting for the owner to approve this registration. Until then this key cannot send or receive.' } : {})
    }

    console.log(`[AMP Register] Registered agent: ${fullAddress} (${agent.id.substring(0, 8)}...)`)

    return { data: response, status: 201 }

  } catch (error) {
    console.error('[AMP Register] Error:', error)
    return {
      data: { error: 'internal_error', message: error instanceof Error ? error.message : 'Internal server error' },
      status: 500
    }
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/route
// ---------------------------------------------------------------------------

/** Every refusal (401/403) is recorded (B006), on top of the console.warn lines inside. */
export async function routeMessage(
  body: AMPRouteRequest,
  authHeader: string | null,
  forwardedFrom: string | null,
  envelopeIdHeader: string | null,
  signatureHeader: string | null,
  contentLength: string | null,
  /** Who server.mjs found calling (lib/caller-identity.ts); absent for this host's own in-process calls */
  caller?: Caller,
  /**
   * The HTTP routes pass whether server.mjs set MESH_OK_HEADER (the gate is off, or the request passed it with the shared
   * token, a verifier credential or loopback). Without it X-Forwarded-From is ignored and the caller authenticates as an
   * agent like any other (docs/design/F058-AMP-BEHIND-THE-GATE.md, B). In-process calls are this host's own.
   */
  meshOk = true
): Promise<ServiceResult<AMPRouteResponse>> {
  if (!meshOk) forwardedFrom = null
  const refused = meshClaimRefused(caller, forwardedFrom)
  const result = refused
    ? refused as ServiceResult<AMPRouteResponse>
    : await routeMessageOnce(body, authHeader, () => routeMessageUnrecorded(body, authHeader, forwardedFrom, envelopeIdHeader, signatureHeader, contentLength))
  if (result.status === 401 || result.status === 403) {
    const d = result.data as { error?: string; message?: string; details?: { fingerprint?: string; from?: string } } | undefined
    // A local agent's request carries no body.from; the refusal names the sender it checked
    recordAmpRefusal({ endpoint: 'route', status: result.status, reason: d?.error || 'unknown', message: d?.message, from: body?.from || d?.details?.from, to: body?.to, via: forwardedFrom || undefined, fingerprint: d?.details?.fingerprint })
  }
  return result
}

/**
 * X-Forwarded-From says "another host of the mesh speaks for this sender". An agent's session is not a host,
 * so it may not say that.
 */
function meshClaimRefused(caller: Caller | undefined, forwardedFrom: string | null) {
  if (!caller || !forwardedFrom || caller.mode === 'off') return null
  if (caller.kind === 'agent') return refusal(403, 'sender_mismatch', `${caller.name || caller.agentId} is an agent, not a host: it may not send with X-Forwarded-From`, caller.name || caller.agentId)
  return null
}

const badIdempotencyKey = (field: string): ServiceResult<any> =>
  ({ data: { error: 'invalid_field', message: `${field} must be a string of at most 200 characters`, field }, status: 400 })
const usedIdempotencyKey = (): ServiceResult<any> =>
  ({ data: { error: 'duplicate_idempotency_key', message: 'This idempotency_key was already used with a different request' }, status: 409 })

/** A request with an idempotency_key is routed once (AMP 04, 08). For agents that authenticate here: a mesh forward has its message id. */
async function routeMessageOnce(body: AMPRouteRequest, authHeader: string | null, route: () => Promise<ServiceResult<AMPRouteResponse>>): Promise<ServiceResult<AMPRouteResponse>> {
  const key = body?.idempotency_key
  if (key == null || key === '') return route()
  const auth = authenticateRequest(authHeader)
  if (!auth.authenticated || !auth.agentId) return route()
  if (typeof key !== 'string' || key.length > 200) {
    return badIdempotencyKey('idempotency_key')
  }
  const result = await sendOnce(auth.agentId, key, body, route)
  return result === 'conflict' ? usedIdempotencyKey() : result
}

async function routeMessageUnrecorded(
  body: AMPRouteRequest,
  authHeader: string | null,
  forwardedFrom: string | null,
  envelopeIdHeader: string | null,
  signatureHeader: string | null,
  contentLength: string | null
): Promise<ServiceResult<AMPRouteResponse>> {
  try {
    // ── Authentication ─────────────────────────────────────────────────
    let auth = authenticateRequest(authHeader)

    if (!auth.authenticated && forwardedFrom) {
      const forwardingHost = getHostById(forwardedFrom)
      if (forwardingHost && forwardingHost.enabled !== false) {
        auth = {
          authenticated: true,
          agentId: `mesh-${forwardedFrom}`,
          tenantId: getOrganization() || 'default',
          address: `mesh@${forwardedFrom}`
        }
        console.log(`[AMP Route] Accepting mesh-forwarded request from ${forwardedFrom} (trusted host; the sender signature is checked below)`)
      }
    }

    if (!auth.authenticated) {
      return {
        data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
        status: 401
      }
    }

    // ── Rate Limiting (S2) ────────────────────────────────────────────
    const rateLimitKey = auth.agentId || forwardedFrom || 'unknown'
    const rateLimit = checkRouteRateLimit(rateLimitKey)
    const rateLimitHeaders = {
      'X-RateLimit-Limit': String(rateLimit.limit),
      'X-RateLimit-Remaining': String(rateLimit.remaining),
      'X-RateLimit-Reset': String(Math.ceil(rateLimit.resetAt / 1000)),
    }

    if (!rateLimit.allowed) {
      return {
        data: { error: 'rate_limited', message: `Rate limit exceeded: ${ROUTE_RATE_LIMIT_MAX} requests per minute` },
        status: 429,
        headers: rateLimitHeaders
      }
    }

    // ── Payload Size Limit (S10) ──────────────────────────────────────
    if (contentLength && parseInt(contentLength, 10) > MAX_PAYLOAD_SIZE) {
      return {
        data: { error: 'request_too_large', message: `Payload exceeds maximum size of ${MAX_PAYLOAD_SIZE} bytes` },
        status: 413
      }
    }

    // ── Body Validation ────────────────────────────────────────────────
    if (!body.to || typeof body.to !== 'string') {
      return {
        data: { error: 'missing_field', message: 'to address is required', field: 'to' },
        status: 400
      }
    }
    if (!body.subject || typeof body.subject !== 'string') {
      return {
        data: { error: 'missing_field', message: 'subject is required', field: 'subject' },
        status: 400
      }
    }
    if (!body.payload || typeof body.payload !== 'object') {
      return {
        data: { error: 'missing_field', message: 'payload is required', field: 'payload' },
        status: 400
      }
    }
    if (!body.payload.type || !body.payload.message) {
      return {
        data: { error: 'invalid_field', message: 'payload must have type and message fields', field: 'payload' },
        status: 400
      }
    }
    // AMP 04: in_reply_to holds a message id: 1-128 of letters, digits, _ - . :
    if (body.in_reply_to != null && body.in_reply_to !== '' && !isSafeMessageId(body.in_reply_to)) {
      return { data: { error: 'invalid_field', message: 'in_reply_to must be msg_<timestamp>_<letters and digits> (AMP 04)', field: 'in_reply_to' }, status: 400 }
    }

    // Strict identity mode: require a valid signature and reject mesh address
    // spoofing outright. Default OFF for backward compatibility — enable with
    // AMP_REQUIRE_SIGNATURES=1 once all senders sign. Invalid signatures are
    // rejected regardless of this flag (see below).
    const STRICT = process.env.AMP_REQUIRE_SIGNATURES === '1' || process.env.AMP_REQUIRE_SIGNATURES === 'true'

    // ── Sender Resolution ──────────────────────────────────────────────
    const isMeshForwarded = !!forwardedFrom && auth.agentId?.startsWith('mesh-')
    // This host's own traffic entering as mesh (a person sending from the app): it still needs the whole mesh lookup
    const fromThisHost = isMeshForwarded && isSelf(forwardedFrom!)
    const senderAgent = isMeshForwarded ? null : getAgent(auth.agentId!)

    if (!senderAgent && !isMeshForwarded) {
      return {
        data: { error: 'unauthorized', message: 'The agent of this API key was deleted' },
        status: 401
      }
    }

    const senderName = senderAgent?.name || senderAgent?.alias
      || (isMeshForwarded && body.from ? body.from.split('@')[0] : 'unknown')

    // ── Sender Address Validation for Mesh (D16) ──────────────────────
    // A provider notice is checked with the provider key below instead
    if (isMeshForwarded && body.from && !isProviderAddress(body.from)) {
      const senderParsed = parseAMPAddress(body.from)
      if (senderParsed) {
        const fwdHost = getHostById(forwardedFrom!)
        const expectedHostName = fwdHost?.name || forwardedFrom
        if (senderParsed.tenant !== forwardedFrom && senderParsed.tenant !== expectedHostName) {
          const spoofMsg = `Sender address tenant "${senderParsed.tenant}" does not match forwarding host "${forwardedFrom}" -- possible address spoofing`
          if (STRICT) {
            console.warn(`[AMP Route] REJECTED — ${spoofMsg}`)
            return {
              data: { error: 'unauthorized', message: spoofMsg, details: { senderTenant: senderParsed.tenant, forwardingHost: forwardedFrom } },
              status: 403
            }
          }
          console.warn(`[AMP Route] ${spoofMsg}`)
        }
      }
    }

    // ── Envelope Construction ──────────────────────────────────────────
    const recipientParsed = parseAMPAddress(body.to)
    // A peer host's forward keeps the sender's id and send time (B034): an outbox retry arrives minutes later, and
    // the id the sender was told must be the one stored. A repeated forward finds the inbox file there: kept as it is, not announced again.
    // Neither field is signed, so keeping them changes no verification.
    const forwardedId = isMeshForwarded && envelopeIdHeader && isSafeMessageId(envelopeIdHeader) ? envelopeIdHeader : null
    const sentAt = isMeshForwarded ? Date.parse((body as any)._forwarded?.forwarded_at) : NaN
    const messageId = forwardedId || generateMessageId()
    const now = new Date().toISOString()
    // A send time from the future is refused, as in the mesh directory: a clock never decides an order
    const envelopeTime = Number.isFinite(sentAt) && sentAt <= Date.now() + 10 * 60_000 ? new Date(sentAt).toISOString() : now

    let senderAddress: string
    if (isMeshForwarded && body.from) {
      senderAddress = body.from
    } else if (senderAgent) {
      const agentAmpAddress = senderAgent.metadata?.amp?.address as string | undefined
      const agentName = senderAgent.name || senderAgent.alias || auth.address!.split('@')[0]
      senderAddress = agentAmpAddress || `${agentName}@${getAMPProviderDomain(getOrganization() || undefined)}`
    } else {
      senderAddress = auth.address!
    }

    // AMP 14.15: an encrypted payload is valid only in an amp/0.2 envelope
    const encrypted = isEncryptedPayload(body.payload)
    const envelope: AMPEnvelope = {
      version: encrypted ? 'amp/0.2' : 'amp/0.1',
      id: messageId,
      from: senderAddress,
      from_did: (senderAgent?.metadata?.amp?.did as string) || null,
      to: body.to,
      subject: body.subject,
      priority: body.priority || 'normal',
      timestamp: envelopeTime,
      expires_at: body.expires_at,
      signature: '',
      in_reply_to: body.in_reply_to,
      thread_id: body.in_reply_to || messageId,
      reply_to: senderAddress,
    }
    // AMP 14.4: an amp/0.2 envelope has lowercase addresses; the client signed them that way
    if (encrypted) {
      envelope.from = envelope.from.toLowerCase()
      envelope.to = envelope.to.toLowerCase()
      envelope.reply_to = envelope.from
    }

    // ── Signature Verification ─────────────────────────────────────────
    // A signature proves the sender holds the private key for its address. Rules:
    //  • present + verifiable + INVALID  → REJECT (403). A bad signature is a
    //    forgery/corruption, never a legit client — never deliver it (was warn-only).
    //  • present + no local key to check → can't verify; reject in STRICT, else pass.
    //  • absent                          → reject in STRICT, else pass (Phase-1 default).
    // Mesh-forwarded messages carry no local keypair; they're gated by the
    // trusted-host + address-tenant check above, not by this local key check.
    const senderKeyPair = isMeshForwarded ? null : loadKeyPair(auth.agentId!)

    // ── Identity Conflict Detection (AMP 07-security) ──────────────────
    // The sender's registered key fingerprint must match what we've seen before
    // for this address (TOFU). An unexplained change is a key-swap / contamination
    // signal — refuse until resolved. This is the runtime control that would have
    // caught the fleet-wide shared-key incident.
    if (senderKeyPair?.publicHex && !isMeshForwarded) {
      const senderFp = calculateFingerprint(senderKeyPair.publicHex)
      // Revoked-key check (AMP 07-security §Key Revocation) — a rotated/compromised
      // key is dead even if the signature would otherwise verify.
      if (isRevoked(senderFp)) {
        console.warn(`[AMP Route] REJECTED — key_revoked for ${senderAddress}: ${senderFp.slice(0, 20)}…`)
        return {
          data: { error: 'key_revoked', message: 'Message signed with a revoked key', details: { fingerprint: senderFp } },
          status: 403
        }
      }
      const conflict = checkKnownKey(senderAddress, senderFp)
      if (conflict.status === 'conflict') {
        console.warn(`[AMP Route] REJECTED — key_conflict for ${senderAddress}: known ${conflict.knownFingerprint?.slice(0, 20)}…, presented ${senderFp.slice(0, 20)}…`)
        return {
          data: {
            error: 'key_conflict',
            message: `Sender ${senderAddress} public key changed from its known fingerprint; resolve the conflict (or rotate with proof) before messaging`,
            details: { address: senderAddress, knownFingerprint: conflict.knownFingerprint, presentedFingerprint: senderFp }
          },
          status: 409
        }
      }
      recordKnownKey(senderAddress, senderFp, now)
    }

    // The key this signature is checked against: the sender's own registered
    // key when it lives on this host, or, for mail forwarded by another mesh
    // host, the key that host sends along with it (hosts in the mesh are trusted
    // to speak for their own agents; the ledger below still pins the key).
    const fwdMeta = isMeshForwarded ? ((body as any)._forwarded as { original_to?: string } | undefined) : undefined
    const meshKeyHex = isMeshForwarded && typeof (body as any).sender_public_key === 'string'
      ? extractPublicKeyHex((body as any).sender_public_key)
      : null
    let checkKeyHex = senderKeyPair?.publicHex || meshKeyHex || null
    const signedFields = {
      from: envelope.from,
      // A forwarding host names the recipient by bare name; the sender signed the full address.
      to: typeof fwdMeta?.original_to === 'string' ? fwdMeta.original_to : envelope.to,
      subject: envelope.subject,
      priority: body.priority || 'normal',
      in_reply_to: body.in_reply_to || '',
      payload: body.payload,
    }
    // AMP 04 "Stored Message Format" / 06a: keep the recipient as the sender signed it, so the stored message
    // still verifies. Only the full form of the same recipient the forward named.
    if (signedFields.to !== envelope.to && typeof signedFields.to === 'string'
      && signedFields.to.split('@')[0].toLowerCase() === String(envelope.to).split('@')[0].toLowerCase()) {
      envelope.to = signedFields.to
    }
    if (encrypted) {
      const bad = encryptedShapeRefusal({ from: envelope.from, to: String(signedFields.to), subject: body.subject, in_reply_to: body.in_reply_to, payload: body.payload })
      if (bad) return bad as ServiceResult<AMPRouteResponse>
    }
    let signatureCheck: SignatureCheck = body.signature ? 'no_key' : 'unsigned'
    let verifyReason: string | undefined
    let personKeyHex: string | undefined

    // A person's message (AMP spec 13): signed by one of their device keys, never an agent key. Every
    // host runs the whole check itself, with its own nonce store, whoever forwarded it.
    const personSender = personIdFromAddress(envelope.from)
    // A provider notice (AMP 07 "Provider Notices"): only the provider key of the host that wrote it, found by
    // discovery (its /api/v1/info), counts; never a key sent along with it, never resolution of `_provider`
    let providerNotice = false
    if (isProviderAddress(envelope.from)) {
      const keyHex = isMeshForwarded ? await providerKeyOfHost(forwardedFrom!) : null
      signatureCheck = checkProviderNotice(signedFields, body.signature, keyHex)
      if (signatureCheck === 'bad' || (STRICT && signatureCheck !== 'verified')) {
        console.warn(`[AMP Route] REJECTED — provider notice from ${envelope.from} does not verify with the provider key of ${forwardedFrom}`)
        return { data: { error: 'signature_invalid', message: 'Provider notice signature failed verification with the provider key', details: { from: envelope.from } }, status: 403 }
      }
      providerNotice = signatureCheck === 'verified'
      checkKeyHex = keyHex
      if (body.signature) envelope.signature = body.signature
    } else if (personSender || typeof body.key_id === 'string') {
      const key = typeof body.key_id === 'string' ? await personKeyFor(body.key_id, forwardedFrom) : null
      const check = checkPersonSend({ fields: signedFields, signature: body.signature, personId: personSender ?? '', key, now: Date.parse(now), nonces: personNonces() })
      if (!check.ok) {
        console.warn(`[AMP Route] REJECTED — person ${check.reason} from ${envelope.from}`)
        return { data: { error: `person_${check.reason}`, message: check.message, details: { from: envelope.from } } as any, status: 403 }
      }
      signatureCheck = 'verified'
      checkKeyHex = rawKeyToHex(key!.publicKey)
      personKeyHex = checkKeyHex ?? undefined
      envelope.signature = body.signature as string
    } else if (body.signature) {
      if (checkKeyHex) {
        // Mesh keys get the same pinning as local ones, but a changed key there
        // downgrades the message to unverified instead of refusing it: the
        // forwarding host is trusted, and a remote key rotation reaches this
        // ledger only through this very path.
        let meshKeyConflict = false
        if (!senderKeyPair?.publicHex && meshKeyHex) {
          const meshFp = calculateFingerprint(meshKeyHex)
          if (isRevoked(meshFp)) {
            console.warn(`[AMP Route] REJECTED — key_revoked (mesh) for ${envelope.from}: ${meshFp.slice(0, 20)}…`)
            return {
              data: { error: 'key_revoked', message: 'Message signed with a revoked key', details: { fingerprint: meshFp } },
              status: 403
            }
          }
          if (checkKnownKey(envelope.from, meshFp).status === 'conflict') {
            meshKeyConflict = true
          } else {
            recordKnownKey(envelope.from, meshFp, now)
          }
        }
        if (meshKeyConflict) {
          signatureCheck = 'no_key'
          verifyReason = 'key_conflict'
        } else {
          signatureCheck = checkSignature(signedFields, body.signature, checkKeyHex)
          if (signatureCheck === 'bad') {
            console.warn(`[AMP Route] REJECTED — invalid signature from ${envelope.from}`)
            return {
              data: { error: 'signature_invalid', message: 'Message signature failed verification', details: { from: envelope.from } },
              status: 403
            }
          }
          console.log(`[AMP Route] Verified signature from ${envelope.from}${isMeshForwarded ? ' (mesh-forwarded)' : ''}`)
        }
      } else if (STRICT && !isMeshForwarded) {
        console.warn(`[AMP Route] REJECTED — no registered key to verify signature from ${envelope.from}`)
        return {
          data: { error: 'signature_invalid', message: 'Cannot verify signature: no registered key for sender', details: { from: envelope.from } },
          status: 403
        }
      }
      envelope.signature = body.signature
    } else if (STRICT && !isMeshForwarded) {
      console.warn(`[AMP Route] REJECTED — unsigned message from ${envelope.from} (AMP_REQUIRE_SIGNATURES enabled)`)
      return {
        data: { error: 'signature_invalid', message: 'A valid signature is required', details: { from: envelope.from } },
        status: 403
      }
    } else {
      console.log(`[AMP Route] No signature provided by ${envelope.from}`)
    }

    // AMP 06a / 14.6 step 1: the relaxed signature modes never apply to an encrypted message
    if (encrypted && signatureCheck !== 'verified') {
      return { data: { error: 'signature_invalid', message: 'An encrypted message needs a signature that verifies with the sender key', details: { from: envelope.from } } as any, status: 403 }
    }
    // AMP 14.9.3: the sender's own policy may forbid plaintext (this provider only carries internal mail)
    // A message to `_provider` (an approval answer) is always plaintext (14.4)
    if (!encrypted && senderAgent && !providerNotice && !isProviderAddress(fwdMeta?.original_to ?? body.to)) {
      const refusedPlain = plaintextRefusal('sender', effectivePolicy(storedE2EOf(senderAgent), validKeys(storedE2EOf(senderAgent), senderKeyPair?.publicPem).length > 0), 'internal')
      if (refusedPlain) return refusedPlain as ServiceResult<AMPRouteResponse>
    }

    const recipientTenant = tenantOf(body.to) || (getOrganization() || 'default').toLowerCase()
    const verification: VerificationRecord = buildVerification({
      check: signatureCheck,
      sameTenant: tenantOf(envelope.from) === recipientTenant,
      method: isMeshForwarded ? 'mesh-forwarded' : 'route',
      fields: signedFields,
      publicHex: checkKeyHex,
      now,
    })
    if (verifyReason) verification.reason = verifyReason
    if (personSender) Object.assign(verification, { sender_kind: 'person', person_id: personSender })

    // ── Provider Scope Check ───────────────────────────────────────────
    const organization = getOrganization() || undefined
    const providerDomain = getAMPProviderDomain(organization)

    const isLocalProvider = !recipientParsed ||
      recipientParsed.provider === providerDomain ||
      recipientParsed.provider === 'aimaestro.local' ||
      recipientParsed.provider.endsWith('.local')

    if (!isLocalProvider && body.options?.internal_only) {
      return { data: { error: 'recipient_not_internal', message: 'The recipient is outside this provider: resolve it again and send by the external rules (AMP 14.9.2)' } as any, status: 422 }
    }
    if (!isLocalProvider) {
      return {
        data: {
          error: 'external_provider',
          message: `Recipient is on external provider "${recipientParsed?.provider}". Send directly to that provider using its route_url from your registration.`
        },
        status: 422
      }
    }

    // ── A message to `_provider` is for the provider only (AMP 07 "Provider Notices" rule 1): an approval answer ──
    if (isProviderAddress(fwdMeta?.original_to ?? body.to)) {
      const { answerProviderMessage } = await import('@/services/policy-service')
      return await answerProviderMessage({
        id: messageId, timestamp: now,
        signed: { ...signedFields, priority: signedFields.priority, in_reply_to: signedFields.in_reply_to },
        ...(body.signature ? { signature: body.signature } : {}), ...(typeof body.key_id === 'string' ? { key_id: body.key_id } : {}),
        verified: signatureCheck === 'verified',
        fromPeer: !!isMeshForwarded && !fromThisHost,
        forward: {
          from: envelope.from, to: PROVIDER_NAME, subject: body.subject, payload: body.payload, priority: signedFields.priority, in_reply_to: body.in_reply_to,
          signature: body.signature, ...(typeof body.key_id === 'string' ? { key_id: body.key_id, sender_kind: 'person' } : {}),
          ...(senderKeyPair?.publicPem ? { sender_public_key: senderKeyPair.publicPem } : {}),
          _forwarded: { original_from: envelope.from, original_to: signedFields.to, forwarded_by: getSelfHostId(), forwarded_at: now },
        },
      }) as unknown as ServiceResult<AMPRouteResponse>
    }

    // ── Who may reach whom (F042): each host checks its own rules, the sender's before sending, the recipient's before delivering ──
    // A verified provider notice is the provider itself, not a principal the rules are about
    const senderParty: PolicyParty = senderAgent ? agentParty(senderAgent) : resolveParty(envelope.from, forwardedFrom || getSelfHostId())

    // ── A person recipient (AMP spec 13.5): their mailbox, on the host that holds them ──
    const personRecipient = personIdFromAddress(fwdMeta?.original_to ?? body.to)
    const routed: RoutedDelivery = {
      envelope, body, senderAgentId: senderAgent?.id, senderName, forwardedFrom, isMeshForwarded: !!isMeshForwarded, fromThisHost: !!fromThisHost,
      personSender, ...(personKeyHex ? { personKeyHex } : {}), ...(checkKeyHex ? { checkKeyHex } : {}), verification,
    }
    if (personRecipient) {
      routed.personRecipient = personRecipient
      // AMP 14.8: no person device key is served here yet; refused before anything is held for approval
      if (encrypted && getPerson(personRecipient)) return { data: { error: 'encryption_key_invalid', message: 'This person has no encryption key here' } as any, status: 422 }
      const refused = providerNotice ? null : policyRefusal(senderParty, { kind: 'person', id: personRecipient }, envelope.from, routed)
      if (refused) return refused
      return await deliverRouted(routed, rateLimitHeaders)
    }

    // ── Recipient Resolution ───────────────────────────────────────────
    // Normalize to lowercase — agent names are case-insensitive
    const recipientName = (recipientParsed?.name || body.to.split('@')[0]).toLowerCase()
    const selfHostIdValue = getSelfHostId()

    const targetTenant = recipientParsed?.tenant

    const isExplicitRemote = targetTenant
      && !isSelf(targetTenant)
      && targetTenant !== organization

    let resolvedHostId: string | undefined
    let resolvedAgentId: string | undefined

    // The sending host chose the agent; this host delivers to that one, or refuses. It never chooses again (B061)
    const sentAgentId = typeof (fwdMeta as { agent_id?: unknown } | undefined)?.agent_id === 'string' ? (fwdMeta as { agent_id: string }).agent_id : undefined
    if ((isMeshForwarded && !fromThisHost) || (targetTenant && targetTenant !== organization && isSelf(targetTenant))) {
      // From another host, or an address that names this computer: an agent of this host, by its exact name
      const localAgent = isMeshForwarded && !fromThisHost && sentAgentId ? getAgent(sentAgentId) : exactLocalAgent(recipientName)
      if (localAgent && livesHere(localAgent)) {
        resolvedHostId = selfHostIdValue
        resolvedAgentId = localAgent.id
      }
    } else if (isExplicitRemote) {
      resolvedHostId = targetTenant
    } else {
      // A name agents on several computers have is refused, never guessed: the answer names each one (B061, AMP 06a)
      // Only computers this one knows count (a retired host's entries stay), and a pending agent here does not
      const pendingHere = exactLocalAgent(recipientName)?.registrationStatus === 'pending'
      const homes = [...new Set(agentsNamed(recipientName).map(a => a.home)
        .filter((h): h is string => typeof h === 'string')
        .map(h => isSelf(h) ? selfHostIdValue : h)
        .filter(h => h === selfHostIdValue ? !pendingHere : !!getHostById(h)))]
      if (homes.length > 1) {
        recordAddressWarning({ kind: 'shared-name', given: body.to, matched: homes.map(h => `${recipientName}@${h}`), where: 'route', from: envelope.from })
        return {
          data: { error: 'recipient_not_found', message: `More than one computer has an agent named '${recipientName}'. Send to one of: ${homes.map(h => `${recipientName}@${getAMPProviderDomain(h)}`).join(', ')}` },
          status: 404,
        }
      }
      const meshResult = await checkMeshAgentExists(recipientName, MESH_DISCOVERY_TIMEOUT_MS)
      if (meshResult.exists && meshResult.host) {
        resolvedHostId = meshResult.host
        resolvedAgentId = meshResult.agent?.id
      }

      if (!resolvedAgentId) {
        const resolved = resolveAgentIdentifier(recipientName)
        if (resolved?.agentId) {
          resolvedAgentId = resolved.agentId
          resolvedHostId = selfHostIdValue
        }
      }

      // No host answered and it is not here: the directory knows its home even while that host sleeps (F089, B034)
      if (!resolvedAgentId) {
        const known = lookupAddress(body.to) || lookupAgentName(recipientName)
        if (known?.type === 'agent' && typeof known.home === 'string' && !isSelf(known.home)) {
          resolvedHostId = known.home
          resolvedAgentId = known.id
        }
      }
    }

    const recipientAgent = resolvedAgentId ? getAgent(resolvedAgentId) : null
    Object.assign(routed, { recipientName, resolvedHostId, resolvedAgentId })
    // AMP 14.9.7 / 14.9.5 at this host, before anything is held for approval (F118): a held message would be refused only after the approval
    if (recipientAgent && livesHere(recipientAgent)) {
      const e2eRefused = recipientE2ERefusal(body.payload, recipientAgent, 'internal', providerNotice)
      if (e2eRefused) return e2eRefused as ServiceResult<AMPRouteResponse>
    }
    const refused = providerNotice ? null : policyRefusal(senderParty, recipientAgent ? agentParty(recipientAgent) : { kind: 'agent', id: resolvedAgentId, name: recipientName, host: resolvedHostId || selfHostIdValue }, envelope.from, routed)
    if (refused) return refused
    return await deliverRouted(routed, rateLimitHeaders)

  } catch (error) {
    console.error('[AMP Route] Error:', error)
    return {
      data: { error: 'internal_error', message: error instanceof Error ? error.message : 'Internal server error' },
      status: 500
    }
  }
}

/**
 * Delivers a routed message: to a person's mailbox, to another host, or to a local agent. The route calls it right
 * after the policy check; an approved held message (F118) calls it later with the same data, so it is delivered
 * exactly as it would have been.
 */
/**
 * A remote agent (another machine) pulls its messages from the relay queue with its own AMP key. The entry keeps
 * what deliver() would have given its inbox (the verification record, operator authority, the checked key), so the
 * puller hands the agent the same trust. The answer is 'queued', never 'delivered'; a full queue is refused (503).
 */
function queueForRemoteAgent(
  agent: Agent, envelope: AMPEnvelope, payload: AMPPayload, senderPublicKeyHex: string, trust: QueueTrust,
  headers?: Record<string, string>,
): ServiceResult<AMPRouteResponse> {
  try {
    const entry = queueMessage(agent.id, envelope, payload, senderPublicKeyHex, trust)
    // F163: a suspended VM pulls nothing; ask its platform to wake it. Fire and forget, the answer is unchanged
    maybeWakeRemote(agent, [entry], 'message')
    return { data: { id: envelope.id, status: 'queued', method: 'relay', queued_at: entry.queued_at } as AMPRouteResponse, status: 200, ...(headers ? { headers } : {}) }
  } catch (error) {
    const full = queueFullRefusal(error)
    if (full) return full
    throw error
  }
}

/**
 * AMP 05 deliver_local for an agent that pulls from the relay: an assistant deliversBySpec() picks gets its WebSocket,
 * then its webhook, and only then the queue; a remote agent gets the queue (its machine has its own push).
 */
async function deliverToPuller(
  agent: Agent, envelope: AMPEnvelope, payload: AMPPayload, senderPublicKeyHex: string, trust: QueueTrust,
  sender: { senderName: string; senderHost?: string }, headers?: Record<string, string>,
): Promise<ServiceResult<AMPRouteResponse>> {
  // The same id again (a mesh outbox retry after a lost answer) is never pushed or queued twice, even once acknowledged
  if (handedToPuller(agent.id, envelope.id)) return { data: { id: envelope.id, status: 'queued', method: 'relay', queued_at: new Date().toISOString() } as AMPRouteResponse, status: 200, ...(headers ? { headers } : {}) }
  if (!isRemoteAgent(agent)) {
    const method = await pushBySpec(agent, envelope, payload, { senderPublicKeyHex, verification: trust.verification, ...sender })
    if (method) {
      handedToPuller(agent.id, envelope.id, true)
      return { data: { id: envelope.id, status: 'delivered', method, delivered_at: new Date().toISOString() } as AMPRouteResponse, status: 200, ...(headers ? { headers } : {}) }
    }
  }
  const r = queueForRemoteAgent(agent, envelope, payload, senderPublicKeyHex, trust, headers)
  if (r.status === 200) handedToPuller(agent.id, envelope.id, true)
  return r
}

/** Ids handed to a puller in the last 24 h (one small file per agent); with `record`, adds this one. Only after success. */
function handedToPuller(agentId: string, id: string, record = false): boolean {
  const file = path.join(os.homedir(), '.agent-messaging', 'relay-seen', `${agentId}.json`)
  let seen: Record<string, number> = {}
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* none yet */ }
  if (!record) return seen[id] !== undefined
  const now = Date.now()
  for (const [k, t] of Object.entries(seen)) if (now - t > 24 * 3600_000) delete seen[k]
  seen[id] = now
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(seen))
    fs.renameSync(`${file}.${process.pid}.tmp`, file)
  } catch (err) { console.warn('[AMP] could not record a relay id:', (err as Error).message) }
  return true
}

export async function deliverRouted(c: RoutedDelivery, rateLimitHeaders?: Record<string, string>): Promise<ServiceResult<AMPRouteResponse>> {
  const { envelope, body, senderName, forwardedFrom, isMeshForwarded, fromThisHost, personSender, personKeyHex, verification } = c
  const messageId = envelope.id
  const now = envelope.timestamp
  const senderAgent = c.senderAgentId ? getAgent(c.senderAgentId) : null
  const senderKeyPair = c.senderAgentId && !isMeshForwarded ? loadKeyPair(c.senderAgentId) : null
  try {
    if (c.personRecipient) {
      const personRecipient = c.personRecipient
      const person = getPerson(personRecipient)
      if (person && person.active !== false) {
        // AMP 14.8: a person's device keys are not served here yet, so nothing can be encrypted to them
        if (isEncryptedPayload(body.payload)) return { data: { error: 'encryption_key_invalid', message: 'This person has no encryption key here' } as any, status: 422 }
        savePersonMessage(personRecipient, {
          id: messageId, box: 'inbox', from: envelope.from, to: personAddress(personRecipient),
          subject: envelope.subject, priority: envelope.priority, ...(body.in_reply_to ? { in_reply_to: body.in_reply_to } : {}),
          timestamp: now, payload: body.payload as any, ...(envelope.signature ? { signature: envelope.signature } : {}),
          sender_kind: personSender ? 'person' : 'agent', verified: verification.state === 'verified', status: 'unread',
        })
        const agentId = senderAgent?.id || (personSender ? undefined : getAgentByNameAnyHost(senderName)?.id)
        const ctx = (body.payload as { context?: { amp_notice?: unknown; quarantine_id?: unknown } } | undefined)?.context
        // A verified approval request (AMP 07) gets the approval push alone; the message push only for a device that takes no approval push
        const isApproval = isProviderAddress(envelope.from) && verification.state === 'verified' && ctx?.amp_notice === 'approval_request' && typeof ctx.quarantine_id === 'string'
        // For webhooks an approval has its own event (lib/webhook-needs.ts)
        if (!isApproval) {
          const agent = agentId ? getAgent(agentId) : null
          emitPersonMessage({ personId: personRecipient, messageId, from: envelope.from, ...(agent && { agent: { id: agent.id, name: agent.label || agent.name, hostId: agent.hostId || getSelfHostId() } }) })
        }
        const approval = isApproval
          ? pushApproval({ personIds: [personRecipient], quarantineId: ctx!.quarantine_id as string, what: envelope.subject.replace(/^Approval needed: /, '') })
          : Promise.resolve(0)
        approval.then(n => { if (n === 0) return pushMessage({ personId: personRecipient, messageId, agentAddress: envelope.from, agentId, senderName }) }).catch(() => {})
        return { data: { id: messageId, status: 'delivered', method: 'local', delivered_at: now } as AMPRouteResponse, status: 200, headers: rateLimitHeaders }
      }
      // A forwarded message stops here: the host that forwarded it already asked every peer
      const forwarded = isMeshForwarded && !fromThisHost
      let home = forwarded ? null : await personHostFor(personRecipient)
      // No host answered: the directory knows the person's home while it sleeps (F089, B034)
      if (!home && !forwarded) {
        const known = lookupEntity('person', personRecipient)
        const host = typeof known?.home === 'string' && !isSelf(known.home) ? getHostById(known.home) : null
        if (host) home = { id: host.id, url: host.url }
      }
      if (!home) {
        return { data: { error: 'recipient_not_found', message: `No host holds the person ${personRecipient}` }, status: 404 }
      }
      const fwd = await forwardToHost(home, `p-${personRecipient}`, envelope, body, getSelfHostId(), senderKeyPair?.publicPem)
      if (fwd.denied) return { data: fwd.denied as any, status: 403 }
      if (fwd.refused) return fwd.refused as any
      if (!fwd.ok) {
        if (fwd.status && fwd.status < 500) return { data: { error: 'internal_error', message: `Delivery to ${home.id} failed: ${fwd.error}` }, status: 502 }
        enqueueOutbox({ id: messageId, hostId: home.id, recipient: `p-${personRecipient}`, envelope: envelope as any, body: body as any, senderPublicPem: senderKeyPair?.publicPem })
        return { data: { id: messageId, status: 'queued', method: 'mesh', queued_at: now, error: `${home.id} did not answer (${fwd.error}); kept and retried` } as AMPRouteResponse, status: 200, headers: rateLimitHeaders }
      }
      if (fwd.held) return { data: fwd.held as any, status: 202 }
      return { data: { id: (fwd.result?.id as string) || messageId, status: 'delivered', method: 'mesh', delivered_at: now, remote_host: home.id } as AMPRouteResponse, status: 200, headers: rateLimitHeaders }
    }

    const { recipientName = '', resolvedHostId, resolvedAgentId } = c
    const selfHostIdValue = getSelfHostId()

    // ── Remote Delivery ────────────────────────────────────────────────
    if (resolvedHostId && !isSelf(resolvedHostId)) {
      const remoteHost = getHostById(resolvedHostId)

      if (!remoteHost) {
        if (!resolvedAgentId) {
          console.error(`[AMP Route] Host '${resolvedHostId}' not in config and no UUID for ${recipientName} -- cannot queue`)
          return {
            data: { error: 'recipient_not_found', message: `Recipient '${recipientName}' not found and target host '${resolvedHostId}' is not configured` },
            status: 404
          }
        }
        console.log(`[AMP Route] Host '${resolvedHostId}' not in config, queuing for relay`)
        queueMessage(resolvedAgentId, envelope, body.payload, senderKeyPair?.publicHex || '')
        return {
          data: { id: messageId, status: 'queued', method: 'relay', queued_at: now } as AMPRouteResponse,
          status: 200,
          headers: rateLimitHeaders
        }
      }

      console.log(`[AMP Route] Forwarding to ${recipientName}@${resolvedHostId} via ${remoteHost.url}`)
      const fwd = await forwardToHost(remoteHost, recipientName, envelope, body, selfHostIdValue, senderKeyPair?.publicPem, resolvedAgentId)
      if (fwd.denied) return { data: fwd.denied as any, status: 403 }
      if (fwd.refused) return fwd.refused as any
      if (fwd.held) return { data: fwd.held as any, status: 202 }

      if (fwd.ok) {
        return {
          data: {
            id: (fwd.result?.id as string) || messageId,
            status: 'delivered', method: 'mesh', delivered_at: now, remote_host: resolvedHostId
          } as AMPRouteResponse,
          status: 200,
          headers: rateLimitHeaders
        }
      }

      console.error(`[AMP Route] Mesh delivery to ${resolvedHostId} failed: ${fwd.error}`)
      // The host is there but did not answer: keep the signed message and forward it when it does (B034).
      // The relay queue is pull-only, so a remote agent would never get it from there.
      // The other host refused the recipient (B061: it delivers only to the agent this host chose): say so, never "queued"
      if (fwd.status === 404) {
        return { data: { error: 'recipient_not_found', message: `${resolvedHostId}: ${fwd.error || `recipient '${recipientName}' not found`}` }, status: 404 }
      }
      if (!fwd.status || fwd.status >= 500) {
        enqueueOutbox({ id: messageId, hostId: remoteHost.id, recipient: recipientName, ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}), envelope: envelope as any, body: body as any, senderPublicPem: senderKeyPair?.publicPem })
        return {
          data: { id: messageId, status: 'queued', method: 'mesh', queued_at: now, error: `${resolvedHostId} did not answer (${fwd.error}); kept and retried` } as AMPRouteResponse,
          status: 200,
          headers: rateLimitHeaders
        }
      }
      if (!resolvedAgentId) {
        return {
          data: { error: 'internal_error', message: `Mesh delivery to ${resolvedHostId} failed and no UUID to queue: ${fwd.error}` },
          status: 502
        }
      }
      queueMessage(resolvedAgentId, envelope, body.payload, senderKeyPair?.publicHex || '')
      return {
        data: {
          id: messageId, status: 'queued', method: 'relay', queued_at: now,
          error: `Mesh delivery to ${resolvedHostId} failed, queued for retry`
        } as AMPRouteResponse,
        status: 200,
        headers: rateLimitHeaders
      }
    }

    // ── Local Delivery ─────────────────────────────────────────────────
    const localAgent = resolvedAgentId ? getAgent(resolvedAgentId) : null

    if (!localAgent) {
      if (!resolvedAgentId) {
        // AMP's short address is the whole name: a close name is suggested, never delivered to (B061)
        const close = closeNames(recipientName)
        if (close.length) recordAddressWarning({ kind: 'partial-name', given: body.to, matched: close, where: 'route', from: envelope.from })
        return {
          data: { error: 'recipient_not_found', message: `Recipient '${recipientName}' not found on any host${close.length ? `. Did you mean: ${close.join(', ')}?` : ''}` },
          status: 404
        }
      }
      queueMessage(resolvedAgentId, envelope, body.payload, senderKeyPair?.publicHex || '')
      return {
        data: { id: messageId, status: 'queued', method: 'relay', queued_at: now } as AMPRouteResponse,
        status: 200
      }
    }

    if (localAgent.registrationStatus === 'pending') {
      return {
        data: { error: 'recipient_pending', message: `Recipient '${recipientName}' is waiting for the owner to approve it` },
        status: 403
      }
    }

    // AMP 14.9.7 and 14.9.5: the recipient's provider checks the keys named, or the recipient's policy for plaintext
    const e2eRefused = recipientE2ERefusal(body.payload, localAgent, 'internal', isProviderAddress(envelope.from) && verification.state === 'verified')
    if (e2eRefused) return e2eRefused as ServiceResult<AMPRouteResponse>

    const recipientAgentName = localAgent.name || localAgent.alias || recipientName
    // A person's message carries operator authority only for agents they manage; to any other agent it is data
    const operator = !!personSender && localAgent.humanManager === personSender
    if (personSender) verification.operator = operator

    // A remote agent, or an assistant that pulls from the relay (deliversBySpec), never gets this host's inbox
    if (isRemoteAgent(localAgent) || deliversBySpec(localAgent)) {
      // Never more than deliver() gets: a person's key only with operator authority, a forwarded key only once verified
      const keyHex = senderKeyPair?.publicHex || (operator ? personKeyHex : '')
        || (!personSender && verification.state === 'verified' ? c.checkKeyHex : '') || ''
      return deliverToPuller(localAgent, envelope, body.payload, keyHex, { verification, operator },
        { senderName, senderHost: senderAgent?.hostId || forwardedFrom || 'unknown' }, rateLimitHeaders)
    }

    try {
      await deliverLocally({
        envelope, payload: body.payload, localAgent, recipientAgentName,
        senderAgent, senderName, forwardedFrom, senderPublicKeyHex: senderKeyPair?.publicHex || (operator ? personKeyHex : undefined), body, verification
      })

      return {
        data: { id: messageId, status: 'delivered', method: 'local', delivered_at: now } as AMPRouteResponse,
        status: 200,
        headers: rateLimitHeaders
      }

    } catch (error) {
      console.error('[AMP Route] Local delivery failed:', error)
      queueMessage(localAgent.id, envelope, body.payload, senderKeyPair?.publicHex || '')
      return {
        data: {
          id: messageId, status: 'queued', method: 'relay', queued_at: now,
          error: 'Direct delivery failed, queued for relay'
        } as AMPRouteResponse,
        status: 200,
        headers: rateLimitHeaders
      }
    }

  } catch (error) {
    // Every relay caller here (unknown host, failed forward, agent not on this host, remote agent): a full queue is 503
    const full = queueFullRefusal(error)
    if (full) return full
    console.error('[AMP Route] Delivery error:', error)
    return {
      data: { error: 'internal_error', message: error instanceof Error ? error.message : 'Internal server error' },
      status: 500
    }
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/messages/pending
// ---------------------------------------------------------------------------

export function listPendingMessages(
  authHeader: string | null,
  limit?: number
): ServiceResult<AMPPendingMessagesResponse> {
  // Lazy cleanup of expired relay messages
  lazyCleanup()

  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  const effectiveLimit = limit ? Math.min(limit, 100) : 10
  const result = getPendingMessages(auth.agentId!, effectiveLimit)

  return {
    data: result,
    status: 200,
    headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' }
  }
}

// ---------------------------------------------------------------------------
// DELETE /api/v1/messages/pending?id=<messageId>
// ---------------------------------------------------------------------------

export function acknowledgePendingMessage(
  authHeader: string | null,
  messageId: string | null
): ServiceResult<{ acknowledged: boolean }> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  if (!messageId) {
    return {
      data: { error: 'missing_field', message: 'Message ID required (use DELETE /pending/:id or DELETE /pending?id=<messageId>)', field: 'id' },
      status: 400
    }
  }

  const acknowledged = acknowledgeMessage(auth.agentId!, messageId)

  if (!acknowledged) {
    return {
      data: { error: 'not_found', message: `Message ${messageId} not found in pending queue` },
      status: 404
    }
  }

  return { data: { acknowledged: true }, status: 200 }
}

// ---------------------------------------------------------------------------
// POST /api/v1/messages/pending (batch ack)
// ---------------------------------------------------------------------------

export function batchAcknowledgeMessages(
  authHeader: string | null,
  ids: string[] | undefined
): ServiceResult<{ acknowledged: number }> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    return {
      data: { error: 'missing_field', message: 'ids array required', field: 'ids' },
      status: 400
    }
  }

  if (ids.length > 100) {
    return {
      data: { error: 'invalid_request', message: 'Maximum 100 messages per batch' },
      status: 400
    }
  }

  const acknowledged = acknowledgeMessages(auth.agentId!, ids)

  return { data: { acknowledged }, status: 200 }
}

// ---------------------------------------------------------------------------
// POST /api/v1/messages/:id/read
// ---------------------------------------------------------------------------

export async function sendReadReceipt(
  authHeader: string | null,
  messageId: string,
  originalSender?: string
): Promise<ServiceResult<any>> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  // Build read receipt envelope
  const receiptEnvelope: AMPEnvelope = {
    version: 'amp/0.1',
    id: `receipt_read_${messageId}_${Date.now()}`,
    from: auth.address!,
    to: originalSender || '',
    subject: `Read: ${messageId}`,
    priority: 'low',
    timestamp: new Date().toISOString(),
    signature: '',
    thread_id: messageId,
    in_reply_to: messageId,
  }

  const receiptPayload: AMPPayload = {
    type: 'ack',
    message: `Message ${messageId} has been read`,
    context: {
      receipt_type: 'read',
      original_message_id: messageId,
      read_at: new Date().toISOString(),
      reader: auth.address,
    },
  }

  // Attempt WebSocket delivery to original sender
  let delivered = false
  if (originalSender) {
    delivered = deliverViaWebSocket(originalSender, receiptEnvelope, receiptPayload)
  }

  return {
    data: {
      receipt_sent: delivered,
      message_id: messageId,
      delivered_via: delivered ? 'websocket' : 'none',
      read_at: new Date().toISOString(),
    },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/agents
// ---------------------------------------------------------------------------

export function listAMPAgents(
  authHeader: string | null,
  search?: string | null
): ServiceResult<any> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  let agents = getAMPRegisteredAgents().filter((a: any) => a.registrationStatus !== 'pending')

  // Filter to same tenant
  if (auth.tenantId) {
    agents = agents.filter((a: any) =>
      (a.metadata?.amp?.tenant as string) === auth.tenantId
    )
  }

  // Apply search filter
  if (search) {
    const searchLower = search.toLowerCase()
    agents = agents.filter((a: any) =>
      (a.name?.toLowerCase().includes(searchLower)) ||
      (a.alias?.toLowerCase().includes(searchLower)) ||
      (a.label?.toLowerCase().includes(searchLower)) ||
      ((a.metadata?.amp?.address as string)?.toLowerCase().includes(searchLower))
    )
  }

  const agentList = agents.map((a: any) => ({
    address: (a.metadata?.amp?.address as string) || `${a.name}@unknown`,
    alias: a.alias || a.label,
    online: isOnline(a),
  }))

  return {
    data: { agents: agentList, total: agentList.length },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/agents/me
// ---------------------------------------------------------------------------

export function getAgentSelf(authHeader: string | null): ServiceResult<any> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  const agent = getAgent(auth.agentId!)
  if (!agent) {
    return {
      data: { error: 'not_found', message: 'Agent not found' },
      status: 404
    }
  }

  const keyPair = loadKeyPair(auth.agentId!)

  return {
    data: {
      address: auth.address,
      alias: agent.alias || agent.label,
      delivery: agent.metadata?.amp?.delivery || {},
      fingerprint: keyPair?.fingerprint || agent.metadata?.amp?.fingerprint || null,
      registered_at: agent.metadata?.amp?.registeredAt || agent.createdAt,
      last_seen_at: agent.lastActive || null,
      ...e2eFor(agent, keyPair?.publicPem),
    },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/agents/me/card
// ---------------------------------------------------------------------------

export function getAgentCard(authHeader: string | null): ServiceResult<any> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  const agent = getAgent(auth.agentId!)
  if (!agent) {
    return {
      data: { error: 'not_found', message: 'Agent not found' },
      status: 404
    }
  }

  const keyPair = loadKeyPair(auth.agentId!)
  if (!keyPair) {
    return {
      data: { error: 'not_found', message: 'Agent keypair not found' },
      status: 404
    }
  }

  const address = auth.address || `${agent.name}@${getAMPProviderDomain(getOrganization() || undefined)}`
  const signedAt = new Date().toISOString()

  // Build the card. `did` is the canonical self-certifying id (derived from the
  // public key); address/fingerprint remain for compatibility.
  const card: Record<string, unknown> = {
    did: deriveDidKey(keyPair.publicHex),
    address,
    name: agent.name,
    alias: agent.alias || agent.label || null,
    public_key: keyPair.publicPem,
    key_algorithm: 'Ed25519',
    fingerprint: keyPair.fingerprint,
    provider: getAMPProviderDomain(getOrganization() || undefined),
    signed_at: signedAt,
  }
  // AMP 14.3.3: the card may carry the keys and the policy
  const { capabilities: e2eCaps, ...e2e } = e2eFor(agent, keyPair.publicPem)
  Object.assign(card, { capabilities: ['messaging', 'read_receipts', ...e2eCaps] }, e2e)

  // The server holds only the agent's PUBLIC key (private keys never leave the
  // agent — the core custody rule), so it cannot sign the card. Return it UNSIGNED
  // and provider-asserted over the authenticated channel; a cryptographically
  // signed card is generated client-side where the private key lives.
  if (keyPair.privatePem && keyPair.privatePem.trim()) {
    try {
      const signable = `${address}|${keyPair.publicPem}|${signedAt}`
      const privateKey = crypto.createPrivateKey(keyPair.privatePem)
      card.signature = crypto.sign(null, Buffer.from(signable), privateKey).toString('base64')
    } catch (err) {
      console.warn('[AMP] Agent card returned unsigned (signing failed):', err)
      card.signature = null
    }
  } else {
    card.signature = null
    card.provider_asserted = true   // authenticity relies on the authenticated channel, not a card signature
  }

  return { data: card, status: 200 }
}

// ---------------------------------------------------------------------------
// PATCH /api/v1/agents/me
// ---------------------------------------------------------------------------

export async function updateAgentSelf(
  authHeader: string | null,
  body: { alias?: string; delivery?: Record<string, unknown>; metadata?: Record<string, unknown>; encryption_keys?: unknown; encryption_key_revocations?: unknown; encryption_policy?: unknown }
): Promise<ServiceResult<any>> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  const agent = getAgent(auth.agentId!)
  if (!agent) {
    return {
      data: { error: 'not_found', message: 'Agent not found' },
      status: 404
    }
  }

  // AMP 14.3.3: checked against the agent's identity key before anything changes
  const e2e = acceptE2EUpload(body, loadKeyPair(auth.agentId!)?.publicPem, storedE2EOf(agent))
  if (!e2e.ok) return e2e.refusal
  const e2eChanged = e2e.value !== storedE2EOf(agent)

  // Update allowed fields
  const updates: Record<string, unknown> = {}
  if (body.alias !== undefined) {
    updates.label = body.alias
  }

  // Merge delivery and metadata into agent's amp metadata
  if (body.delivery !== undefined || body.metadata !== undefined || e2eChanged) {
    const existingAmpMeta = (agent.metadata?.amp || {}) as Record<string, unknown>
    if (body.delivery !== undefined) {
      existingAmpMeta.delivery = { ...(existingAmpMeta.delivery as Record<string, unknown> || {}), ...body.delivery }
    }
    if (e2eChanged) existingAmpMeta.e2e = e2e.value
    updates.metadata = {
      ...agent.metadata,
      amp: existingAmpMeta,
      // kind is set only at registration: metadata.kind would turn an agent into an assistant (deliversBySpec)
      ...(({ kind: _kind, ...rest }) => rest)(withoutAmp(body.metadata) || {})
    }
  }

  if (Object.keys(updates).length > 0) {
    updateAgent(auth.agentId!, updates as any)
  }

  return {
    data: { updated: true, address: auth.address },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// DELETE /api/v1/agents/me
// ---------------------------------------------------------------------------

export async function deleteAgentSelf(authHeader: string | null): Promise<ServiceResult<any>> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  // Its operator can restore it for 30 days; the agent cannot delete itself for good (AMP 22.5.5)
  const self = getAgent(auth.agentId!)
  const deleted = deleteAgent(auth.agentId!)
  if (deleted && self) await (await import('@/services/agents-core-service')).endAgentCredentials(self)
  if (!deleted) {
    return {
      data: { error: 'not_found', message: 'Agent not found' },
      status: 404
    }
  }

  return {
    data: {
      deregistered: true,
      address: auth.address,
      deregistered_at: new Date().toISOString(),
    },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// GET /api/v1/agents/resolve/:address
// ---------------------------------------------------------------------------

/**
 * Resolution for the API: an agent of this host answers here; one that lives on another host of this mesh is
 * answered by that host (the same provider, so its keys and `internal` hold, AMP 06a / 14.9.2). A request another
 * mesh host forwards (it passed the gate and names a configured host) is answered for this host's agents only.
 */
export async function resolveAgentAddressInMesh(
  authHeader: string | null,
  address: string,
  forwardedFrom: string | null = null,
  meshOk = false,
): Promise<ServiceResult<AMPAgentResolveResponse>> {
  const fwdHost = meshOk && forwardedFrom ? getHostById(forwardedFrom) : null
  const fromHost = !!fwdHost && fwdHost.enabled !== false && !authenticateRequest(authHeader).authenticated
  const local = resolveAgentAddress(authHeader, address, { fromHost })
  if (local.status !== 404 || fromHost) return local
  try {
    const name = decodeURIComponent(address).split('@')[0].toLowerCase()
    const found = await checkMeshAgentExists(name, MESH_DISCOVERY_TIMEOUT_MS)
    const host = found.exists && found.host && !isSelf(found.host) ? getHostById(found.host) : null
    if (!host) return local
    const r = await fetch(`${host.url}/api/v1/agents/resolve/${encodeURIComponent(decodeURIComponent(address))}`, {
      headers: { ...hostAuthHeaders(host), 'X-Forwarded-From': getSelfHostId() },
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    })
    if (!r.ok) return local
    const data = await r.json() as AMPAgentResolveResponse
    if (!data || typeof data.address !== 'string') return local
    // Same provider (one mesh): `internal` only as the host that serves the address says it (14.9.2 check 4)
    const { internal, ...rest } = data
    return { data: { ...rest, ...(internal === true ? { internal: true } : {}) } as AMPAgentResolveResponse, status: 200 }
  } catch {
    return local
  }
}

export function resolveAgentAddress(
  authHeader: string | null,
  address: string,
  /** Another host of this mesh asks (resolveAgentAddressInMesh checked it): it may resolve without an agent key */
  opts: { fromHost?: boolean } = {}
): ServiceResult<AMPAgentResolveResponse> {
  const auth = opts.fromHost ? { authenticated: true } as ReturnType<typeof authenticateRequest> : authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  const decodedAddress = decodeURIComponent(address)

  // The address names the agent: any of the addresses it has, in any tenant.
  // Falling back to the first name keeps older callers that pass a bare name working.
  const organization = getOrganization() || undefined
  const atIndex = decodedAddress.indexOf('@')
  const agentName = atIndex >= 0 ? decodedAddress.substring(0, atIndex) : decodedAddress
  const agent: any = (atIndex >= 0 ? findAgentByAddress(loadAgents() as any[], decodedAddress, organization) : undefined)
    || getAgentByNameAnyHost(agentName)

  if (!agent || agent.registrationStatus === 'pending') {
    return {
      data: { error: 'not_found', message: `Agent not found: ${decodedAddress}` },
      status: 404
    }
  }

  // The key held here belongs to the local identity only. For an address the agent
  // has at another provider (its Crabmail address), the key is that provider's
  // business: answering with the local key would present the wrong key for it.
  const localAddress = ((agent.metadata?.amp?.address as string)
    || (agent.name ? buildAMPAddress(agent.name, organization) : '')).toLowerCase()
  // Mesh callers also spell the tenant as a host id (name@mini-lola.aimaestro.local):
  // anything under our own provider domain is the local identity.
  const isLocalIdentity = atIndex < 0 || !localAddress || decodedAddress.toLowerCase() === localAddress
    || decodedAddress.toLowerCase().endsWith('.aimaestro.local')
  const keyPair = isLocalIdentity ? loadKeyPair(agent.id) : null
  const ampAddress = isLocalIdentity ? ((agent.metadata?.amp?.address as string) || decodedAddress) : decodedAddress
  const registration = isLocalIdentity ? null
    : loadAllRegistrations(agent.id).find(r => r.address?.toLowerCase() === decodedAddress.toLowerCase())

  return {
    data: {
      address: ampAddress,
      alias: agent.alias || agent.label,
      public_key: keyPair?.publicPem || '',
      key_algorithm: 'Ed25519',
      fingerprint: keyPair?.fingerprint || registration?.fingerprint || (isLocalIdentity ? (agent.metadata?.amp?.fingerprint as string) : '') || '',
      did: isLocalIdentity ? (deriveDidKey(keyPair?.publicHex) || (agent.metadata?.amp?.did as string) || null) : null,
      online: isOnline(agent),
      // AMP 14.3.3: its keys and policy, and `internal` (14.9.2): this provider serves the address itself. One
      // AI Maestro instance has one organization (getOrganization), so its tenants are never of different operators.
      // An address the agent has at another provider is that provider's to answer.
      ...(isLocalIdentity ? { ...e2eFor(agent, keyPair?.publicPem), internal: true } : {}),
    } as AMPAgentResolveResponse,
    status: 200
  }
}

// ---------------------------------------------------------------------------
// DELETE /api/v1/auth/revoke-key
// ---------------------------------------------------------------------------

export function revokeKey(authHeader: string | null): ServiceResult<any> {
  const apiKey = extractApiKeyFromHeader(authHeader)

  if (!apiKey) {
    return {
      data: { error: 'unauthorized', message: 'Missing or invalid Authorization header' },
      status: 401
    }
  }

  const revoked = revokeApiKey(apiKey)

  if (!revoked) {
    return {
      data: { error: 'not_found', message: 'API key not found' },
      status: 404
    }
  }

  return {
    data: { revoked: true, revoked_at: new Date().toISOString() },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/rotate-key
// ---------------------------------------------------------------------------

export function rotateKey(authHeader: string | null): ServiceResult<AMPKeyRotationResponse> {
  const apiKey = extractApiKeyFromHeader(authHeader)

  if (!apiKey) {
    return {
      data: { error: 'unauthorized', message: 'Missing or invalid Authorization header' },
      status: 401
    }
  }

  const result = rotateApiKey(apiKey)

  if (!result) {
    return {
      data: { error: 'unauthorized', message: 'Invalid or expired API key' },
      status: 401
    }
  }

  return {
    data: result as AMPKeyRotationResponse,
    status: 200
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/auth/rotate-keys
// ---------------------------------------------------------------------------

export async function rotateKeypair(body: AMPKeypairRotationRequest | null, authHeader: string | null): Promise<ServiceResult<any>> {
  const auth = authenticateRequest(authHeader)

  if (!auth.authenticated) {
    return {
      data: { error: auth.error || 'unauthorized', message: auth.message || 'Authentication required' },
      status: 401
    }
  }

  const agent = getAgent(auth.agentId!)
  if (!agent) {
    return {
      data: { error: 'not_found', message: 'Agent not found' },
      status: 404
    }
  }

  let newKeyPair: { publicPem: string; privatePem: string; publicHex: string; fingerprint: string }

  if (body && body.new_public_key && body.proof) {
    // ── Proof-of-possession rotation ──────────────────────────────────────
    if (body.key_algorithm && body.key_algorithm !== 'Ed25519') {
      return {
        data: { error: 'invalid_field', message: 'key_algorithm must be Ed25519', field: 'key_algorithm' },
        status: 400
      }
    }

    const newPublicKeyHex = extractPublicKeyHex(body.new_public_key)
    if (!newPublicKeyHex) {
      return {
        data: { error: 'invalid_field', message: 'Invalid new_public_key format. Must be PEM-encoded Ed25519 public key.', field: 'new_public_key' },
        status: 400
      }
    }

    // Load old keypair to verify proof
    const oldKeyPair = loadKeyPair(auth.agentId!)
    if (!oldKeyPair) {
      return {
        data: { error: 'not_found', message: 'Existing keypair not found for agent' },
        status: 404
      }
    }

    // Verify proof: new_public_key_hex signed with old private key
    const proofValid = verifySignature(newPublicKeyHex, body.proof, oldKeyPair.publicHex)
    if (!proofValid) {
      return {
        data: { error: 'invalid_signature', message: 'Proof-of-possession verification failed. The proof must be the new public key hex signed with the old private key.' },
        status: 401
      }
    }

    const fingerprint = calculateFingerprint(newPublicKeyHex)
    newKeyPair = {
      publicPem: body.new_public_key,
      privatePem: '',  // Agent holds its own private key — server does not store it
      publicHex: newPublicKeyHex,
      fingerprint,
    }
  } else if (body && (body.new_public_key || body.proof)) {
    // Partial body — both fields required
    const missing = !body.new_public_key ? 'new_public_key' : 'proof'
    return {
      data: { error: 'missing_field', message: `Both new_public_key and proof are required for proof-of-possession rotation`, field: missing },
      status: 400
    }
  } else {
    // ── Legacy: server-side key generation (backward compat) ──────────────
    newKeyPair = await generateKeyPair()
  }

  saveKeyPair(auth.agentId!, newKeyPair)

  // Update agent metadata with new fingerprint
  const existingAmpMeta = (agent.metadata?.amp || {}) as Record<string, unknown>
  const oldFp = (existingAmpMeta.fingerprint as string) || ''   // capture BEFORE overwrite (for revocation)
  existingAmpMeta.fingerprint = newKeyPair.fingerprint
  updateAgent(auth.agentId!, {
    metadata: {
      ...agent.metadata,
      amp: existingAmpMeta,
    }
  } as any)

  // Keep the Identity Conflict Detection ledger in sync so this AUTHORIZED
  // rotation (the old key signed the new one — verified above) is not later
  // flagged as a key-swap. Without this, conflict detection would refuse the
  // rotated agent's next message (the footgun this closes).
  const rotatedAddress = (auth.address as string) || (existingAmpMeta.address as string)
  const rotNow = new Date().toISOString()
  if (rotatedAddress) {
    try { rotateKnownKey(rotatedAddress, newKeyPair.fingerprint, rotNow) } catch { /* best-effort */ }
  }
  // Revoke the superseded key (AMP 07-security §Key Revocation): the old fingerprint
  // is added to the revocation list so messages signed with it are rejected.
  if (oldFp && oldFp !== newKeyPair.fingerprint) {
    try { revokeFingerprint(oldFp, rotatedAddress || '', 'key_rotation', newKeyPair.fingerprint, rotNow) } catch { /* best-effort */ }
  }

  return {
    data: {
      rotated: true,
      address: auth.address,
      fingerprint: newKeyPair.fingerprint,
      public_key: newKeyPair.publicPem,
      key_algorithm: 'Ed25519',
    },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/federation/deliver
// ---------------------------------------------------------------------------

/** Every refusal (401/403) is recorded (B006). */
export async function deliverFederated(
  providerName: string | null,
  body: { envelope: AMPEnvelope; payload: AMPPayload; sender_public_key?: string },
  auth: { signature: string | null; timestamp: string | null; rawBody: string; fetchDoc?: FetchProviderDocument } = { signature: null, timestamp: null, rawBody: '' }
): Promise<ServiceResult<any>> {
  const result = await deliverFederatedUnrecorded(providerName, body, auth)
  if (result.status === 401 || result.status === 403) {
    const d = result.data as { error?: string; message?: string; details?: { fingerprint?: string } } | undefined
    recordAmpRefusal({ endpoint: 'federation', status: result.status, reason: d?.error || 'unknown', message: d?.message, from: body?.envelope?.from, to: body?.envelope?.to, via: providerName || undefined, fingerprint: d?.details?.fingerprint })
  }
  // AMP 06 Response: the sending provider reads `accepted` to know whether to try again
  const accepted = result.status >= 200 && result.status < 300
  return { ...result, data: { accepted, ...(accepted ? { delivered: result.data?.status === 'delivered' } : {}), ...result.data } }
}

async function deliverFederatedUnrecorded(
  providerName: string | null,
  body: { envelope: AMPEnvelope; payload: AMPPayload; sender_public_key?: string; options?: { internal_only?: boolean } },
  auth: { signature: string | null; timestamp: string | null; rawBody: string; fetchDoc?: FetchProviderDocument } = { signature: null, timestamp: null, rawBody: '' }
): Promise<ServiceResult<any>> {
  try {
    // ── Provider Identity ───────────────────────────────────────────────
    if (!providerName) {
      return {
        data: { error: 'missing_header', message: 'X-AMP-Provider header is required' },
        status: 400
      }
    }

    // ── Rate Limiting (per-provider) ─────────────────────────────────────
    const rateLimit = checkFederationRateLimit(providerName)
    if (!rateLimit.allowed) {
      return {
        data: { error: 'rate_limited', message: 'Federation rate limit exceeded' },
        status: 429,
        headers: { 'Retry-After': '60' }
      }
    }

    // ── Provider Authentication (06-federation) ─────────────────────────
    // The forwarding provider must prove who it is. A header name alone proves
    // nothing, and this endpoint is the one outsiders will reach.
    const providerAuth = await verifyProviderRequest({
      provider: providerName,
      timestamp: auth.timestamp,
      signature: auth.signature,
      rawBody: auth.rawBody,
      fetchDoc: auth.fetchDoc,
    })
    if (!providerAuth.ok) {
      console.warn(`[Federation] REJECTED provider ${providerName}: ${providerAuth.message}`)
      if (providerAuth.retryAfter) {
        return {
          data: { error: providerAuth.error, message: providerAuth.message, retry_after: providerAuth.retryAfter },
          status: providerAuth.status,
          headers: { 'Retry-After': String(providerAuth.retryAfter) },
        }
      }
      return { data: { error: providerAuth.error, message: providerAuth.message }, status: providerAuth.status }
    }

    // ── Body Validation ────────────────────────────────────────────────
    const { envelope, payload } = body

    if (!envelope || !payload) {
      return {
        data: { error: 'invalid_request', message: 'envelope and payload are required' },
        status: 400
      }
    }

    // The id becomes a file name in the recipient's inbox: plain tokens only (B010).
    if (!isSafeMessageId(envelope.id)) {
      return {
        data: { error: 'invalid_field', message: 'envelope.id must be msg_<timestamp>_<letters and digits> (AMP 04)', field: 'envelope.id' },
        status: 400
      }
    }
    // AMP 04: in_reply_to and thread_id hold message ids, under the same rule
    for (const f of ['in_reply_to', 'thread_id'] as const) {
      if (envelope[f] != null && envelope[f] !== '' && !isSafeMessageId(envelope[f])) {
        return { data: { error: 'invalid_field', message: `envelope.${f} must be msg_<timestamp>_<letters and digits> (AMP 04)`, field: `envelope.${f}` }, status: 400 }
      }
    }
    if (typeof envelope.to !== 'string' || typeof envelope.from !== 'string') {
      return {
        data: { error: 'invalid_field', message: 'envelope.from and envelope.to must be strings', field: 'envelope' },
        status: 400
      }
    }

    // ── Replay Protection (AMP 06 Retried Deliver Requests): only an accepted message is remembered ──
    const accept = () => acceptFederated(providerName, providerAuth.keys, body)
    // AMP 06 item 8: the sender's key under a new id is the same message when what the sender wrote is the same
    const key = envelope.idempotency_key
    if (key != null && (typeof key !== 'string' || key.length > 200)) return badIdempotencyKey('envelope.idempotency_key')
    const result = await acceptOnce(envelope, async () => {
      if (!key) return accept()
      const once = await sendOnce(`${providerName} ${envelope.from}`.toLowerCase(), key, signingString({ ...envelope, payload }), accept)
      return once === 'conflict' ? usedIdempotencyKey() : once
    })
    if (!('refused' in result)) return result
    return {
      data: { error: result.refused, message: `Not accepted: ${result.refused}`, ...(result.refused === 'invalid_field' ? { field: 'envelope.timestamp' } : {}) },
      status: result.refused === 'duplicate_message' ? 409 : 400
    }
  } catch (error) {
    const full = queueFullRefusal(error)
    if (full) return full
    console.error('[Federation] Error:', error)
    return {
      data: { error: 'internal_error', message: error instanceof Error ? error.message : 'Internal server error' },
      status: 500
    }
  }
}

/** Sender, recipient and hand-over, once the forwarding provider is authenticated. Throws when the hand-over fails. */
async function acceptFederated(
  providerName: string,
  providerKeys: string[],
  body: { envelope: AMPEnvelope; payload: AMPPayload; sender_public_key?: string; options?: { internal_only?: boolean } },
): Promise<ServiceResult<any>> {
  const { envelope, payload, sender_public_key } = body
  // ── Sender Verification (07-security) ───────────────────────────────
  // Mail from outside is always strict: the sender must belong to the
  // provider that forwarded it, and must have signed with the key the
  // provider vouches for. An unsigned or badly signed message is refused,
  // never delivered with a flag.
  if (!senderBelongsToProvider(envelope.from, providerName)) {
    console.warn(`[Federation] REJECTED — ${envelope.from} does not belong to provider ${providerName}`)
    return {
      data: { error: 'provider_mismatch', message: 'The sender address does not belong to the forwarding provider', details: { from: envelope.from, provider: providerName } },
      status: 403
    }
  }
  // A provider notice (07 "Provider Notices" rule 4) is checked with the forwarding provider's discovered key, the one
  // that just authenticated this request, and only when it names that provider; never with sender_public_key
  const notice = isProviderAddress(envelope.from)
  const fwdKeyHex = notice
    ? (providerKeys.find(k => checkProviderNotice({ from: envelope.from, to: envelope.to, subject: envelope.subject, priority: envelope.priority || 'normal', in_reply_to: envelope.in_reply_to || '', payload }, envelope.signature, k, providerName) === 'verified') ?? null)
    : typeof sender_public_key === 'string' ? publicHexFromPem(sender_public_key) : null
  if (!envelope.signature || !fwdKeyHex) {
    return {
      data: { error: 'signature_invalid', message: 'A signed message and the sender public key are required', details: { from: envelope.from } },
      status: 403
    }
  }
  const fwdFp = calculateFingerprint(fwdKeyHex)
  if (isRevoked(fwdFp)) {
    return { data: { error: 'key_revoked', message: 'Message signed with a revoked key', details: { fingerprint: fwdFp } }, status: 403 }
  }
  const fwdConflict = checkKnownKey(envelope.from, fwdFp)
  if (fwdConflict.status === 'conflict') {
    return {
      data: {
        error: 'key_conflict',
        message: `Sender ${envelope.from} public key changed from its known fingerprint`,
        details: { address: envelope.from, knownFingerprint: fwdConflict.knownFingerprint, presentedFingerprint: fwdFp }
      },
      status: 409
    }
  }
  const fwdFields = {
    from: envelope.from,
    to: envelope.to,
    subject: envelope.subject,
    priority: envelope.priority || 'normal',
    in_reply_to: envelope.in_reply_to || '',
    payload,
  }
  const fwdCheck = checkSignature(fwdFields, envelope.signature, fwdKeyHex)
  if (fwdCheck !== 'verified') {
    console.warn(`[Federation] REJECTED — invalid signature from ${envelope.from}`)
    return {
      data: { error: 'signature_invalid', message: 'Message signature failed verification', details: { from: envelope.from } },
      status: 403
    }
  }
  recordKnownKey(envelope.from, fwdFp, new Date().toISOString())
  const verification: VerificationRecord = buildVerification({
    check: fwdCheck,
    sameTenant: sameTenantAddress(envelope.from, envelope.to),
    method: 'federation',
    fields: fwdFields,
    publicHex: fwdKeyHex,
  })

  // ── Recipient Resolution ────────────────────────────────────────────
  const recipientName = envelope.to.split('@')[0]
  const resolved = resolveAgentIdentifier(recipientName)
  const localAgent = resolved?.agentId ? getAgent(resolved.agentId) : null

  // The agent must actually have the address the mail is for. Matching the first
  // name alone would deliver mail for sebastian@othertenant to our sebastian.
  if (localAgent && (localAgent.registrationStatus === 'pending' || !agentHasAddress(localAgent, envelope.to, getOrganization() || undefined))) {
    console.warn(`[Federation] REJECTED — ${localAgent.name || recipientName} has no address ${envelope.to}`)
    return {
      data: { error: 'recipient_not_found', message: `No agent here has the address '${envelope.to}'` },
      status: 404
    }
  }

  if (!localAgent) {
    if (resolved?.agentId) {
      queueMessage(resolved.agentId, envelope, payload, sender_public_key || '')
      return {
        data: {
          id: envelope.id,
          status: 'queued',
          method: 'relay',
          queued_at: new Date().toISOString(),
        },
        status: 200
      }
    }
    return {
      data: { error: 'recipient_not_found', message: `Recipient '${recipientName}' not found on any host` },
      status: 404
    }
  }

  return await intakeExternalMessage({
    envelope, payload, agent: localAgent, providerName, verification, senderPublicKeyHex: fwdKeyHex, notice,
    internalOnly: body.options?.internal_only,
  })
}

/**
 * The intake every outside path shares once the sender's key is settled and the recipient is found (F169,
 * docs/design/full-host-external-pull.md 4.2): who the sender is for clients, this host's policy (F042), the E2E
 * checks (AMP 14), then deliver() with its wake paths. Federation calls it after the provider's signature and the
 * sender's; the host's pull of an agent's outside registrations calls it with the key it resolved itself.
 */
async function intakeExternalMessage(input: {
  envelope: AMPEnvelope
  payload: AMPPayload
  /** The recipient: a registry agent of this host */
  agent: Agent
  /** The provider the message came through: for the policy's sender party and the notification's host */
  providerName: string
  verification: VerificationRecord
  /** The sender's key, only when this host checked the signature against it */
  senderPublicKeyHex?: string
  /** A provider notice (AMP 07), checked with the provider's own key */
  notice: boolean
  internalOnly?: boolean
  /** The sender as a policy party, when the caller derived it (the pull, F164 4.3 step 3); else from providerName */
  fromParty?: PolicyParty
  /** For deliver(): the pull writes without a wake, and stores how the message came in */
  wake?: boolean
  stored?: { deliveryMethod: 'fetch'; fetchedFrom: string; providerSecurity?: Record<string, unknown> }
}): Promise<ServiceResult<any>> {
  const { envelope, payload, agent: localAgent, providerName, verification, senderPublicKeyHex, notice, internalOnly } = input
  const recipientName = envelope.to.split('@')[0]
  // Who it is from, for clients: a saved contact, or an outsider they can offer to add or block.
  // One of our own agents at its Crabmail address is neither.
  const contact = findContactByAddress(envelope.from)
  if (contact) Object.assign(verification, { sender_kind: 'contact', contact_id: contact.id })
  else if (!findAgentByAddress(loadAgents() as any[], envelope.from, getOrganization() || undefined)) verification.sender_kind = 'unknown_outside'

  // F042: an outside sender, named by its address and its provider
  const refused = policyRefusal(input.fromParty || resolveParty(envelope.from, providerName || undefined), agentParty(localAgent), envelope.from)
  if (refused) return refused

  // AMP 14.9.2: this provider lists no internal_providers, so nothing from another provider is internal
  if (internalOnly) {
    return { data: { error: 'recipient_not_internal', message: 'This provider has no internal partners: mail from another provider is external' }, status: 422 }
  }
  if (isEncryptedPayload(payload)) {
    const bad = encryptedShapeRefusal({ from: envelope.from, to: envelope.to, subject: envelope.subject, in_reply_to: envelope.in_reply_to, payload })
    if (bad) return bad
  }
  const e2eRefused = recipientE2ERefusal(payload, localAgent, 'external', notice)
  if (e2eRefused) return e2eRefused

  // A remote agent, or an assistant that pulls from the relay (as in the route's local branch)
  if (isRemoteAgent(localAgent) || deliversBySpec(localAgent)) {
    return deliverToPuller(localAgent, envelope, payload, senderPublicKeyHex || '', { verification, operator: false },
      { senderName: envelope.from.split('@')[0], senderHost: providerName })
  }

  // ── Local Delivery ──────────────────────────────────────────────────
  const localResult = await deliver({
    envelope,
    payload,
    recipientAgentName: localAgent.name || recipientName,
    senderPublicKeyHex,
    verification,
    senderName: envelope.from.split('@')[0],
    senderHost: providerName,
    recipientAgentId: localAgent.id,
    subject: envelope.subject,
    priority: envelope.priority,
    messageType: payload.type,
    ...(input.wake === false ? { wake: false } : {}),
    ...(input.stored ? { stored: input.stored } : {}),
  })

  // A failed inbox write is not a delivery. Reporting 200 'delivered' here is
  // how a message to a recipient with no identity directory produced a
  // success line and an id while going nowhere.
  if (!localResult.delivered) {
    console.error(
      `[AMP] Local delivery FAILED for ${localAgent.name || recipientName}: ${localResult.error || 'unknown'}`
    )
    return {
      data: {
        error: 'delivery_failed',
        message: `Could not deliver to '${recipientName}': ${localResult.error || 'inbox write failed'}`,
      },
      status: 502,
    }
  }

  return {
    data: {
      id: envelope.id,
      status: 'delivered',
      method: 'local',
      delivered_at: new Date().toISOString(),
      // Already in the inbox: kept as it was, not announced again (F169); no wake ran, so nothing to call verified
      ...(localResult.existed ? { existed: true } : { verified: localResult.verified ?? false }),
      // A pull cycle wakes once at its end with this text (content security applied)
      ...(localResult.injectBody !== undefined ? { injectBody: localResult.injectBody } : {}),
    },
    status: 200
  }
}

// ---------------------------------------------------------------------------
// F169: a message this host pulled from an outside provider for one of its agents
// ---------------------------------------------------------------------------

export type PullOutcome = 'written' | 'present' | 'refused' | 'retry'

export interface PulledIntakeResult {
  outcome: PullOutcome
  /** refused: the error code (recorded with recordAmpRefusal by the caller) */
  reason?: string
  /** retry for a reason of the host or the agent, not of this message: not counted toward the retry limit */
  hold?: boolean
  message?: string
  status?: number
  fingerprint?: string
  /** written: what the cycle's one wake needs */
  injectBody?: string
}

/**
 * The provider part of an address after its tenant label, as amp-fetch.sh splits it (bob@contractor.provider.example
 * -> provider.example); '' when there is none.
 */
function providerAfterTenant(address: string): string {
  const after = (address.split('@')[1] || '').toLowerCase()
  const dot = after.indexOf('.')
  return dot > 0 ? after.slice(dot + 1) : ''
}

/**
 * 4.2 step 5: the registration's provider relayed mail from its own users, and vouches for them. The sender's domain
 * must be that provider (or under it), and so must the registration's apiUrl host; never a bare TLD.
 */
export function vouchedByProvider(from: string, provider: string, base: string): boolean {
  const p = provider.toLowerCase()
  let apiHost = ''
  try { apiHost = new URL(base).hostname.toLowerCase() } catch { return false }
  return p.includes('.') && senderBelongsToProvider(from, p) && (apiHost === p || apiHost.endsWith(`.${p}`))
}

/** F164 4.3 step 3: the sender's provider for the policy; never one that names this host (a forged local sender) */
function pulledSenderParty(from: string, provider: string): PolicyParty {
  const derived = senderBelongsToProvider(from, provider) ? provider.toLowerCase() : providerAfterTenant(from)
  if (derived && !isSelf(derived) && !/(^|\.)aimaestro\.local$/.test(derived)) return resolveParty(from, derived)
  return { kind: 'agent', name: from.split('@')[0] }
}

/**
 * docs/design/full-host-external-pull.md 4.2: one pending entry from the agent's registration `reg`. The recipient is
 * always `agent` (never resolved from `to`), `to` must be that registration's address, no replay ledger, the sender's
 * key from the agent's pins or the sender's provider, and then the federation intake with no wake. The caller has
 * already answered `present` for an id in the inbox or the ledger, and keeps refused messages in refused/.
 */
export async function intakePulledMessage(
  agent: Agent,
  reg: PullRegistration,
  entry: unknown,
  opts: { ampDir: string; regs: PullRegistration[]; fetchImpl?: typeof fetch }
): Promise<PulledIntakeResult> {
  const refuse = (reason: string, message: string, status = 403, fingerprint?: string): PulledIntakeResult => ({ outcome: 'refused', reason, message, status, ...(fingerprint ? { fingerprint } : {}) })
  const m = entry as { envelope?: AMPEnvelope; payload?: AMPPayload; security?: unknown; local?: { security?: unknown } } | null
  const envelope = m && typeof m === 'object' ? m.envelope : undefined
  let payload = m && typeof m === 'object' ? m.payload : undefined
  // 1. Shape
  if (!envelope || typeof envelope !== 'object' || !payload || typeof payload !== 'object') return refuse('invalid_request', 'envelope and payload are required', 400)
  if (!isSafeMessageId(envelope.id)) return refuse('invalid_field', 'envelope.id must be msg_<timestamp>_<letters and digits> (AMP 04)', 400)
  if (typeof envelope.to !== 'string' || typeof envelope.from !== 'string') return refuse('invalid_field', 'envelope.from and envelope.to must be strings', 400)
  // 2. This registration's mail only: another of the agent's addresses would let provider A hand in mail for provider B
  const toCurrent = envelope.to.toLowerCase() === String(reg.address || '').toLowerCase()
  if (!toCurrent && !reg.formerAddresses?.includes(envelope.to.toLowerCase())) {
    return refuse('wrong_recipient', `The message is for ${envelope.to}, not for this registration's address ${reg.address}`, 404)
  }
  if (agent.registrationStatus === 'pending') return { outcome: 'retry', reason: 'recipient_pending', hold: true }
  // A rules file that cannot be used, with fail-closed on: wait for it to be fixed, never refuse for good
  if (loadPolicy().failClosed) return { outcome: 'retry', reason: 'policy_unusable', hold: true }

  // 5. Signature (AMP 07). 4. No replay check: relay-queue mail has no freshness rule, and duplicates are per agent
  const fields = { from: envelope.from, to: envelope.to, subject: envelope.subject, priority: envelope.priority || 'normal', in_reply_to: envelope.in_reply_to || '', payload }
  // What the provider says it checked: kept and shown, never taken as this host's check
  const providerSecurity = [m!.security, m!.local?.security].find(v => v && typeof v === 'object' && !Array.isArray(v)) as Record<string, unknown> | undefined
  const providerTrust = providerSecurity?.trust ?? providerSecurity?.trust_level
  // The workspace may be a shared one, full of strangers: a colleague only when the provider says so too (AMP 03
  // Shared Tenants, rule 7; the same rule as amp-fetch.sh). Mail to a former address is always external (22.5.6)
  const sameTenant = toCurrent && sameTenantAddress(envelope.from, envelope.to) &&
    providerTrust === 'verified'
  const ownUser = vouchedByProvider(envelope.from, reg.provider, reg.base)
  const vouched = ownUser && providerTrust !== 'untrusted'
  let verification: VerificationRecord
  let checkedHex: string | undefined
  if (vouched) {
    // The registration's own provider took it from its own user and checked it then (as amp-fetch.sh trusts it).
    // The host checks nothing itself, so no key fingerprint and no pin
    verification = buildVerification({ check: 'verified', sameTenant, method: 'pull', fields })
  } else if (!envelope.signature) {
    verification = buildVerification({ check: 'unsigned', sameTenant, method: 'pull', fields })
  } else if (ownUser) {
    // Its own provider checked the signature, found it wrong and delivers it as untrusted: so do we
    verification = buildVerification({ check: 'bad', sameTenant, method: 'pull', fields })
  } else {
    const key = await senderKey(opts.ampDir, envelope.from, opts.regs, opts.fetchImpl)
    if (key.status === 'key_changed') {
      return refuse('key_conflict', `Sender ${envelope.from} was pinned to ${key.pinned}, and its provider now serves ${key.served}`, 409, key.served)
    }
    if (key.status === 'none') {
      // No key anywhere: delivered as untrusted and wrapped, as amp-fetch.sh does (a pulled message cannot be sent back)
      verification = buildVerification({ check: 'no_key', sameTenant, method: 'pull', fields })
    } else {
      if (isRevoked(key.fingerprint)) return refuse('key_revoked', 'Message signed with a revoked key', 403, key.fingerprint)
      const known = checkKnownKey(envelope.from, key.fingerprint)
      if (known.status === 'conflict') {
        return refuse('key_conflict', `Sender ${envelope.from} public key changed from its known fingerprint`, 409, key.fingerprint)
      }
      const signed = signedPayload(fields, envelope.signature, key.publicHex)
      if (!signed) return refuse('invalid_signature', 'Message signature failed verification', 403, key.fingerprint)
      payload = signed // stored as signed (AMP 07): the provider's wrapper comes off, ours goes on when it is shown
      checkedHex = key.publicHex
      verification = buildVerification({ check: 'verified', sameTenant, method: 'pull', fields: { ...fields, payload }, publicHex: key.publicHex })
      recordKnownKey(envelope.from, key.fingerprint, new Date().toISOString())
      if (key.status === 'resolved') await pinSender(opts.ampDir, envelope.from, key.publicHex)
    }
  }

  // 6-9. Policy, E2E, deliver() with no wake
  const r = await intakeExternalMessage({
    envelope, payload, agent, providerName: reg.provider, verification, senderPublicKeyHex: checkedHex,
    notice: vouched && isProviderAddress(envelope.from),
    fromParty: pulledSenderParty(envelope.from, reg.provider),
    wake: false,
    stored: { deliveryMethod: 'fetch', fetchedFrom: reg.provider, ...(providerSecurity ? { providerSecurity } : {}) },
  })
  const d = (r.data || {}) as { error?: string; message?: string; existed?: boolean; injectBody?: string; details?: { fingerprint?: string } }
  // Pushed or queued for an agent that pulls from the relay: kept, so acknowledged upstream, with no wake here
  if (r.status === 200 && (r.data as { method?: string })?.method !== 'local') return { outcome: 'present' }
  if (r.status === 200) return d.existed ? { outcome: 'present' } : { outcome: 'written', injectBody: d.injectBody ?? '' }
  if (r.status >= 400 && r.status < 500) return refuse(d.error || 'refused', d.message || `HTTP ${r.status}`, r.status, d.details?.fingerprint)
  return { outcome: 'retry', reason: d.error || `status ${r.status}`, message: d.message }
}
