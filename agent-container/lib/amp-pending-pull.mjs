/**
 * One pull of an AMP relay queue (AMP 05 pickup, 08 acknowledgement), shared by the agent server
 * (agent-container/agent-server.js, pulling from its own host) and the full host (lib/external-pull.ts, pulling an
 * agent's outside registrations). docs/design/full-host-external-pull.md section 4.1.
 *
 * The cycle knows nothing about inboxes: each side passes its own `intake` (message -> 'written' | 'present' |
 * 'refused' | 'retry') and its own `ack` (ids -> resolves, or throws). Only written, present and refused ids are
 * acknowledged, and only after the intake returned, so no id is acknowledged before its file is on disk. A `retry`
 * message stays at the provider.
 *
 * Errors carry the phase and the HTTP status only: never the URL's query, a header or the key.
 *
 * agent-container/lib/amp-pending-pull.mjs is a byte-identical copy (the image is built from that folder);
 * tests/agent-container-libs.test.ts fails when they drift.
 */

import fs from 'fs/promises'
import { constants as FS } from 'fs'
import path from 'path'
import crypto from 'crypto'

export const OUTCOMES = ['written', 'present', 'refused', 'retry']

export class PullError extends Error {
  /** @param {string} message @param {{ phase: 'pending' | 'ack', status?: number, retryAfterMs?: number }} info */
  constructor(message, info) {
    super(message)
    this.name = 'PullError'
    this.phase = info.phase
    this.status = info.status
    this.retryAfterMs = info.retryAfterMs
  }
}

/** Retry-After in ms (seconds or an HTTP date), or undefined */
export function retryAfterMs(value, now = Date.now()) {
  if (!value) return undefined
  const s = Number(value)
  if (Number.isFinite(s) && s >= 0) return s * 1000
  const t = Date.parse(value)
  return Number.isFinite(t) ? Math.max(0, t - now) : undefined
}

/** The body as text, never more than maxBytes read (a PullError past it) */
export async function readBounded(res, maxBytes) {
  if (!Number.isFinite(maxBytes) || !res.body) return res.text()
  if (Number(res.headers.get('content-length')) > maxBytes) {
    await res.body.cancel().catch(() => {})
    throw new PullError('pending: answer too large', { phase: 'pending', status: res.status })
  }
  const chunks = []
  let n = 0
  for await (const c of res.body) {
    n += c.length
    if (n > maxBytes) throw new PullError('pending: answer too large', { phase: 'pending', status: res.status })
    chunks.push(c)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Pull up to `rounds` pages of `limit` messages from `<base>/messages/pending`. Resolves the counts per outcome
 * and `acknowledged`; rejects with a PullError on a network, HTTP or ack error. Whatever was taken in before the
 * error stays taken in and unacknowledged, and the next pull finds it again (the intake answers 'present').
 * An `ack` that throws becomes PullError({ phase: 'ack', status }) when it carries a numeric `status`.
 *
 * `stuck` counts taken-in messages whose id cannot be acknowledged (not a string, empty, longer than 256
 * characters, '.' or '..'): they stay at the provider. A page of only such messages ends the pull (logged once per
 * base), as re-reading it would return the same page; mail behind it waits until the provider drops them.
 */
export async function pullPending({ base, apiKey, intake, ack, limit = 50, rounds = 4, maxBytes = Infinity, timeoutMs = 10_000, fetchImpl = fetch, log = console.warn }) {
  const result = { written: 0, present: 0, refused: 0, retry: 0, acknowledged: 0, stuck: 0 }
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }
  for (let round = 0; round < rounds; round++) {
    let res
    try {
      res = await fetchImpl(`${base}/messages/pending?limit=${limit}`, { headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    } catch (err) {
      const code = err && err.cause && typeof err.cause.code === 'string' ? ` (${err.cause.code})` : ''
      throw new PullError(`pending: ${err && err.name === 'TimeoutError' ? 'timed out' : 'network error'}${code}`, { phase: 'pending' })
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new PullError(`pending: HTTP ${res.status}`, { phase: 'pending', status: res.status, retryAfterMs: retryAfterMs(res.headers.get('retry-after')) })
    }
    let data
    try { data = JSON.parse(await readBounded(res, maxBytes)) } catch (err) {
      if (err instanceof PullError) throw err
      throw new PullError('pending: unreadable answer', { phase: 'pending', status: res.status })
    }
    const messages = Array.isArray(data && data.messages) ? data.messages : []
    const remaining = Number(data && data.remaining) || 0
    const ids = []
    let stuck = 0
    for (const m of messages) {
      let outcome
      try { outcome = await intake(m) } catch { outcome = 'retry' }
      if (!OUTCOMES.includes(outcome)) outcome = 'retry'
      result[outcome]++
      const id = m && m.envelope && m.envelope.id
      if (outcome === 'retry') continue
      if (ackableId(id)) ids.push(id)
      else stuck++
    }
    result.stuck += stuck
    if (messages.length && stuck === messages.length) {
      if (!stuckLogged.has(base)) {
        stuckLogged.add(base)
        log(`[AMP pull] ${originOf(base)}: ${stuck} messages at the head of the queue have ids that cannot be acknowledged (empty, not a string, longer than 256 characters, '.' or '..'); later mail waits until the provider drops them`)
      }
      break
    }
    if (ids.length) {
      try { await ack(ids) } catch (err) {
        if (err instanceof PullError) throw err
        // Only the status: an ack's own error text is not trusted to be free of a URL or header
        const status = err && Number.isInteger(err.status) ? err.status : undefined
        throw new PullError(`ack: ${status ? `HTTP ${status}` : 'failed'}`, { phase: 'ack', status })
      }
      result.acknowledged += ids.length
    }
    if (!remaining || !ids.length) break
  }
  return result
}

const stuckLogged = new Set()

/** A string id an ack can name: up to 256 characters, and not '.' or '..' (in a URL path those name another path) */
export function ackableId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 256 && id !== '.' && id !== '..'
}

/** Only the origin, never a path, query or key */
function originOf(base) {
  try { return new URL(base).origin } catch { return 'provider' }
}

/** One run per key at a time: a call while one runs gets the same promise (the agent server's `pulling`) */
export function joinInFlight(inFlight, key, run) {
  const current = inFlight.get(key)
  if (current) return current
  const p = Promise.resolve().then(run).finally(() => { if (inFlight.get(key) === p) inFlight.delete(key) })
  inFlight.set(key, p)
  return p
}

/**
 * Write `data` to `file` only if no file has that name: a temp file in the same folder, fsync, then link() to the
 * final name (fails when it exists), then fsync the folder. Resolves true when written, false when the file was
 * already there; throws any other error (the caller treats it as retry). Never replaces a file.
 */
export async function writeNewFile(file, data, mode = 0o600) {
  const dir = path.dirname(file)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
  const fh = await fs.open(tmp, 'wx', mode)
  try {
    try { await fh.writeFile(data); await fh.sync() } finally { await fh.close() }
    try {
      await fs.link(tmp, file)
    } catch (err) {
      if (err.code === 'EEXIST') return false
      // A file system without hard links: still create-only, though not atomic in content
      if (err.code !== 'EPERM' && err.code !== 'ENOTSUP' && err.code !== 'EOPNOTSUPP') throw err
      try { await fs.copyFile(tmp, file, FS.COPYFILE_EXCL) } catch (e) { if (e.code === 'EEXIST') return false; throw e }
      const copy = await fs.open(file, 'r+')
      try { await copy.sync() } finally { await copy.close() }
    }
  } finally {
    await fs.rm(tmp, { force: true })
  }
  try { const d = await fs.open(dir, 'r'); try { await d.sync() } finally { await d.close() } } catch { /* a folder fsync is not offered everywhere */ }
  return true
}
