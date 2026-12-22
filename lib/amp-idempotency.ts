/**
 * Safe retries of POST /v1/route and /v1/federation/deliver (AMP 04 "Idempotency", 06, 08): a sender that got no answer sends the same request again
 * with the same idempotency_key and gets the first answer, not a second message. One small file per key, so a restart
 * does not forget it. A refused or failed request leaves nothing, so its retry can succeed.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canonicalStringify } from '@/lib/amp-canonical-json'

const KEEP_MS = 7 * 24 * 60 * 60 * 1000 // at least 24 hours; 7 days matches the relay queue
const PRUNE_EVERY_MS = 60 * 60 * 1000

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const dir = () => path.join(os.homedir(), '.aimaestro', 'amp', 'idempotency')

let lastPrune = 0
function prune(): void {
  if (Date.now() - lastPrune < PRUNE_EVERY_MS) return
  lastPrune = Date.now()
  for (const f of fs.readdirSync(dir())) {
    const file = path.join(dir(), f)
    try { if (Date.now() - fs.statSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file) } catch { /* removed meanwhile */ }
  }
}

const running = new Map<string, Promise<unknown>>()

/** Run `send` unless this sender already used `key`: then the first answer, or 'conflict' when the request differs. */
export async function sendOnce<T extends { status: number }>(sender: string, key: string, request: unknown, send: () => Promise<T>): Promise<T | 'conflict'> {
  // Per sender: another agent's key must neither show its answer nor swallow this message
  const id = sha(`${sender}\n${key}`)
  const file = path.join(dir(), `${id}.json`)
  const hash = sha(canonicalStringify(request))
  while (running.has(id)) await running.get(id)!.catch(() => undefined)
  let saved: { hash: string; result: T; at: number } | null = null
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* not used yet */ }
  if (saved && Date.now() - saved.at < KEEP_MS) return saved.hash === hash ? saved.result : 'conflict'

  const run = send()
  running.set(id, run)
  try {
    const result = await run
    if (result.status >= 200 && result.status < 300) {
      // The message is accepted: a full disk must not turn that into an error, which would make the sender retry
      try {
        fs.mkdirSync(dir(), { recursive: true })
        fs.writeFileSync(`${file}.tmp`, JSON.stringify({ hash, result, at: Date.now() }), { mode: 0o600 })
        fs.renameSync(`${file}.tmp`, file)
        prune()
      } catch (err) { console.error('[AMP Route] idempotency key not stored:', (err as Error).message) }
    }
    return result
  } finally {
    running.delete(id)
  }
}
