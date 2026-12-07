/**
 * The browser side of the page feeds (services/mesh-feeds-service.ts): ask this page's own host once for a feed.
 * It answers for itself and for every peer: from /mesh, or (a peer off the mesh) by asking that peer itself, once
 * for all pages, with a backoff. The page never asks another host (F107). Each host's result has the same shape
 * the per-host route always gave, so the hooks keep their own logic.
 */
import { isSelfHost } from '@/lib/host-kind'
import type { Host } from '@/types/host'

export interface HostAnswer<T> { host: Host; base: string; ok: boolean; data: T | null }

type FeedView<T> = { self: T; peers: Array<{ hostId: string; data: T }>; absent?: string[] }

export async function fetchFeedFromHosts<T>(hosts: Host[], feed: string, _path: string, timeoutMs = 8000, opts: { missingIsEmpty?: boolean } = {}): Promise<HostAnswer<T>[]> {
  const targets: Host[] = hosts.length > 0
    ? hosts.filter(h => h.enabled !== false)
    : [{ id: 'local', name: 'This host', url: '', isSelf: true } as Host]
  let own: FeedView<T> | null = null
  try {
    const res = await fetch(`/api/mesh/${feed}`, { signal: AbortSignal.timeout(timeoutMs) })
    if (res.ok) own = await res.json()
  } catch { /* this host did not answer: every host reads as unreachable this round */ }
  return answersFrom(targets, own, opts)
}

/** Each host's answer from the own host's feed view: missing means unreachable (or, `missingIsEmpty`, an older host) */
export function answersFrom<T>(targets: Host[], own: FeedView<T> | null, opts: { missingIsEmpty?: boolean } = {}): HostAnswer<T>[] {
  const peers = new Map((own?.peers || []).map(p => [p.hostId, p.data]))
  const absent = new Set(own?.absent || [])
  return targets.map((host): HostAnswer<T> => {
    const self = isSelfHost(host)
    const base = self ? '' : host.url.replace(/\/$/, '')
    if (self) return { host, base, ok: !!own, data: own ? own.self : null }
    if (peers.has(host.id)) return { host, base, ok: true, data: peers.get(host.id) as T }
    // A host that has not been updated yet may not have the feed: it holds no records, it is not down
    if (absent.has(host.id) && opts.missingIsEmpty) return { host, base, ok: true, data: null }
    return { host, base, ok: false, data: null }
  })
}
