/**
 * Store and forward between hosts (F089 step 2, B034). A message for an agent or a person whose home host does not
 * answer is kept here by the sender's host and forwarded again until that host takes it. It is reported as queued,
 * never as delivered. Messages are already signed, so a later forward sends exactly what was routed.
 *
 * One file per message in ~/.aimaestro/outbox/. A host that answers with a 4xx (gone, refused) ends the attempt: the
 * file moves to outbox/failed/. After AMP_RELAY_TTL_DAYS it moves to outbox/expired/. Both are kept so "never arrived"
 * stays visible.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AMP_RELAY_TTL_DAYS } from '@/lib/types/amp'

export interface OutboxItem {
  id: string
  hostId: string
  /** What the remote route takes as the recipient: the agent's name, or p-<id> for a person */
  recipient: string
  /** The agent the sending host chose (B061): the receiving host delivers to it and does not choose again */
  agentId?: string
  envelope: Record<string, unknown>
  body: Record<string, unknown>
  senderPublicPem?: string
  queuedAt: number
  attempts: number
  nextAt: number
  lastError?: string
}

export interface ForwardOutcome { ok: boolean; status?: number; error?: string }
export type Forward = (item: OutboxItem) => Promise<ForwardOutcome>

const dirOf = (home = os.homedir()) => path.join(home, '.aimaestro', 'outbox')
const safe = (id: string) => id.replace(/[^A-Za-z0-9_.-]/g, '_')
const MAX_WAIT_MS = 30 * 60_000

/** The wait before the next attempt: 1 min, doubling, at most 30 min */
export const backoffMs = (attempts: number) => Math.min(MAX_WAIT_MS, 60_000 * 2 ** Math.max(0, attempts - 1))

export function enqueue(item: Omit<OutboxItem, 'queuedAt' | 'attempts' | 'nextAt'>, now = Date.now(), home?: string): OutboxItem {
  const full: OutboxItem = { ...item, queuedAt: now, attempts: 0, nextAt: now + backoffMs(1) }
  const dir = dirOf(home)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${safe(item.id)}.json`), JSON.stringify(full), { mode: 0o600 })
  return full
}

export function listOutbox(home?: string): OutboxItem[] {
  const dir = dirOf(home)
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')) } catch { return [] }
  const out: OutboxItem[] = []
  for (const f of files) {
    try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) } catch { /* half-written: next pass */ }
  }
  return out
}

function moveTo(folder: 'failed' | 'expired', item: OutboxItem, home?: string) {
  const from = path.join(dirOf(home), `${safe(item.id)}.json`)
  const to = path.join(dirOf(home), folder)
  fs.mkdirSync(to, { recursive: true })
  fs.writeFileSync(path.join(to, `${safe(item.id)}.json`), JSON.stringify(item), { mode: 0o600 })
  fs.rmSync(from, { force: true })
}

let running = false

/** One pass: forward what is due. Never two passes at once */
export async function retryOutbox(forward: Forward, now = Date.now(), home?: string): Promise<{ delivered: number; failed: number; expired: number; waiting: number }> {
  const counts = { delivered: 0, failed: 0, expired: 0, waiting: 0 }
  if (running) return counts
  running = true
  try {
    for (const item of listOutbox(home)) {
      if (now - item.queuedAt > AMP_RELAY_TTL_DAYS * 86_400_000) { moveTo('expired', item, home); counts.expired++; continue }
      if (item.nextAt > now) { counts.waiting++; continue }
      const r = await forward(item)
      if (r.ok) {
        fs.rmSync(path.join(dirOf(home), `${safe(item.id)}.json`), { force: true })
        console.log(`[Outbox] ${item.id} reached ${item.hostId} after ${item.attempts + 1} attempt(s)`)
        counts.delivered++
        continue
      }
      const next = { ...item, attempts: item.attempts + 1, lastError: r.error, nextAt: now + backoffMs(item.attempts + 2) }
      if (r.status && r.status >= 400 && r.status < 500) {
        moveTo('failed', next, home)
        console.warn(`[Outbox] ${item.id} refused by ${item.hostId}: ${r.error}`)
        counts.failed++
        continue
      }
      fs.writeFileSync(path.join(dirOf(home), `${safe(item.id)}.json`), JSON.stringify(next), { mode: 0o600 })
      counts.waiting++
    }
  } finally {
    running = false
  }
  return counts
}
