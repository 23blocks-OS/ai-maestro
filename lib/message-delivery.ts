/**
 * Message Delivery - Single local delivery function
 *
 * Both the AMP route (/api/v1/route) and the web UI (/api/messages)
 * call deliver() for local delivery:
 *   1. Write to the recipient's AMP inbox (persistence, source of truth)
 *   2. Wake the agent via the wake chain (lib/wake-chain.ts) — streaming
 *      session, Claude Code channel, or the tmux pane — and CONFIRM it landed
 *
 * No route may report a delivery it cannot prove. See `verified` on
 * DeliveryResult: a push that merely left our process is not an arrival.
 *
 * No routing. No resolution. No sent write. No remote. No relay: an assistant that pulls from it
 * (deliversBySpec) gets pushBySpec here and the caller queues it.
 */

import { isMemberRequest, MEMBER_TEXT_REFUSED } from '@/lib/member-access.mjs'
import { recordWake } from '@/lib/wake-state'
import { createHmac } from 'crypto'
import { canonicalStringify } from '@/lib/amp-canonical-json'
import { writeInboxMessage } from '@/lib/amp-inbox-writer'
import { messageRef } from '@/lib/notification-service'
import { applyContentSecurity } from '@/lib/content-security'
import { deliverViaWebSocket, isAgentConnectedViaWS } from '@/lib/amp-websocket'
import { runWakeChain, describeWakeResult } from '@/lib/wake-chain'
import { enqueueWake } from '@/lib/wake-queue'
import { computeSessionName, cannotBeStarted, memberKind } from '@/types/agent'
import { getAgent } from '@/lib/agent-registry'
import { getKeysForAgent } from '@/lib/amp-auth'
import { isRemoteAgent } from '@/lib/remote-agent-client'
import { getRuntime } from '@/lib/agent-runtime'
import { hasStreamSession } from '@/lib/streaming-bridge.mjs'
import { senderAddressOf, senderLabel } from '@/lib/sender-label'
import type { AMPEnvelope, AMPPayload } from '@/lib/types/amp'
import type { WakeOutcome } from '@/lib/wake-chain'
import type { VerificationRecord } from '@/lib/amp-trust'

export interface DeliveryInput {
  envelope: AMPEnvelope
  payload: AMPPayload
  recipientAgentName: string
  senderPublicKeyHex?: string
  /** Result of the signature check, recorded in the stored message. */
  verification?: VerificationRecord
  /** How the server established the sender (lib/caller-identity.ts): stored as local.sender_via */
  senderVia?: string
  // Notification context
  senderName: string
  senderHost?: string
  recipientAgentId?: string
  subject: string
  priority?: string
  messageType?: string
  /**
   * false (F169, a pull cycle): write and fan out to the WebSocket only; no wake chain, no F073 start, no webhook.
   * The caller wakes once for the whole cycle.
   */
  wake?: boolean
  /** How the message came in, stored in `local` (F169: `fetch` from a provider, with its own security block) */
  stored?: { deliveryMethod: 'fetch'; fetchedFrom: string; providerSecurity?: Record<string, unknown> }
}

export interface DeliveryResult {
  delivered: boolean
  notified: boolean
  /**
   * True only when the wake was PROVEN to reach the agent: an acknowledged
   * channel, or the notification read back off the pane. `notified` without
   * `verified` means "sent, unconfirmed" — never treat it as proof.
   */
  verified?: boolean
  /** Which route proved it, when one did. */
  verifiedBy?: string
  /** A wake was queued for the agent's idle transition rather than sent now. */
  deferred?: boolean
  /** Every wake route tried, in order, with its outcome. */
  wakeAttempts?: WakeOutcome[]
  /** The message was already in the inbox: kept as it was, and not announced again (F169) */
  existed?: boolean
  /** With `wake: false`: the message text after content security (wrapped unless verified), for the caller's one wake */
  injectBody?: string
  error?: string
}

/**
 * Deliver a message locally: write inbox file + send tmux notification.
 */
export async function deliver(input: DeliveryInput): Promise<DeliveryResult> {
  const {
    envelope, payload, recipientAgentName, senderPublicKeyHex,
    senderName, senderHost, recipientAgentId,
    subject, priority, messageType, verification, senderVia, stored,
  } = input

  // A pending registration receives nothing, whichever route the message came in by
  const recipient = recipientAgentId ? getAgent(recipientAgentId) : null
  if (recipient?.registrationStatus === 'pending') {
    return { delivered: false, notified: false, error: 'The recipient is waiting for the owner to approve it' }
  }
  // A remote agent (another machine) reads its own inbox there: a file written here never reaches it.
  // Its messages go to the relay queue and it pulls them (GET /api/v1/messages/pending). Refused here as a
  // guard, so no path can report delivered for a message the agent cannot see.
  if (isRemoteAgent(recipient)) {
    return { delivered: false, notified: false, error: 'The recipient is a remote agent: queue the message for it to pull (relay), never deliver it here' }
  }

  // Every agent that gets this far runs on this computer
  if (isMemberRequest()) return { delivered: false, notified: false, error: MEMBER_TEXT_REFUSED }

  // The sender as the envelope signs it. Shown wherever the agent reads a sender,
  // so the pane notice, the wake text and the content wrapper all agree with it.
  const senderAddress = senderAddressOf(envelope.from)

  // 1a. Content security for what is PRESENTED to the agent (AMP 07 "Where wrapping applies"): the pane and
  // channel notice, the WebSocket and the webhook. The trust level is the one the route computed from the
  // signature and the tenant (07); a verified message from another host of this tenant is not wrapped. Callers
  // without a verification record (the dashboard send path) keep the old rule.
  const trust = verification?.trust ?? (senderPublicKeyHex ? 'verified' : 'untrusted')
  const encrypted = payload.type === 'encrypted'
  const { presented: securedEnvelopePayload, flags } = presentedPayload(payload, trust, senderName, senderHost, senderAddress)

  // 1b. Write to recipient's AMP per-agent inbox (always, for persistence)
  // Disk persistence is the source of truth for "delivered" — WebSocket is supplementary.
  // ALWAYS use UUID for directory resolution - never fall back to agent name
  if (!recipientAgentId) {
    console.error(`[Delivery] No recipientAgentId for ${recipientAgentName} - cannot write inbox`)
    return { delivered: false, notified: false, error: 'No recipient agent UUID' }
  }
  // The stored copy keeps the payload as signed (AMP 04 "Stored Message Format"), with the trust level and the
  // hash the signature was checked against, so the recipient can verify it again. Readers wrap it on display.
  // For an encrypted message the trust level is about the outer signature only: the client never copies it (14.6)
  const security = {
    trust_level: trust,
    ...(encrypted ? { e2e: { provider_scanned: false } } : { injection_flags: [...new Set(flags.map(f => f.category))] }),
    ...(verification?.state === 'verified' ? { payload_hash: verification.payload_sha256, verified_at: verification.checked_at } : {}),
  }
  const written = await writeInboxMessage(envelope, payload, recipientAgentName, senderPublicKeyHex, recipientAgentId, verification, security, senderVia || stored ? { senderVia, ...stored } : undefined)
  if (!written.path) {
    return { delivered: false, notified: false, error: 'Failed to write to AMP inbox' }
  }
  // Already there (the same message by another path, or a pull and a federation push of one message): the copy on
  // disk keeps its read state, and nothing announces it a second time (not even an assistant's webhook: the first
  // delivery of this file made that call; the sweeper and the poll cover a file that was never announced)
  if (written.existed) return { delivered: true, notified: false, existed: true }

  // 1c. WebSocket fan-out. NOT a wake route and deliberately outside the chain:
  // ws.send() carries no application-level ack, and these clients are dashboards
  // and AMP libraries rather than the agent's reasoning loop. Always fires.
  const recipientAddress = envelope.to
  if (isAgentConnectedViaWS(recipientAddress)) {
    const wsOk = deliverViaWebSocket(recipientAddress, envelope, securedEnvelopePayload, senderPublicKeyHex)
    if (wsOk) {
      console.log(`[Delivery] Also pushed ${envelope.id} via WebSocket to ${recipientAddress}`)
    }
  }

  if (input.wake === false) {
    return { delivered: true, notified: false, injectBody: (securedEnvelopePayload.message || '').toString() }
  }

  // An assistant has no pane or session: there is nothing to wake, and an unproven wake would retry for ever
  if (recipient && cannotBeStarted(recipient)) {
    pushToWebhook(recipient, envelope, securedEnvelopePayload, senderPublicKeyHex)
    return { delivered: true, notified: false }
  }

  // F073: an agent that asked for it is started when a message finds it asleep. The chain below then hands it the
  // message; the wake queue waits for the program to draw its input box before typing.
  if (recipient?.preferences?.wakeOnMessage) await wakeIfAsleep(recipient)

  // The wake text. Every route in the chain carries the same sender/subject/
  // body — the pane route re-wraps `injectBody` under its own header — so no
  // route hands the agent a bare "check your inbox" pointer it could ignore.
  const sender = senderLabel({ address: senderAddress, name: senderName, host: senderHost })
  const injectBody = (securedEnvelopePayload.message || '').toString().slice(0, 2000)
  //
  // "If it needs an answer", not an unconditional "reply": told to reply to
  // everything, two agents answer each other's acknowledgements, and each
  // reply wakes the other side for another paid turn.
  const injectText =
    `[AMP #${messageRef(envelope.id)}] New message from ${sender}${subject ? ` — "${subject}"` : ''}:\n` +
    `${injectBody}\n\n` +
    `(Reply with the agent-messaging skill if it needs an answer, then continue.)`

  // 2. Wake the agent. The chain tries each route in preference order and stops
  // at the first one that can PROVE arrival — see lib/wake-chain.ts for why an
  // unproven "sent" must not stop it. Every route is attempted in-process; the
  // chain itself is non-fatal, since the inbox write above already succeeded.
  const wake = await runWakeChain({
    agentId: recipientAgentId,
    agentName: recipientAgentName,
    injectText,
    injectBody,
    senderName,
    senderHost,
    senderAddress,
    subject,
    messageId: envelope.id,
    priority,
    messageType,
  })

  // The sweeper (lib/inbox-sweeper.ts) and the poll read this to avoid waking
  // for a message the routing push already handed to a wake route.
  // One the typing guard holds was not handed over: the wake queue records it when it goes out.
  if (!wake.held) recordWake(recipientAgentId, envelope.id)

  const notified = wake.notified
  const verified = wake.confirmed

  if (wake.confirmed) {
    console.log(
      `[Delivery] ${envelope.id} → ${recipientAgentName} confirmed via ${wake.confirmedBy} (${describeWakeResult(wake)})`
    )
  } else if (wake.deferred) {
    // The pane was mid-render, so the wake is queued for the idle transition
    // rather than typed into the churn. Not a loss — a delay — but not an
    // arrival either.
    console.log(
      `[Delivery] ${envelope.id} → ${recipientAgentName} deferred to idle (${describeWakeResult(wake)})`
    )
  } else if (wake.attempts.some((a) => a.adapter === 'pane' && a.pending === 'no-session')) {
    // The agent has no session: it is asleep. Nothing was typed, so this is not a failed attempt. When someone
    // wakes it (a person, a schedule, another program) the session is seconds away, so the queue looks for it
    // every second for a few minutes before it falls back to the retries below.
    console.log(
      `[Delivery] ${envelope.id} → ${recipientAgentName} ASLEEP (${describeWakeResult(wake)}) — held until its session is ready`
    )
    enqueueWake({
      agentId: recipientAgentId,
      agentName: recipientAgentName,
      sessionName: computeSessionName(recipientAgentName, 0),
      injectBody,
      senderName,
      senderHost,
      senderAddress,
      subject,
      messageId: envelope.id,
      priority,
      messageType,
      reason: 'asleep',
    })
  } else {
    // Nothing could prove it landed. The message is safely on disk, but no
    // agent is known to have seen it — so hand it to the wake queue, which
    // retries on the agent's idle transitions with a backoff and gives up
    // loudly rather than silently. Without this, an unconfirmed wake was
    // simply the end of the story.
    console.warn(
      `[Delivery] ${envelope.id} → ${recipientAgentName} UNCONFIRMED (${describeWakeResult(wake)}) — queued for retry`
    )
    enqueueWake({
      agentId: recipientAgentId,
      agentName: recipientAgentName,
      sessionName: computeSessionName(recipientAgentName, 0),
      injectBody,
      senderName,
      senderHost,
      senderAddress,
      subject,
      messageId: envelope.id,
      priority,
      messageType,
      reason: 'unconfirmed',
      attempts: 1,
    })
  }

  // 3. Webhook delivery (non-fatal, best-effort)
  pushToWebhook(recipient, envelope, securedEnvelopePayload, senderPublicKeyHex)

  return {
    delivered: true,
    notified,
    verified,
    ...(wake.confirmedBy ? { verifiedBy: wake.confirmedBy } : {}),
    ...(wake.deferred ? { deferred: true } : {}),
    wakeAttempts: wake.attempts,
  }
}

/**
 * The payload as the agent is SHOWN it (AMP 07 "Where wrapping applies"): content security for the trust level.
 * AMP 14.10: an end-to-end encrypted payload is ciphertext here. Nothing is scanned or claimed about its content;
 * the recipient's own client decrypts and scans it.
 */
function presentedPayload(payload: AMPPayload, trust: Parameters<typeof applyContentSecurity>[1], senderName: string, senderHost: string | undefined, senderAddress: string | undefined) {
  const { content, flags } = payload.type === 'encrypted'
    ? { content: { message: payload.message } as { message: string; security?: unknown }, flags: [] as Array<{ category: string }> }
    : applyContentSecurity(
      { type: payload.type, message: payload.message, ...payload.context ? { context: payload.context } : {} },
      trust,
      senderName,
      senderHost,
      senderAddress
    )
  const presented: AMPPayload = { ...payload, message: content.message }
  if (content.security) (presented as any).security = content.security
  return { presented, flags }
}

/**
 * Does AMP 05 deliver_local apply to this agent (WebSocket, then webhook, then the relay queue) instead of this
 * host's file inbox? Only for an assistant registered through the AMP API with no working folder and no session on
 * this host: it runs elsewhere (an email gateway, say) and pulls with its own key. Every other agent keeps the file
 * inbox: agents made by amp-init are 'amp-v1-api' too, and one with no folder (run from $HOME, or outside tmux)
 * still reads its inbox files. A pending registration is left out: deliver() refuses it, as the route does.
 * The one rule for every path that lands a message on an agent of this host (docs/SPEC-DELIVER-LOCAL.md).
 */
export function deliversBySpec(agent: ReturnType<typeof getAgent> | undefined): boolean {
  return !!agent && memberKind(agent) === 'assistant' && agent.metadata?.amp?.registeredVia === 'amp-v1-api'
    && !agent.workingDirectory && !agent.sessions?.length && agent.registrationStatus !== 'pending' && !isRemoteAgent(agent)
}

/**
 * The first two steps of AMP 05 deliver_local for an agent deliversBySpec() picks: its WebSocket if connected, then
 * its webhook (one attempt). Returns the method that took it, or null: the caller then queues it on the relay.
 * Content security is applied as deliver() applies it for the same trust.
 */
export async function pushBySpec(
  agent: NonNullable<ReturnType<typeof getAgent>>, envelope: AMPEnvelope, payload: AMPPayload,
  opts: { senderPublicKeyHex?: string; verification?: VerificationRecord; verified?: boolean; senderName: string; senderHost?: string },
): Promise<'websocket' | 'webhook' | null> {
  // `verified`: the dashboard's own rule (a local sender), as deliver() gets it from a 'verified' key
  const trust = opts.verification?.trust ?? (opts.verified || opts.senderPublicKeyHex ? 'verified' : 'untrusted')
  const { presented } = presentedPayload(payload, trust, opts.senderName, opts.senderHost, senderAddressOf(envelope.from))
  const key = opts.senderPublicKeyHex || undefined
  // A socket is keyed by the address of the API key it signed in with (lib/amp-websocket.ts); a dashboard envelope's
  // `to` is the mesh address, so look it up by the agent's own active keys
  const wsAddress = getKeysForAgent(agent.id).filter(k => k.status === 'active').map(k => k.address).find(isAgentConnectedViaWS)
  if (wsAddress && deliverViaWebSocket(wsAddress, envelope, presented, key)) return 'websocket'
  const webhookUrl = (agent.metadata?.amp?.delivery as Record<string, unknown> | undefined)?.webhook_url as string | undefined
  if (webhookUrl && await postWebhook(webhookUrl, envelope, presented, key) === true) return 'webhook'
  return null
}

const starting = new Set<string>()

/**
 * Start a sleeping agent with its own wake (identity, program, credential), once at a time; never throws.
 * True only when this call started it.
 */
export async function wakeIfAsleep(agent: NonNullable<ReturnType<typeof getAgent>>, why = 'a message'): Promise<boolean> {
  if (starting.has(agent.id) || hasStreamSession(agent.id)) return false
  starting.add(agent.id)
  try {
    if (await getRuntime().sessionExists(computeSessionName(agent.name, 0))) return false
    const { wakeAgent } = await import('@/services/agents-core-service')
    const woke = await wakeAgent(agent.id, { startProgram: true })
    const data = woke.data as { woken?: boolean; message?: string } | undefined
    if (woke.status === 200 && data?.woken) {
      console.log(`[Delivery] ${agent.name} was asleep; started it for ${why}`)
      return true
    }
    console.warn(`[Delivery] ${agent.name} was asleep and did not start: ${data?.message || woke.status}`)
    return false
  } catch (err) {
    console.warn(`[Delivery] ${agent.name} was asleep and did not start:`, err instanceof Error ? err.message : err)
    return false
  } finally {
    starting.delete(agent.id)
  }
}

// ============================================================================
// Webhook Delivery
// ============================================================================

export function pushToWebhook(recipient: ReturnType<typeof getAgent>, envelope: AMPEnvelope, payload: AMPPayload, senderPublicKeyHex?: string): void {
  const webhookUrl = (recipient?.metadata?.amp?.delivery as Record<string, unknown>)?.webhook_url as string | undefined
  if (!webhookUrl) return
  deliverViaWebhook(webhookUrl, envelope, payload, senderPublicKeyHex).catch((err: unknown) => {
    console.warn(`[Delivery] Webhook delivery failed (non-fatal):`, err)
  })
}

const WEBHOOK_RETRY_DELAYS = [0, 30_000, 120_000] // immediate, 30s, 2min

/**
 * Deliver a message via webhook (best-effort, fire-and-forget with retries).
 * Signs the payload with HMAC-SHA256 using the webhook URL as the key.
 */
async function deliverViaWebhook(
  webhookUrl: string,
  envelope: AMPEnvelope,
  payload: AMPPayload,
  senderPublicKey?: string
): Promise<void> {
  for (let attempt = 0; attempt < WEBHOOK_RETRY_DELAYS.length; attempt++) {
    if (attempt > 0) {
      await new Promise(resolve => setTimeout(resolve, WEBHOOK_RETRY_DELAYS[attempt]))
    }
    const r = await postWebhook(webhookUrl, envelope, payload, senderPublicKey)
    if (r !== false) return // delivered, or a URL that is never tried (private or invalid)
    console.warn(`[Delivery] Webhook attempt ${attempt + 1} for ${envelope.id} failed`)
  }

  console.error(`[Delivery] Webhook delivery exhausted retries for ${envelope.id}`)
}

/** One webhook POST. true: the hook took it; false: it failed (worth a retry); null: the URL is never tried. */
async function postWebhook(
  webhookUrl: string,
  envelope: AMPEnvelope,
  payload: AMPPayload,
  senderPublicKey?: string
): Promise<boolean | null> {
  // SSRF prevention: block private IPs
  try {
    const url = new URL(webhookUrl)
    const hostname = url.hostname
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
      hostname === '0.0.0.0' ||
      hostname === '::1'
    ) {
      console.warn(`[Delivery] Webhook blocked — private IP: ${hostname}`)
      return null
    }
  } catch {
    console.warn(`[Delivery] Invalid webhook URL: ${webhookUrl}`)
    return null
  }

  const body = canonicalStringify({ envelope, payload, sender_public_key: senderPublicKey })
  const signature = createHmac('sha256', webhookUrl).update(body).digest('hex')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      signal: controller.signal,
      redirect: 'manual', // a redirect could lead past the private-address check above
      headers: {
        'Content-Type': 'application/json',
        'X-AMP-Signature': `sha256=${signature}`,
        'X-AMP-Message-Id': envelope.id,
      },
      body,
    })
    if (response.ok) console.log(`[Delivery] Webhook delivered ${envelope.id} to ${webhookUrl}`)
    else console.warn(`[Delivery] Webhook for ${envelope.id} answered ${response.status}`)
    return response.ok
  } catch (err: unknown) {
    console.warn(`[Delivery] Webhook for ${envelope.id} error:`, err)
    return false
  } finally {
    clearTimeout(timeout)
  }
}
