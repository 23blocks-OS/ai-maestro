/**
 * Idle-gated wake queue — hold pane notifications for a busy agent and deliver
 * them the moment it goes quiet.
 *
 * WHY THIS EXISTS
 *
 * Typing into a TUI that is mid-render is where notifications get eaten. The
 * text lands in a screen that is being repainted and simply vanishes; that is
 * the "dropped Enter" the fleet has fought for months. Sending harder does not
 * fix it — the send is not what fails, the timing is.
 *
 * So do not send at a bad moment. If the pane is busy, queue the wake and
 * flush it on the idle transition. This is the same trade Claude Code makes for
 * its own agent-to-agent messaging, where events "queue into the session and
 * are delivered together on the next turn" and the docs are explicit that you
 * should never poll or nag instead.
 *
 * Only the PANE route needs this. The streaming and channel routes hand off
 * into queues their runtimes drain safely at a turn boundary, so they are
 * unaffected by TUI render state and are never deferred.
 *
 * The queue does double duty. It holds these kinds of pending wake:
 *
 *   'busy'        — never attempted; the pane was mid-render
 *   'unconfirmed' — attempted, and nothing could prove it landed
 *   'asleep'      — never attempted; the agent has no session yet
 *   'starting'    — never attempted; the session is new and its input box is not drawn
 *
 * The last two wait for a session that is usually seconds away (someone is waking
 * the agent), so they are looked at every second, not after a retry backoff.
 *
 * The first two want the same thing: try again when the agent is quiet. So rather than
 * a second retry subsystem, an unconfirmed wake re-enters this queue with a
 * backoff. Retries are bounded — after the last attempt we stop and say so,
 * because a notification that has failed four times is not going to start
 * working, and the message is in the inbox regardless.
 *
 * HONESTY
 *
 * A queued wake has NOT been delivered. It is reported as `deferred`, never as
 * `sent` — the whole point of this subsystem is that unproven states stay
 * distinguishable from proven ones. The inbox write already happened, so a
 * deferred wake is a delay, not a loss; but it must never be counted as an
 * arrival.
 */

import { notifyAgent } from '@/lib/notification-service'
import { isSessionIdle } from '@/lib/session-idle'
import { getMessage } from '@/lib/messageQueue'
import { senderLabel } from '@/lib/sender-label'
import { meetingOf } from '@/lib/agent-holds'
import { recordWake } from '@/lib/wake-state'

/** How often to re-check queued agents for idleness. */
const FLUSH_INTERVAL_MS = 5_000

/**
 * How often to look again for an agent that is asleep or still starting. Such a
 * wake typed nothing, so there is no retype to space out: it only waits for the
 * session and its input box.
 */
export const STARTING_POLL_MS = 1_000

/**
 * How long a wake waits for a session to appear and draw its input box. After
 * this nobody is waking the agent: the wake becomes an ordinary unconfirmed one
 * and gets the retries below.
 */
export const STARTING_WINDOW_MS = 3 * 60 * 1000

/**
 * Give up on a queued wake after this long. The message is safe on disk and the
 * agent will find it in its inbox; holding a stale notification forever only
 * produces a confusing interruption long after the fact.
 *
 * MUST outlive HOOK_STATUS_TTL_MS (lib/session-idle.ts, 15 min). A wake is deferred
 * because the hook says 'active'; if that report is stuck (the agent was killed or
 * interrupted), it only expires, and the session only falls back to terminal recency,
 * after 15 minutes. At 10 minutes the wake was dropped five minutes before the status
 * that was blocking it could clear (B011). 15 min plus one minute of slack for the
 * flush tick and clock skew. Not imported from session-idle because the queue tests
 * mock that module; tests/b011-status-clearing.test.ts pins the relationship.
 */
export const QUEUE_TTL_MS = 16 * 60 * 1000

/** Per-agent cap. Beyond this the OLDEST are dropped — recent context wins. */
const MAX_PER_AGENT = 20

/**
 * Delay before each retry of an UNCONFIRMED wake, indexed by attempts already
 * made. A 'busy' wake uses no backoff — it is waiting on idle, not on a timer.
 */
const RETRY_BACKOFF_MS = [0, 30_000, 120_000, 600_000]

/** Attempts before giving up on an unconfirmed wake. */
const MAX_ATTEMPTS = RETRY_BACKOFF_MS.length

/** How often a held wake looks at the terminal again. */
const HELD_RETRY_MS = 10_000

/** Why a wake is sitting in the queue. */
export type WakeQueueReason = 'busy' | 'unconfirmed' | 'asleep' | 'starting'

/** Waiting for a session to come up: nothing typed yet, polled every STARTING_POLL_MS. */
const isStarting = (reason: WakeQueueReason) => reason === 'asleep' || reason === 'starting'

export interface QueuedWake {
  agentId: string
  agentName: string
  sessionName: string
  injectBody: string
  senderName: string
  senderHost?: string
  /** The envelope's signed sender address; what the notice shows when present. */
  senderAddress?: string
  subject: string
  messageId: string
  priority?: string
  messageType?: string
  queuedAt: number
  /** Why it is queued: never attempted (busy, asleep, starting) or attempted without proof. */
  reason: WakeQueueReason
  /** Delivery attempts made so far. */
  attempts: number
  /** Since when the typing guard holds it (lib/typing-guard.ts). It does not expire, and costs no attempt. */
  heldSince?: number
  /** Earliest timestamp at which to try again (backoff gate). */
  notBefore: number
}

/** agentId -> FIFO of pending wakes. */
// One queue per process: server.mjs (tsx) fills it and the Next routes read it, and each loads its own copy of this module
interface WakeQueueState {
  queues: Map<string, QueuedWake[]>
  ticker: ReturnType<typeof setInterval> | null
  /** The interval the ticker runs at now (0: stopped). */
  tickerMs: number
  /** A ticker flush is running: the next tick skips. */
  flushing: boolean
  /** When the ticker last flushed every agent, not only the ones waiting for a session. */
  lastFullFlushAt: number
}
const g = globalThis as typeof globalThis & { __aimWakeQueue?: WakeQueueState }
const wq = (g.__aimWakeQueue ??= { queues: new Map<string, QueuedWake[]>(), ticker: null, tickerMs: 0, flushing: false, lastFullFlushAt: 0 })
const queues = wq.queues

/** True when any agent has a wake waiting for its session (asleep or starting). */
function anyStarting(): boolean {
  for (const queue of Array.from(queues.values())) {
    if (queue.some((w) => isStarting(w.reason))) return true
  }
  return false
}

/** Start the ticker, or change its pace: fast while a wake waits for a session, the usual pace otherwise. */
function startTicker() {
  const want = anyStarting() ? STARTING_POLL_MS : FLUSH_INTERVAL_MS
  if (wq.ticker && wq.tickerMs === want) return
  if (wq.ticker) clearInterval(wq.ticker)
  wq.tickerMs = want
  wq.ticker = setInterval(() => {
    // A flush can outlast a fast tick (each pane send reads back for about a second). Two at once could put a
    // waiting wake back in front of one the other flush just took, so the next tick waits for this one.
    if (wq.flushing) return
    wq.flushing = true
    // The fast ticks are only for wakes that wait for a session. Every other agent keeps its one wake per
    // FLUSH_INTERVAL_MS, whatever the pace of the ticker.
    const full = want === FLUSH_INTERVAL_MS || Date.now() - wq.lastFullFlushAt >= FLUSH_INTERVAL_MS
    if (full) wq.lastFullFlushAt = Date.now()
    void flushDueWakes(full ? 'all' : 'starting').finally(() => {
      wq.flushing = false
    })
  }, want)
  // Never hold the process open for a queue that is only best-effort.
  wq.ticker.unref?.()
}

function stopTicker() {
  if (wq.ticker) clearInterval(wq.ticker)
  wq.ticker = null
  wq.tickerMs = 0
}

function stopTickerIfEmpty() {
  if (queues.size === 0) stopTicker()
  // No wake waits for a session any more: back to the usual pace
  else if (wq.ticker && wq.tickerMs !== FLUSH_INTERVAL_MS && !anyStarting()) startTicker()
}

/** True when this agent has a wake waiting for its session to come up. */
export function hasStartingWakes(agentId: string): boolean {
  return (queues.get(agentId) || []).some((w) => isStarting(w.reason))
}

/**
 * Queue a wake for an agent whose pane is busy. Returns the queue depth for
 * that agent after insertion.
 */
export function enqueueWake(
  item: Omit<QueuedWake, 'queuedAt' | 'reason' | 'attempts' | 'notBefore'> & {
    reason?: WakeQueueReason
    attempts?: number
  }
): number {
  const queue = queues.get(item.agentId) || []
  // Another path found the same message held: it is already waiting here
  if (item.heldSince && queue.some((q) => q.messageId === item.messageId)) return queue.length
  const reason: WakeQueueReason = item.reason ?? 'busy'
  const attempts = item.attempts ?? 0
  const backoff = reason === 'unconfirmed' ? RETRY_BACKOFF_MS[Math.min(attempts, MAX_ATTEMPTS - 1)] : 0
  queue.push({ ...item, reason, attempts, queuedAt: Date.now(), notBefore: Date.now() + backoff })

  if (queue.length > MAX_PER_AGENT) {
    const dropped = queue.splice(0, queue.length - MAX_PER_AGENT)
    console.warn(
      `[WakeQueue] ${item.agentName}: queue over ${MAX_PER_AGENT}, dropped ${dropped.length} oldest ` +
        `(still in inbox: ${dropped.map((d) => d.messageId).join(', ')})`
    )
  }

  queues.set(item.agentId, queue)
  startTicker()
  return queue.length
}

/**
 * Deliver one pending wake per idle agent, oldest first.
 *
 * One per tick on purpose: each pane send costs a readback, and firing a burst
 * into a pane that just went idle is its own kind of mistimed interruption. The
 * next tick picks up the rest.
 *
 * `scope: 'starting'` (the ticker's fast ticks) looks only at agents whose first
 * wake waits for a session.
 */
/**
 * A retry must not re-deliver a message the agent has already read.
 *
 * This is the bug pas-lola reported first and I initially fixed on the wrong
 * path. The wake queue re-delivers whenever readback could not PROVE the last
 * send landed (`!res.verified`), and readback is fragile, so an already-answered
 * message gets retyped into the pane up to MAX_ATTEMPTS times. Measured on her
 * host 2026-09-20: one message landed as a prompt six times across three
 * minutes, long after she had replied to it.
 *
 * Verification answers "did my keystrokes land"; it never answers "does this
 * still need delivering". Those are different questions, and conflating them is
 * what makes the notifier cry wolf. Before RE-delivering, ask the second
 * question directly: if the message is no longer unread, the agent has
 * demonstrably seen it — drop the wake, however unverified the earlier send was.
 *
 * Every wake that reaches this flush has WAITED, so every one is gated, the
 * first attempt of a 'busy' wake included. Until v0.47.6 a first attempt
 * (attempts === 0) skipped the check on the grounds that a message just stored
 * is unread by definition. That holds for the immediate send in the routing
 * path, which never comes through here. It does not hold for a wake that sat
 * here while the agent was mid-turn: the agent finishes the turn, its own hook
 * reports the message, it reads it, and the queue then types the same message
 * into the pane as a prompt. Measured 2026-10-02 on mini-lola: pas-lola read a
 * message at 14:43 and the queue delivered it "confirmed on attempt 1 after
 * 55s". The state of the message, not the age of the attempt, decides.
 *
 * Failing open stays: when the status cannot be read the wake goes out.
 */
export async function stillNeedsDelivery(item: QueuedWake): Promise<boolean> {
  // Scheduled prompts, secret and SQL-write notices and meeting notices are not inbox messages: nothing to be read
  if (!/^msg[_-]/.test(item.messageId)) return true
  try {
    const msg = await getMessage(item.agentId, item.messageId, 'inbox')
    // No message found: it was deleted/moved — nothing left to deliver.
    if (!msg) return false
    return msg.status === 'unread'
  } catch {
    // Can't tell: fall through to deliver rather than silently swallow a wake.
    // A duplicate is recoverable; a dropped real message is not.
    return true
  }
}

export async function flushDueWakes(scope: 'all' | 'starting' = 'all'): Promise<void> {
  for (const [agentId, queue] of Array.from(queues.entries())) {
    // Expire stale entries first, regardless of idleness.
    // Behind a held wake nothing can go out, so nothing expires
    const held = queue.some((item) => item.heldSince)
    const fresh = queue.filter((item) => {
      if (held) return true
      const age = Date.now() - item.queuedAt
      if (age > QUEUE_TTL_MS) {
        console.warn(
          `[WakeQueue] ${item.agentName}: expiring wake for ${item.messageId} after ${Math.round(age / 1000)}s ` +
            `(message remains in the inbox)`
        )
        return false
      }
      return true
    })

    if (fresh.length === 0) {
      queues.delete(agentId)
      continue
    }
    queues.set(agentId, fresh)

    const next = fresh[0]
    if (scope === 'starting' && !isStarting(next.reason)) continue

    // Waited long enough for a session: nobody is waking this agent. From here it is an unconfirmed wake like any
    // other (it counts as the first attempt, as it did before the queue waited for sessions).
    if (isStarting(next.reason) && Date.now() - next.queuedAt > STARTING_WINDOW_MS) {
      next.reason = 'unconfirmed'
      next.attempts = Math.max(1, next.attempts)
      next.notBefore = Date.now() + RETRY_BACKOFF_MS[Math.min(next.attempts, MAX_ATTEMPTS - 1)]
      console.warn(
        `[WakeQueue] ${next.agentName}: no ready session for ${next.messageId} after ` +
          `${Math.round((Date.now() - next.queuedAt) / 1000)}s — back to the normal retries`
      )
      continue
    }

    // F116: no retries into an agent in a meeting; what it missed is in the notice when it leaves
    if (meetingOf(agentId) && !next.messageId.startsWith('meeting-')) continue
    // Two gates: the agent must be quiet, and a retry must have served its
    // backoff. Either one failing just means "not this tick".
    if (!isSessionIdle(next.sessionName)) continue
    if (Date.now() < next.notBefore) continue

    fresh.shift()
    if (fresh.length === 0) queues.delete(agentId)
    else queues.set(agentId, fresh)

    // A wake for a message the agent has already read is a re-fire, not a
    // delivery, whether it is a retry or a first attempt that waited for idle.
    // Drop it here rather than retype it into the pane.
    if (!(await stillNeedsDelivery(next))) {
      console.log(
        `[WakeQueue] ${next.agentName}: dropping wake for ${next.messageId} — already read`
      )
      continue
    }

    const waited = Math.round((Date.now() - next.queuedAt) / 1000)
    const attempt = next.attempts + 1

    try {
      const res = await notifyAgent({
        agentId: next.agentId,
        agentName: next.agentName,
        fromName: next.senderName,
        fromHost: next.senderHost || 'unknown',
        fromAddress: next.senderAddress,
        subject: next.subject,
        messageId: next.messageId,
        priority: next.priority,
        messageType: next.messageType,
        body: next.injectBody,
      })

      if (res.held) {
        if (!next.heldSince) console.log(`[WakeQueue] ${next.agentName}: holding ${next.messageId} — ${res.reason}`)
        const front = { ...next, heldSince: next.heldSince ?? Date.now(), notBefore: Date.now() + HELD_RETRY_MS }
        queues.set(agentId, [front, ...(queues.get(agentId) || [])])
        continue
      }
      // Held wakes were not recorded as handed over until now (lib/message-delivery.ts, lib/inbox-sweeper.ts)
      if (next.heldSince) {
        recordWake(agentId, next.messageId)
        next.heldSince = undefined
      }

      if (res.verified) {
        console.log(
          `[WakeQueue] ${next.agentName}: ${next.messageId} confirmed on attempt ${attempt} after ${waited}s`
        )
        continue
      }

      // Nothing was typed: the session is new and its input box is not drawn, or (for a wake that waits for a
      // session) there is still none. Not an attempt. Back to the head of this agent's queue, so its messages keep
      // their order, and look again shortly. A retry that finds no session is still a failed attempt, as before.
      if (res.pending === 'starting' || (res.pending === 'no-session' && isStarting(next.reason))) {
        const reason: WakeQueueReason = res.pending === 'no-session' ? 'asleep' : 'starting'
        queues.set(agentId, [{ ...next, reason, notBefore: Date.now() + STARTING_POLL_MS }, ...(queues.get(agentId) || [])])
        startTicker()
        continue
      }

      requeueUnconfirmed(next, attempt, res.reason || 'unconfirmed')
    } catch (err) {
      requeueUnconfirmed(next, attempt, err instanceof Error ? err.message : String(err))
    }
  }

  stopTickerIfEmpty()
}

/**
 * Put an unconfirmed attempt back in the queue with a backoff, or give up.
 *
 * Giving up is deliberate and loud. After MAX_ATTEMPTS the notification is not
 * going to start working, and continuing to retype into the pane every ten
 * minutes is worse than stopping. The message itself is never lost — it has
 * been in the agent's inbox since before the first attempt.
 */
function requeueUnconfirmed(item: QueuedWake, attempt: number, why: string): void {
  if (attempt >= MAX_ATTEMPTS) {
    console.error(
      `[WakeQueue] ${item.agentName}: GIVING UP on ${item.messageId} after ${attempt} attempts (${why}). ` +
        `The message is still in the inbox; the agent was never confirmed to have seen it.`
    )
    return
  }
  const depth = enqueueWake({ ...item, reason: 'unconfirmed', attempts: attempt })
  console.warn(
    `[WakeQueue] ${item.agentName}: ${item.messageId} unconfirmed on attempt ${attempt} (${why}) — ` +
      `retrying, queue depth ${depth}`
  )
}

/** Since when the typing guard holds this agent's wakes, or undefined. */
export function wakesHeldSince(agentId: string): number | undefined {
  return queues.get(agentId)?.find((q) => q.heldSince)?.heldSince
}

/** Pending wake count for an agent (0 if none). Exposed for status/UI. */
export function pendingWakeCount(agentId: string): number {
  return queues.get(agentId)?.length ?? 0
}

/** Total pending wakes across all agents. */
export function totalPendingWakes(): number {
  let total = 0
  for (const q of Array.from(queues.values())) total += q.length
  return total
}

export interface PendingWakeView {
  agentId: string
  agentName: string
  messageId: string
  subject: string
  from: string
  reason: WakeQueueReason
  attempts: number
  waitingMs: number
  retryInMs: number
}

/**
 * Snapshot of everything still waiting, newest state first.
 *
 * This is the operator-facing answer to "did that message actually get
 * through?". A row here means the message is on disk but no route has proved
 * the agent saw it yet — the state that used to be invisible.
 */
export function pendingWakes(): PendingWakeView[] {
  const now = Date.now()
  const rows: PendingWakeView[] = []
  for (const queue of Array.from(queues.values())) {
    for (const item of queue) {
      rows.push({
        agentId: item.agentId,
        agentName: item.agentName,
        messageId: item.messageId,
        subject: item.subject,
        from: senderLabel({ address: item.senderAddress, name: item.senderName, host: item.senderHost }),
        reason: item.reason,
        attempts: item.attempts,
        waitingMs: now - item.queuedAt,
        retryInMs: Math.max(0, item.notBefore - now),
      })
    }
  }
  return rows.sort((a, b) => b.waitingMs - a.waitingMs)
}

/** Test seam: drop all queued state and stop the ticker. */
export function __resetWakeQueue(): void {
  queues.clear()
  stopTicker()
  wq.flushing = false
  wq.lastFullFlushAt = 0
}
