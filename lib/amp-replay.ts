/**
 * AMP replay protection for the federation deliver path (AMP 06 "Retried Deliver Requests", 07 "Replay Protection").
 *
 * A provider that could not reach us keeps a message and sends it again for up to 7 days, so the age of the envelope is
 * no reason to refuse it: the freshness of the request is X-AMP-Timestamp (lib/amp-federation-auth.ts). What stops a
 * replay is the id of each message we ACCEPTED, kept per recipient until the message's lifetime ends. A refused or
 * failed message leaves no trace, so its retry can succeed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
const FUTURE_MS = 60 * 1000 // clock-skew tolerance

export type ReplayReason = 'duplicate_message' | 'message_expired' | 'timestamp_expired' | 'invalid_field'
type Seen = Record<string, number> // "<recipient> <message id>" -> when it may be forgotten (ms)

function seenPath(): string {
  const root = process.env.AIMAESTRO_REPLAY_DIR || path.join(os.homedir(), '.aimaestro', 'amp')
  return path.join(root, 'seen-messages.json')
}
function load(): Seen {
  try { return JSON.parse(fs.readFileSync(seenPath(), 'utf8')) } catch { return {} }
}
let saveSeq = 0
function save(s: Seen): void {
  const p = seenPath()
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const tmp = `${p}.tmp-${process.pid}-${saveSeq++}`
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2))
  fs.renameSync(tmp, p)
}

const running = new Map<string, Promise<unknown>>()

/**
 * Run `accept` for a message unless it was accepted before or its lifetime is over, and remember it only when
 * `accept` ends with a 2xx status. The same message arriving twice at once waits for the first.
 */
export async function acceptOnce<T extends { status: number }>(
  message: { id: string; to: string; timestamp: string; expires_at?: string },
  accept: () => Promise<T>,
): Promise<T | { refused: ReplayReason }> {
  const sent = Date.parse(message.timestamp)
  if (Number.isNaN(sent)) return { refused: 'invalid_field' }
  if (sent - Date.now() > FUTURE_MS) return { refused: 'timestamp_expired' }
  const asked = message.expires_at ? Date.parse(message.expires_at) : NaN
  const ends = Math.min(sent + LIFETIME_MS, Number.isNaN(asked) ? Infinity : asked)
  if (ends <= Date.now()) return { refused: 'message_expired' }

  const key = `${message.to.toLowerCase()} ${message.id}`
  while (running.has(key)) await running.get(key)!.catch(() => undefined)
  const seen = load()
  // Before 0.107.149 the key was the bare id and the value the time it was first seen
  if (seen[key] !== undefined || seen[message.id] !== undefined) return { refused: 'duplicate_message' }

  const run = accept()
  running.set(key, run)
  try {
    const result = await run
    if (result.status >= 200 && result.status < 300) {
      const now = Date.now()
      const kept = Object.entries(load()).filter(([k, t]) => (k.includes(' ') ? t : t + LIFETIME_MS) > now)
      save({ ...Object.fromEntries(kept), [key]: ends })
    }
    return result
  } finally {
    running.delete(key)
  }
}
