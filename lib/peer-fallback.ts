/**
 * A peer that is not on /mesh (down, or an older version) is asked by THIS host, once for every open page, with a
 * backoff: pages never probe other hosts themselves (F107). Only local-only routes are asked (`/api/agents`,
 * `/api/mesh/<feed>?local=1`), so a fallback never fans out again.
 */
import type { Host } from '@/types/host'

export type PeerAnswer = { ok: true; status: number; data: any } | { ok: false; status?: number }

const FRESH_MS = 10_000        // a good answer is reused this long
const RETRY_MIN_MS = 30_000    // a failure waits this long, doubling
const RETRY_MAX_MS = 5 * 60_000

type Entry = { at: number; answer: PeerAnswer; wait: number; pending?: Promise<PeerAnswer> }
const g = globalThis as typeof globalThis & { _peerFallback?: Map<string, Entry> }
// One cache for the server.mjs copy and the Next.js copy of this module
const cache = g._peerFallback ?? (g._peerFallback = new Map())

/**
 * How long a page's request waits for a peer. The ask goes on to its own timeout and its answer is kept for the next
 * page. Without this, a down peer (8 s timeout) held this host's own agent list past the page's 8 s timeout after
 * every restart and every backoff: the page then showed all of this host's agents as Unknown (2026-12-07).
 */
const WAIT_MS = 2_000

export async function askPeer(host: Host, path: string, opts: { timeoutMs?: number; waitMs?: number; now?: () => number; fetchImpl?: typeof fetch } = {}): Promise<PeerAnswer> {
  const now = opts.now ?? Date.now
  const key = `${host.id}|${path}`
  const e = cache.get(key)
  let pending = e?.pending
  if (!pending) {
    if (e && now() - e.at < (e.answer.ok ? FRESH_MS : e.wait)) return e.answer
    pending = (async (): Promise<PeerAnswer> => {
      let answer: PeerAnswer
      try {
        const res = await (opts.fetchImpl ?? fetch)(`${host.url.replace(/\/$/, '')}${path}`, { signal: AbortSignal.timeout(opts.timeoutMs ?? 6000) })
        // 404: the peer is up but has no such route (older version); the caller decides what that means
        answer = res.ok ? { ok: true, status: res.status, data: await res.json() } : { ok: false, status: res.status }
      } catch {
        answer = { ok: false }
      }
      const wait = answer.ok || answer.status === 404 ? RETRY_MIN_MS : Math.min(RETRY_MAX_MS, Math.max(RETRY_MIN_MS, (e?.wait ?? 0) * 2))
      cache.set(key, { at: now(), answer, wait })
      return answer
    })()
    cache.set(key, { ...(e ?? { at: 0, answer: { ok: false }, wait: 0 }), pending })
  }
  // Out of time: the last answer (a peer that was up stays listed while it is asked again), else not reachable
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<PeerAnswer>(resolve => { timer = setTimeout(() => resolve(e?.answer ?? { ok: false }), opts.waitMs ?? WAIT_MS) })
  try { return await Promise.race([pending, late]) } finally { clearTimeout(timer) }
}

/** For tests */
export function resetPeerFallback() { cache.clear() }
