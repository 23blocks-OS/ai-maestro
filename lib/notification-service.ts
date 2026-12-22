/**
 * Notification Service - Real-time agent notifications
 *
 * Sends instant notifications to agents when messages are delivered.
 * Eliminates the need for polling-based message discovery.
 *
 * RFC: Message Delivery Notifications (Lola, 2026-01-24)
 */

import { getAgent, getAgentByName } from '@/lib/agent-registry'
import { computeSessionName } from '@/types/agent'
import { getSelfHostId, isSelf } from '@/lib/hosts-config-server.mjs'
import { getRuntime } from '@/lib/agent-runtime'
import { getMessage, listInboxMessages } from '@/lib/messageQueue'
import { hasHookReport } from '@/lib/session-idle'
import { paneHoldsProgram } from '@/lib/pane-occupant'
import { senderLabel } from '@/lib/sender-label'
import { withPaneLock } from '@/lib/chat-verify.mjs'
import { paneSafeLine } from '@/lib/pane-text.mjs'
import { DRAFT_REASON, typingHoldFor } from '@/lib/typing-guard'
import { isNoProgramName, matchProgramName } from '@/lib/program-names'

// Configuration (can be overridden via environment variables)
const NOTIFICATIONS_ENABLED = process.env.NOTIFICATIONS_ENABLED !== 'false'
// Subject FIRST: these lines stack up in an agent's transcript, and with the
// sender leading, consecutive notifications were visually indistinguishable —
// the differentiator sat far right and got truncated.
const NOTIFICATION_FORMAT = process.env.NOTIFICATION_FORMAT || '[MESSAGE] {subject} — from {from}'
const NOTIFICATION_SKIP_TYPES = (process.env.NOTIFICATION_SKIP_TYPES || 'system,heartbeat').split(',')

export interface NotificationOptions {
  // Target agent identification
  agentId?: string        // Agent UUID (if known)
  agentName: string       // Agent name/alias (used for lookup if no agentId)
  agentHost?: string      // Target host (default: local)

  // Message info for notification content
  fromName: string        // Sender name/alias for display
  fromHost?: string       // Sender host for display
  fromAddress?: string    // Sender's signed AMP address; shown instead of name@host when present
  subject: string         // Message subject
  messageId: string       // Message ID (for reference)
  priority?: string       // Message priority (urgent, high, normal, low)
  messageType?: string    // Content type (request, response, notification, etc.)
  body?: string           // Message body, so the pane carries the same content
                          // as the channel/stream injection paths (not just a
                          // "check your inbox" pointer the agent may ignore)
}

export interface NotificationResult {
  success: boolean
  notified: boolean       // True if the notification reached the pane
  verified?: boolean      // True if we READ IT BACK off the pane (real proof)
  reason?: string         // Why notification was skipped (if notified=false)
  /**
   * We actually typed into the pane. Distinguishes "this route does not apply"
   * (no session, remote host, disabled) from "this route applies and failed" —
   * which the wake chain reports as `unavailable` vs `failed`.
   */
  attempted?: boolean
  /** Nothing was typed: a person's text or an open question is in the terminal. Try again later. */
  held?: boolean
  /**
   * Nothing was typed because the agent cannot take it yet: it has no session (asleep, maybe being woken right
   * now), or the session is new and its input box is not drawn. The wake queue looks again every second.
   */
  pending?: 'no-session' | 'starting'
  error?: string          // Error message (if success=false)
}

// Delay between pasting text and sending Enter. TUIs like Claude Code batch
// incoming bytes per event-loop tick: if Enter arrives in the same batch as
// the text it can be processed before the input field has updated, so the
// submit is lost and the agent sits idle. A small shell-level delay between
// the two `send-keys` calls guarantees the TUI sees the text first, then a
// clean submit — without this, operators had to manually press Enter in
// every agent's terminal for notifications to take effect.
const NOTIFICATION_SUBMIT_DELAY_MS = 150

// Readback verification. send-keys returning without throwing only proves we
// handed bytes to tmux — not that the agent's TUI accepted them. So after
// submitting we capture the pane and look for the message back. Poll first
// (render lag is common), and only re-send if it never appears, so a slow
// render doesn't produce a duplicate notification.
const NOTIFICATION_VERIFY_POLLS = 8          // x delay below = ~2s per send
const NOTIFICATION_VERIFY_DELAY_MS = 250
const NOTIFICATION_MAX_SENDS = 2             // initial + one resend
const NOTIFICATION_CAPTURE_LINES = 120

// Recovery for text that reached the input box and was never submitted.
//
// Reported from a 50-agent estate: eight of nine agents on one host held
// staged, unsubmitted text, one of them for about eleven hours, while every
// indicator stayed green. Sending Enter again does not rescue it — the
// reporter measured Enter once and Enter twice both failing, and
// clear-then-retype-then-Enter succeeding 7 of 7. So recovery clears the input
// line first and types the text again as fresh keystrokes.
// NOT C-u. Verified by hand against a live Claude Code pane on 15 Sep 2026: a
// staged line survived two C-u and an Escape, and only backspace removed
// characters. Every clear-and-retype built on C-u was appending to what was
// already staged rather than replacing it. See clearInputKeys().
const NOTIFICATION_CLEAR_SETTLE_MS = 80

// Body appended to the pane notification. Kept short and single-lined: a raw
// newline inside send-keys would submit the TUI early (and open an unterminated
// quote at a shell prompt), truncating the message at the first line break.
const NOTIFICATION_BODY_MAX = 400

// ── Duplicate-delivery guard ─────────────────────────────────────────────────
// notifyAgent types a message into the agent's pane and submits it. Nothing here
// was keyed to the message, so when two triggers fired for the SAME message near
// simultaneously (a routing-time push and a poll/wake landing within a second),
// the message was typed into the pane TWICE and submitted twice. Measured on a
// customer host: 20 duplicate submissions, same session, identical prompt, ~1.2s
// apart — the "hook fires twice" symptom, which was really "delivered twice".
//
// Collapse near-simultaneous re-deliveries of the same message to one pane
// submit. The window is short (well over the observed 1.2s, well under the
// wake-queue's ≥30s retry backoff) so a legitimate later retry of a
// still-unread message is unaffected.
const RECENT_DELIVERY_WINDOW_MS = 10_000
const recentDeliveries = new Map<string, number>()

function deliveryKey(agentId: string | undefined, agentName: string | undefined, messageId: string): string {
  return `${agentId || agentName || 'unknown'}:${messageId}`
}

/** True if this exact message was just delivered to this agent's pane. Prunes as it goes. */
function wasJustDelivered(key: string, now: number): boolean {
  const at = recentDeliveries.get(key)
  // Opportunistic prune so the map cannot grow without bound.
  if (recentDeliveries.size > 500) {
    for (const [k, t] of recentDeliveries) {
      if (now - t > RECENT_DELIVERY_WINDOW_MS) recentDeliveries.delete(k)
    }
  }
  return at !== undefined && now - at < RECENT_DELIVERY_WINDOW_MS
}

/** Test-only: clear the duplicate-delivery window between cases. */
export function __resetDeliveryGuard(): void {
  recentDeliveries.clear()
  boxFirstSeen.clear()
}

/**
 * A session this young may still be starting its program. After a wake the pane holds a shell, then the program's
 * startup output, and only then the input box. Text typed before the box is drawn can be lost. Past this age the
 * text is typed whatever the pane shows, as before.
 */
export const STARTUP_WINDOW_MS = 120_000

/**
 * A new session's input box is drawn before the program has finished starting. An Enter sent about a second
 * after the box first appeared was read as a line break, and the text stayed in the box (seen with a dozen
 * agents starting at once). So after the box is first seen, the session counts as starting this much longer.
 */
export const STARTUP_SETTLE_MS = 2_500
/** `<session>@<created>` -> when its input box was first seen. Entries are for sessions under STARTUP_WINDOW_MS old. */
const boxFirstSeen = new Map<string, number>()

/**
 * True while a new session's program has not drawn its input box. Only for Claude Code, and for a wrapper path
 * (which may start it): the box of the other tools has a different shape and is not measured yet.
 * When it cannot tell (no creation time, no capture) the answer is false: a reader that fails must not hold a wake.
 * A hook report means the program is up and talking, so the pane is not probed at all.
 * The first look at a drawn box always answers true (see STARTUP_SETTLE_MS): the caller asks again, as the wake
 * queue does every second.
 */
export async function sessionStillStarting(sessionName: string, program?: string | null, now: number = Date.now()): Promise<boolean> {
  if (isNoProgramName(program)) return false
  const kind = program ? matchProgramName(program)?.kind : 'claude'
  if (kind && kind !== 'claude') return false
  if (hasHookReport(sessionName)) return false
  const runtime = getRuntime()
  if (!runtime.describePane) return false
  const target = `${sessionName}:0.0`
  const info = await runtime.describePane(target).catch(() => ({} as Record<string, string>))
  const created = Number(info?.session_created) * 1000
  if (!Number.isFinite(created) || created <= 0 || now - created > STARTUP_WINDOW_MS) return false
  const pane = await runtime.capturePane(target, 60).catch(() => '')
  if (!pane) return false
  const key = `${sessionName}@${created}`
  if (!paneTuiReady(pane)) {
    boxFirstSeen.delete(key)
    return true
  }
  // The box is drawn: wait STARTUP_SETTLE_MS from the first time it was seen. Old entries go as new ones come.
  const first = boxFirstSeen.get(key)
  if (first === undefined) {
    for (const [k, at] of boxFirstSeen) if (now - at > STARTUP_WINDOW_MS) boxFirstSeen.delete(k)
    boxFirstSeen.set(key, now)
    return true
  }
  return now - first < STARTUP_SETTLE_MS
}

interface PaneDeliveryResult {
  /** The bytes were handed to the runtime without error. */
  sent: boolean
  /** We read the message back off the pane — actual proof of arrival. */
  verified: boolean
  /** The runtime can't be captured, so absence of proof isn't proof of absence. */
  unverifiable: boolean
  /**
   * We can see our text sitting in the agent's input box, unsubmitted. This is
   * strictly worse than "unknown": it is positive evidence of NON-delivery, and
   * it is the state that had eight of nine agents on one host holding staged
   * text while everything reported healthy.
   */
  staged: boolean
}

/**
 * Short, stable, PER-MESSAGE token used as the readback needle.
 *
 * Takes the TAIL of the id, not the head. Ids look like
 * `msg-<timestamp>-<random>`, so the leading characters are near-constant:
 * slicing the front gave every message sent within ~27 hours the identical ref
 * (`msg17878`). That broke two things at once — the pane readback could be
 * satisfied by a STALE ref left on screen from an earlier message, making
 * `confirmed` a false positive, and every notification looked like the same
 * message repeating to anyone reading the pane.
 */
export function messageRef(messageId: string): string {
  const alnum = (messageId || '').replace(/[^a-zA-Z0-9]/g, '')
  return alnum.slice(-8) || 'nomsgid'
}

/** Collapse to one line so send-keys can't submit early on an embedded newline. */
export function toSingleLine(text: string, max: number): string {
  const flat = paneSafeLine(text).trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * Whitespace-insensitive containment check. The pane hard-wraps at its width,
 * so the needle can be split across lines mid-token; normalising both sides
 * makes the match survive wrapping.
 */
function paneContains(pane: string, needle: string): boolean {
  const strip = (s: string) => s.replace(/\s+/g, '')
  return strip(pane).includes(strip(needle))
}

/**
 * Pane readback lives in lib/pane-readback.mjs so server.mjs — the file the chat
 * UI actually calls — can use the SAME implementation. It used to live here, in
 * TypeScript, which is precisely why the chat path had no verification at all.
 */
import {
  splitPaneAtInput,
  paneSubmitted,
  paneStaged,
  paneTuiReady,
  boxHoldsOnly,
  stripDimPlaceholder,
  clearInputKeys,
  clearInputPlan,
} from '@/lib/pane-readback.mjs'

export {
  INPUT_PROMPT_LINE,
  splitPaneAtInput,
  paneSubmitted,
  paneStaged,
  stripDimPlaceholder,
  clearInputKeys,
  clearInputPlan,
} from '@/lib/pane-readback.mjs'

/**
 * Send a notification to a tmux session and confirm it landed.
 *
 * The notification is delivered in two separate send-keys calls with a short
 * shell-level delay between them (text first, then Enter). See the comment on
 * NOTIFICATION_SUBMIT_DELAY_MS for why this matters.
 *
 * Then we read the pane back. This is the runtime-agnostic equivalent of the
 * channel's amp_channel_ack: it needs no cooperation from whatever agent is
 * running in the pane, so it works for Claude Code, Codex, Gemini CLI, Aider,
 * or a bare shell alike.
 */
function sendTmuxNotification(agentId: string, sessionName: string, message: string, needle: string, program?: string): Promise<PaneDeliveryResult | { held: string } | { starting: true }> {
  return withPaneLock(sessionName, async () => {
    if (await sessionStillStarting(sessionName, program)) return { starting: true }
    const held = await typingHoldFor(`${sessionName}:0.0`, program)
    if (held === DRAFT_REASON) {
      // An Enter that did not take leaves this same notice in the box. It is ours, not a person's draft: submit
      // it, or it holds every later message too.
      const pane = await getRuntime().capturePane(`${sessionName}:0.0`, 60).catch(() => '')
      if (boxHoldsOnly(pane, message)) return sendTmuxNotificationNow(sessionName, message, needle, pane)
      // The notice of an earlier message, which no retry carries any more (after a restart, or it gave up): submit
      // that one now. This message stays held and goes out on a later try.
      const older = await olderNoticeIn(pane, agentId).catch(() => null)
      if (older) await sendTmuxNotificationNow(sessionName, older.notice, older.ref, pane)
    }
    return held ? { held } : sendTmuxNotificationNow(sessionName, message, needle)
  })
}

/**
 * The notice of another inbox message, when the input box holds exactly that. It is built again from the saved
 * message and compared whole, so one character typed by a person makes the answer null.
 */
async function olderNoticeIn(pane: string, agentId: string): Promise<{ notice: string; ref: string } | null> {
  const typed = splitPaneAtInput(pane).input.replace(/\s+/g, '')
  const ref = typed.match(/\[#[a-zA-Z0-9]{1,8}\]/)?.[0]
  if (!ref) return null
  const m = (await listInboxMessages(agentId)).find((x) => `[#${messageRef(x.id)}]` === ref)
  if (!m) return null
  // The saved message keeps only `name` and the first part of the host; the notice shows the whole address
  const address = typed.match(/—from([A-Za-z0-9._-]+@[A-Za-z0-9._:-]+)/)?.[1]
  const notice = formatNotification({
    agentName: '',
    fromName: m.fromAlias || m.from,
    fromHost: m.fromHost,
    fromAddress: address?.startsWith(`${m.from}@${m.fromHost}`) ? address : undefined,
    subject: m.subject,
    messageId: m.id,
    priority: m.priority,
    body: (await getMessage(agentId, m.id, 'inbox'))?.content?.message?.toString().slice(0, 2000),
  })
  return boxHoldsOnly(pane, notice) ? { notice, ref } : null
}

async function sendTmuxNotificationNow(
  sessionName: string,
  message: string,
  needle: string,
  /** A capture showing this same notice left in the box by an earlier try */
  stagedPane = ''
): Promise<PaneDeliveryResult> {
  const runtime = getRuntime()
  // Target the first pane of the first window
  const target = `${sessionName}:0.0`

  // A TUI agent takes the text as a prompt, so send it plainly. A bare shell
  // would try to EXECUTE it, so there the text is wrapped in `echo`.
  //
  // We can tell them apart now: a hook report for this session means a Claude
  // Code (or Codex/Gemini) agent is live in the pane. Before v0.36.42 there was
  // no such signal, so everything got the echo wrapper and every notification
  // landed in the agent's transcript looking like a shell command.
  //
  // The report is server memory, so a restart empties it and every agent looked
  // like a shell until its next hook event. When there is no report, look at the
  // pane: a program other than a shell in it is the same evidence. If the pane
  // cannot be read, ⇒ assume shell and keep the wrapper. That is the safe
  // default: an unnecessary `echo` is ugly, an unquoted message at a shell
  // prompt is a command.
  const isTui = hasHookReport(sessionName) || (await paneHoldsProgram(sessionName))
  const payload = isTui ? message : `echo '${message.replace(/'/g, "'\\''")}'`
  let sawPane = false
  let staged = stagedPane !== ''
  let enteredAlone = false

  for (let send = 1; send <= NOTIFICATION_MAX_SENDS; send++) {
    // A busy Claude Code reads the text and the Enter as one paste: the Enter becomes a line break. An Enter on its
    // own then submits (9 of 9 freshly woken agents, 2026-12-21), where a retype can lose its Enter the same way.
    const enterOnly = staged && !enteredAlone && boxHoldsOnly(stagedPane, payload)
    // Else a resend must CLEAR the input box first: typing on top of what is there submits a doubled line.
    if (enterOnly) {
      enteredAlone = true
      send-- // nothing typed: not one of the sends
    } else if (staged) {
      // Only our own text: a person may have typed in the box before it (B015).
      const { key: clearKey, repeat: clearRepeat } = clearInputPlan(stagedPane, payload)
      if (clearRepeat === 0) {
        // Their text and ours share the box and ours cannot be counted: leave it.
        return { sent: true, verified: false, unverifiable: false, staged: true }
      }
      await runtime.repeatKey(target, clearKey, clearRepeat)
      await new Promise(resolve => setTimeout(resolve, NOTIFICATION_CLEAR_SETTLE_MS))
    }

    if (!enterOnly) {
      await runtime.sendKeys(target, payload, { literal: true })
      await new Promise(resolve => setTimeout(resolve, NOTIFICATION_SUBMIT_DELAY_MS))
    }
    await runtime.sendKeys(target, 'Enter')

    staged = false
    for (let poll = 0; poll < NOTIFICATION_VERIFY_POLLS; poll++) {
      await new Promise(resolve => setTimeout(resolve, NOTIFICATION_VERIFY_DELAY_MS))
      const pane = await runtime.capturePane(target, NOTIFICATION_CAPTURE_LINES).catch(() => '')
      if (!pane) continue
      sawPane = true

      // Above the input box = the agent took it. This is the only proof.
      if (paneSubmitted(pane, needle)) {
        return { sent: true, verified: true, unverifiable: false, staged: false }
      }

      // Still in the box is not yet stuck: a TUI under load has not read the Enter yet, or has not repainted.
      // Clearing and retyping now lands behind that Enter: the first copy is submitted and the retype stays in
      // the box. Decide only when the whole window has passed (as deliverAndVerify in lib/chat-verify.mjs).
      staged = paneStaged(pane, needle)
      if (staged) stagedPane = pane
    }

    // Never captured anything at all: this runtime doesn't support readback, so
    // resending would just double-deliver against a check that can't succeed.
    if (!sawPane) return { sent: true, verified: false, unverifiable: true, staged: false }
  }

  return { sent: true, verified: false, unverifiable: false, staged }
}

/**
 * Format a notification message using the configured template
 */
function formatNotification(options: NotificationOptions): string {
  const { fromName, fromHost, fromAddress, subject, priority, body, messageId } = options

  // The signed address when the envelope has one; `name@host id` only as a
  // fallback (see lib/sender-label.ts for why the host id is not an address).
  const senderWithHost = senderLabel({ address: fromAddress, name: fromName, host: fromHost })

  // Add priority indicator for urgent/high
  const priorityPrefix = priority === 'urgent' ? '🔴 [URGENT] '
    : priority === 'high' ? '🟠 [HIGH] '
    : ''

  // Format using template
  let message = NOTIFICATION_FORMAT
    .replace('{from}', senderWithHost)
    .replace('{subject}', subject)

  // Per-message ref: doubles as the readback needle and lets an agent (or a
  // human reading the pane) tie the nudge to the inbox entry.
  const ref = `[#${messageRef(messageId)}]`

  // Carry the body, so the pane gets the same content the channel and stream
  // paths inject rather than a pointer the agent has to choose to follow.
  // NOTIFICATION_FORMAT still owns the header line, so custom templates keep
  // working — the body is appended, not substituted.
  const tail = body ? ` — ${toSingleLine(body, NOTIFICATION_BODY_MAX)}` : ''

  // The subject and the sender are the sender's text too: one line, no control characters
  return paneSafeLine(`${priorityPrefix}${ref} ${message}${tail}`)
}

/**
 * Notify an agent about a new message
 *
 * This is called immediately after a message is stored in the inbox.
 * Notifications are fire-and-forget - failures don't affect message delivery.
 */
export async function notifyAgent(options: NotificationOptions): Promise<NotificationResult> {
  // Check if notifications are enabled
  if (!NOTIFICATIONS_ENABLED) {
    return { success: true, notified: false, reason: 'Notifications disabled' }
  }

  // Skip certain message types
  if (options.messageType && NOTIFICATION_SKIP_TYPES.includes(options.messageType)) {
    return { success: true, notified: false, reason: `Skipped type: ${options.messageType}` }
  }

  try {
    const { agentId, agentName, agentHost } = options

    // Collapse a near-simultaneous duplicate delivery of the same message.
    if (options.messageId) {
      const key = deliveryKey(agentId, agentName, options.messageId)
      const now = Date.now()
      if (wasJustDelivered(key, now)) {
        return { success: true, notified: false, reason: 'Duplicate delivery suppressed' }
      }
      // Record BEFORE sending: two triggers racing into notifyAgent must not both
      // pass the check before either records. First one through wins the pane.
      recentDeliveries.set(key, now)
    }
    const selfHostId = getSelfHostId()

    // Check if target is on a remote host
    // Use isSelf() for robust hostname comparison (handles variations like 'mac-mini' vs 'mac-mini.local')
    if (agentHost && agentHost !== 'local' && !isSelf(agentHost)) {
      // Target is genuinely on a remote host - skip notification
      // (Remote host will handle its own notification when it receives the message)
      console.log(`[Notify] Agent ${agentName} is on remote host ${agentHost} (self: ${selfHostId}), skipping notification`)
      return { success: true, notified: false, reason: `Remote host: ${agentHost}` }
    }

    // Look up the agent
    let agent = agentId ? getAgent(agentId) : null
    if (!agent) {
      agent = getAgentByName(agentName, selfHostId)
    }

    if (!agent) {
      console.log(`[Notify] Agent ${agentName} not found in registry`)
      return { success: true, notified: false, reason: 'Agent not found' }
    }

    // Check if agent has any sessions
    if (!agent.sessions || agent.sessions.length === 0) {
      console.log(`[Notify] Agent ${agentName} has no sessions configured`)
      return { success: true, notified: false, reason: 'No sessions' }
    }

    // Get the primary session (index 0)
    const primarySession = agent.sessions.find(s => s.index === 0) || agent.sessions[0]
    const sessionName = computeSessionName(agent.name, primarySession.index)

    // Check if tmux session exists
    const runtime = getRuntime()
    const sessionExists = await runtime.sessionExists(sessionName)
    if (!sessionExists) {
      console.log(`[Notify] tmux session ${sessionName} not found`)
      // Nothing was typed, so a retry a second later is not a duplicate
      if (options.messageId) recentDeliveries.delete(deliveryKey(agentId, agentName, options.messageId))
      return { success: true, notified: false, reason: 'Session not active', pending: 'no-session' }
    }

    // Format, send, and confirm the notification actually landed in the pane.
    const notification = formatNotification(options)
    const ref = `[#${messageRef(options.messageId)}]`
    const result = await sendTmuxNotification(agent.id, sessionName, notification, ref, agent.program)

    if ('starting' in result) {
      // Nothing was typed, so the retry is not a duplicate
      if (options.messageId) recentDeliveries.delete(deliveryKey(agentId, agentName, options.messageId))
      return { success: true, notified: false, pending: 'starting', reason: 'Agent starting' }
    }

    if ('held' in result) {
      // Nothing was typed, so the retry is not a duplicate
      if (options.messageId) recentDeliveries.delete(deliveryKey(agentId, agentName, options.messageId))
      return { success: true, notified: false, held: true, reason: result.held }
    }

    if (result.verified) {
      console.log(`[Notify] ✓ Notified ${agentName} about message from ${options.fromName} (verified in pane)`)
      return { success: true, notified: true, verified: true }
    }

    if (result.unverifiable) {
      // Runtime offers no readback (docker/api/direct). Report it as sent, but
      // never as verified — callers must not mistake this for proof.
      console.log(`[Notify] ~ Sent to ${agentName}, runtime cannot verify pane content`)
      return { success: true, notified: true, verified: false, reason: 'Runtime cannot verify' }
    }

    if (result.staged) {
      // The strongest negative signal available: our text is visibly sitting in
      // the agent's input box, unsubmitted, after a clear-and-retype. Say so
      // precisely — "not seen in pane" would suggest the opposite problem and
      // send whoever reads the log looking in the wrong place.
      // This failure does not hit every agent, so something differs between
      // the ones it hits and the ones it does not. Record the candidates at the
      // moment of failure rather than reasoning about them later: pane width
      // (a narrow pane wraps the same notification into more lines, which is
      // what pushes a TUI into treating it as a multi-line paste instead of a
      // typed prompt), the alternate screen (a different renderer AND no
      // scrollback), copy mode, and what is actually running in the pane.
      // hookReport distinguishes the two payload shapes we send: plain text to
      // a live agent TUI, `echo '...'` to anything else.
      const paneInfo = (await runtime.describePane?.(`${sessionName}:0.0`).catch(() => ({}))) || {}
      const context = Object.entries(paneInfo)
        .map(([k, v]) => `${k}=${v}`)
        .concat(`hookReport=${hasHookReport(sessionName)}`, `payloadChars=${notification.length}`)
        .join(' ')
      console.warn(
        `[Notify] ✗ Notification to ${agentName} is STAGED in the input box, not submitted ` +
          `(after ${NOTIFICATION_MAX_SENDS} sends). The agent has not seen it. [${context}]`
      )
      return {
        success: true,
        notified: false,
        verified: false,
        attempted: true,
        reason: 'Staged in input box, never submitted',
      }
    }

    // We could read the pane and the message never showed up after a resend.
    // Report honestly so the caller can retry or surface it, rather than
    // recording a delivery that never happened.
    console.warn(`[Notify] ✗ Notification to ${agentName} not seen in pane after ${NOTIFICATION_MAX_SENDS} sends`)
    return {
      success: true,
      notified: false,
      verified: false,
      attempted: true,
      reason: 'Not seen in pane after retries',
    }

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error'
    console.error(`[Notify] Failed to notify ${options.agentName}:`, error)

    // Return success=true because notification failure shouldn't fail message delivery
    return { success: true, notified: false, error: errorMessage }
  }
}

/**
 * Singleton notification service for easy import
 */
export const notificationService = {
  notifyAgent,
  isEnabled: () => NOTIFICATIONS_ENABLED,
}

export default notificationService
