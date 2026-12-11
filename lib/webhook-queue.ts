/**
 * The events that wait for a webhook (docs/design/webhook-events.md): one file per event, sent in order, one at a time,
 * and kept until the receiver takes it, so neither a receiver that is down nor a restart here loses one.
 *
 * ~/.aimaestro/webhook-queue/<webhook id>/<sequence>.json is the exact body to send; `sequence` holds the last number.
 * In server.mjs and in Next's own copy of this module the sender state is the same object (globalThis).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

export type SendResult = 'sent' | 'retry' | 'refused'
export type Send = (webhookId: string, body: string) => Promise<SendResult>

export const MAX_QUEUED = 1000
export const MAX_AGE_MS = 24 * 60 * 60_000
const RETRY_MS = [30_000, 2 * 60_000, 10 * 60_000]

interface Sender { sending: boolean; failures: number; timer: ReturnType<typeof setTimeout> | null }
const g = globalThis as unknown as { _webhookSenders?: Map<string, Sender> }
const senders = (g._webhookSenders ??= new Map<string, Sender>())

const root = () => path.join(os.homedir(), '.aimaestro', 'webhook-queue')
const dirOf = (webhookId: string) => path.join(root(), webhookId)

function queued(webhookId: string): string[] {
  try { return fs.readdirSync(dirOf(webhookId)).filter(f => /^\d+\.json$/.test(f)).sort() } catch { return [] }
}

export const pendingCount = (webhookId: string): number => queued(webhookId).length

/** Puts an event in a webhook's queue; `body` gets the sequence number. Throws when the disk refuses. */
export function enqueue(webhookId: string, body: (sequence: number) => unknown): void {
  const dir = dirOf(webhookId)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const last = path.join(dir, 'sequence')
  let stored = 0
  try { stored = Number(fs.readFileSync(last, 'utf8')) || 0 } catch { /* the first event */ }
  const files = queued(webhookId)
  // The larger of the two: a crash can leave the number behind its files
  const sequence = Math.max(stored, parseInt(files.at(-1) ?? '0', 10)) + 1
  fs.writeFileSync(last, String(sequence), { mode: 0o600 })
  const file = path.join(dir, `${String(sequence).padStart(12, '0')}.json`)
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(body(sequence)), { mode: 0o600 })
  fs.renameSync(`${file}.tmp`, file)
  for (const f of files.slice(0, Math.max(0, files.length + 1 - MAX_QUEUED))) fs.rmSync(path.join(dir, f), { force: true })
}

export function dropQueue(webhookId: string): void {
  const s = senders.get(webhookId)
  if (s?.timer) clearTimeout(s.timer)
  senders.delete(webhookId)
  fs.rmSync(dirOf(webhookId), { recursive: true, force: true })
}

/** Sends what waits, unless it is being sent or waits for its next try. Never throws. */
export async function sendQueued(webhookId: string, send: Send): Promise<void> {
  const s = senders.get(webhookId) ?? { sending: false, failures: 0, timer: null }
  senders.set(webhookId, s)
  if (s.sending || s.timer) return
  s.sending = true
  try {
    for (let name = queued(webhookId)[0]; name; name = queued(webhookId)[0]) {
      const file = path.join(dirOf(webhookId), name)
      const body = fs.readFileSync(file, 'utf8')
      const result = tooOld(body) ? 'refused' : await send(webhookId, body)
      if (senders.get(webhookId) !== s) return // the webhook was deleted meanwhile
      if (result === 'retry') {
        const wait = RETRY_MS[Math.min(s.failures++, RETRY_MS.length - 1)]
        s.timer = setTimeout(() => { s.timer = null; void sendQueued(webhookId, send) }, wait)
        s.timer.unref?.()
        return
      }
      s.failures = 0
      fs.rmSync(file, { force: true })
    }
  } catch (error) {
    console.error(`[Webhooks] Queue of ${webhookId}:`, (error as Error).message)
  } finally {
    s.sending = false
  }
}

/** Also true for a file that cannot be read: it would hold up the rest */
function tooOld(body: string, now = Date.now()): boolean {
  try { return !(now - Date.parse(JSON.parse(body).timestamp) < MAX_AGE_MS) } catch { return true }
}
