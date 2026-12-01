/**
 * Which messages have already been handed to a wake route, and when.
 *
 * Three things wake an agent for a message: the routing-time push
 * (lib/message-delivery.ts), the per-agent 5-minute poll (lib/agent.ts) and the
 * host-wide inbox sweeper (lib/inbox-sweeper.ts). A wake costs a paid turn, so
 * they must agree on "this message was already handed over". This is that
 * record. It is a memory aid, never a gate on delivery: when it is missing or
 * unreadable the sweeper starts clean (and baselines, see `isFirstRun`).
 *
 * Persisted to ~/.aimaestro/wake-state.json (AIM_WAKE_STATE_FILE overrides it)
 * so a restart does not wake every unread message again. Disabled under vitest
 * unless a file is named.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

export interface WakeRecord {
  /** First time any path handed this message to a wake route (ms). */
  firstWake: number
  /** Most recent hand-off (ms). */
  lastWake: number
  /** Hand-offs so far, across every path. */
  count: number
}

const KEEP_MS = 14 * 24 * 60 * 60 * 1000
/** Wait before handing the same message over again, indexed by hand-offs so far minus one. */
export const REHAND_BACKOFF_MS = [15 * 60_000, 60 * 60_000]
/** Hand-offs per message across every path (push, poll, sweeper). */
export const MAX_HANDOFFS = REHAND_BACKOFF_MS.length + 1

// One record per process: server.mjs (tsx) and Next load their own copy of this module, and every wake path must see the same hand-offs
const st: { records: Map<string, WakeRecord> | null; firstRun: boolean; saveTimer: ReturnType<typeof setTimeout> | null } =
  ((globalThis as Record<string, unknown>).__aimWakeState as never) || ((globalThis as Record<string, unknown>).__aimWakeState = { records: null, firstRun: false, saveTimer: null }) as never

function filePath(): string {
  return process.env.AIM_WAKE_STATE_FILE || path.join(os.homedir(), '.aimaestro', 'wake-state.json')
}

function persistent(): boolean {
  return !process.env.VITEST || !!process.env.AIM_WAKE_STATE_FILE
}

/**
 * One message, one key, whichever path names it. The AMP envelope id is
 * `msg_<time>_<rand>`, but the message list (lib/messageQueue.ts) hands out
 * `msg-<time>-<rand>`. The routing push records the first, the sweeper and the
 * poll the second; without this the push's record never matched and a message
 * the push had woken could be woken again by the sweeper.
 */
export function canonicalMessageId(messageId: string): string {
  return messageId.replace(/_/g, '-')
}

function key(agentId: string, messageId: string): string {
  return `${agentId}:${canonicalMessageId(messageId)}`
}

function load(): Map<string, WakeRecord> {
  if (st.records) return st.records
  st.records = new Map()
  if (!persistent()) return st.records
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(), 'utf-8')) as Record<string, WakeRecord>
    const cutoff = Date.now() - KEEP_MS
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v.lastWake === 'number' && v.lastWake > cutoff) st.records.set(k, v)
    }
  } catch (err) {
    // No file yet (first run) or it is corrupt: start clean. Either way the
    // sweeper must not treat every old unread message as new.
    st.firstRun = true
  }
  return st.records
}

function scheduleSave() {
  if (!persistent() || st.saveTimer) return
  st.saveTimer = setTimeout(() => {
    st.saveTimer = null
    try {
      const dir = path.dirname(filePath())
      fs.mkdirSync(dir, { recursive: true })
      const tmp = `${filePath()}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(load())))
      fs.renameSync(tmp, filePath())
    } catch {
      // Best effort: a lost write costs at most one repeated wake after a restart.
    }
  }, 2000)
  st.saveTimer.unref?.()
}

/**
 * True once, on the first call after a start that found no usable state file.
 * The sweeper uses it to baseline whatever is unread at that moment.
 */
export function takeFirstRun(): boolean {
  load()
  const was = st.firstRun
  st.firstRun = false
  return was
}

export function getWakeRecord(agentId: string, messageId: string): WakeRecord | undefined {
  return load().get(key(agentId, messageId))
}

/** Record that a wake route was handed this message (any path). */
export function recordWake(agentId: string, messageId: string, now = Date.now()): WakeRecord {
  const map = load()
  const k = key(agentId, messageId)
  const prev = map.get(k)
  const next: WakeRecord = prev
    ? { ...prev, lastWake: now, count: prev.count + 1 }
    : { firstWake: now, lastWake: now, count: 1 }
  map.set(k, next)
  scheduleSave()
  return next
}

/**
 * Mark a message as seen without waking anything. Used for the first-run
 * baseline: `count` is set to `count` so the sweeper's attempt cap treats the
 * message as already used up.
 */
export function baselineMessage(agentId: string, messageId: string, count: number, now = Date.now()): void {
  const map = load()
  const k = key(agentId, messageId)
  if (map.has(k)) return
  map.set(k, { firstWake: now, lastWake: now, count })
  scheduleSave()
}

export function __resetWakeState(): void {
  st.records = null
  st.firstRun = false
  if (st.saveTimer) {
    clearTimeout(st.saveTimer)
    st.saveTimer = null
  }
}

/** Has this message never been handed over, or has its backoff passed and the cap not been reached? Every path that wakes for a message asks this. */
export function handOverDue(agentId: string, messageId: string, now = Date.now()): boolean {
  const rec = getWakeRecord(agentId, messageId)
  if (!rec) return true
  if (rec.count >= MAX_HANDOFFS) return false
  return now - rec.lastWake >= REHAND_BACKOFF_MS[Math.min(rec.count - 1, REHAND_BACKOFF_MS.length - 1)]
}
