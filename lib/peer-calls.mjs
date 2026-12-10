/**
 * Calls to another host that asks for an access token (F058, B047). hosts.json holds that host's token; it is added
 * here, once for every call, and never reaches the browser.
 *
 * - installPeerTokens: every fetch this server makes to a configured host carries that host's token.
 * - forwardToPeer: a dashboard request passed on to the agent's host. A host that holds a peer's token lets whoever can
 *   open its own dashboard reach that peer, as its terminals already do (docs/ACCESS-MODES.md).
 */
import http from 'http'
import https from 'https'
import { hostAuthHeaders } from './access-token.mjs'

const originOf = (url) => { try { return new URL(url).origin } catch { return null } }

/** The Authorization header for a call to `url`, when it is one of `hosts` and that host has a token; {} otherwise */
export function peerTokenHeaders(url, hosts) {
  const origin = originOf(url)
  const host = origin && hosts.find((h) => h.token && h.enabled !== false && originOf(h.url) === origin)
  return host ? hostAuthHeaders(host, origin) : {}
}

/** Wraps globalThis.fetch once. A call that already has an Authorization header keeps its own */
export function installPeerTokens(getHosts) {
  if (globalThis.__aimPeerTokens) return
  globalThis.__aimPeerTokens = true
  const original = globalThis.fetch
  globalThis.fetch = (input, init) => {
    let auth = {}
    try { auth = peerTokenHeaders(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url, getHosts()) } catch { /* hosts.json unreadable: call without */ }
    if (!auth.Authorization) return original(input, init)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    if (headers.has('authorization')) return original(input, init)
    headers.set('authorization', auth.Authorization)
    return original(input, { ...init, headers })
  }
}

/** `/api/peer/<host id>/api/...` -> that host and the path to ask it for, or null. Never a nested peer path */
export function parsePeerPath(url) {
  const m = /^\/api\/peer\/([A-Za-z0-9._-]+)(\/api\/.*)$/.exec(String(url || ''))
  if (!m) return null
  let u
  try { u = new URL(m[2], 'http://peer') } catch { return null }
  if (u.host !== 'peer' || !u.pathname.startsWith('/api/') || /^\/api\/+peer(\/|$)/i.test(u.pathname)) return null
  return { hostId: m[1], path: u.pathname + u.search }
}

// What stays here: this host's own credentials (its access cookie must not reach the peer), and what the gates of this
// host decided. The peer gets a server-to-server call and works out its own caller.
const NOT_FORWARDED = ['cookie', 'authorization', 'origin', 'sec-fetch-site', 'connection', 'x-aimaestro-caller', 'x-aimaestro-access-subject']
const NOT_RETURNED = ['set-cookie', 'connection', 'keep-alive', 'access-control-allow-origin']

/** Pass a request on to `base` (a configured host's URL) and its answer back */
export function forwardToPeer(req, res, base, path, hosts) {
  const target = new URL(path, base)
  const headers = { ...req.headers }
  for (const h of NOT_FORWARDED) delete headers[h]
  Object.assign(headers, { host: target.host, 'x-aim-forwarded': '1' }, peerTokenHeaders(target.href, hosts))
  const fail = (err) => {
    if (res.headersSent) { res.destroy(); return }
    res.writeHead(502, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: `agent's host unreachable: ${err.message}` }))
  }
  const out = (target.protocol === 'https:' ? https : http).request(target, { method: req.method, headers }, (up) => {
    const back = { ...up.headers }
    for (const h of NOT_RETURNED) delete back[h]
    // The peer's answer arrives in this dashboard's origin: a page from it (a canvas file) must not run as the dashboard
    back['content-security-policy'] = 'sandbox allow-scripts'
    back['x-content-type-options'] = 'nosniff'
    res.writeHead(up.statusCode || 502, back)
    up.on('error', fail)
    up.pipe(res)
  })
  out.on('error', fail)
  res.on('close', () => { if (!res.writableEnded) out.destroy() })
  req.pipe(out)
}
