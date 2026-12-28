/**
 * Access token (F058, backlog/F058-optional-access-token-internet.md): an opt-in shared token for an AI Maestro
 * that is reachable from the internet. Off by default: with no token set, nothing here refuses anything, and the
 * network stays the trust boundary (SECURITY.md, B005).
 *
 * With a token set, every HTTP request and every WebSocket upgrade carries it or gets 401:
 * - `Authorization: Bearer <token>` (the phone app, scripts, other hosts);
 * - the cookie `aimaestro_access` (a browser, after it typed the token once on the access page);
 * - the loopback allowance: a request from 127.0.0.1 or ::1 with no Forwarded header is the hook, the
 *   amp-*.sh scripts, the statusline, aimaestro-call.sh or the server itself, and passes. A reverse proxy on the
 *   same machine adds X-Forwarded-For, so its requests do not. `AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require` turns the
 *   allowance off for hosts whose local tools read the token file.
 * - AMP federation (`/api/v1/`, `/.well-known/`) stays open by default: those messages are signed, and another
 *   provider has no token. `AIMAESTRO_ACCESS_TOKEN_AMP=require` closes it, except: GET health, info and the well-known
 *   document (AMP 08-api: no authentication), POST federation/deliver (signed by the provider), POST register while
 *   `approvalRequired` is on, and on /api/v1/* an AMP API key that validateApiKey accepts (why 'amp-key'; an AMP-shaped
 *   Bearer there is never counted toward the slow-down). The health route is under it, so a
 *   load balancer's health check needs no token; but a caller without a credential the gate accepts gets only
 *   `{status:'healthy'}`, no agent count or version (HEALTH_FULL_HEADER, set by server.mjs).
 *
 * It is one token per instance, not user accounts: a gate, not an identity system. The identity system, when a host
 * wants one, is a module: one module may provide the `verifier` extension point (docs/SPEC-MODULES.md section 5),
 * `verify(credential, req) -> { ok, subject?, role?, why? }`. The gate asks it about a credential the shared token did
 * not match, or every credential when no shared token is set; a loaded verifier turns the gate on by itself.
 *
 * Where the token comes from: `AIMAESTRO_ACCESS_TOKEN`, else the file `~/.aimaestro/access-token` (one line,
 * mode 0600; the file wins when both are set so a rotation needs no restart of the environment). The file is read
 * again at most every 10 s, so a rotation takes effect without a restart.
 *
 * Comparison is constant time (sha256 of both sides, timingSafeEqual). Repeated WRONG tokens from one address slow
 * down: after FAILS_BEFORE_DELAY wrong tokens in FAIL_WINDOW_MS the address waits FAIL_DELAY_MS before the next
 * answer to a wrong token and gets 429. A request with no token is not counted, and a correct token always passes:
 * behind a load balancer every client shares one address, and a stranger's tokenless requests must not lock the
 * users out (review of PR 974).
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import net from 'net'

export const COOKIE = 'aimaestro_access'
/** Set by server.mjs (stripped from every request first) when the caller may read the full health body: the gate is off, or the request carries a credential the gate accepts. */
export const HEALTH_FULL_HEADER = 'x-aimaestro-health-full'
export const ACCESS_PATH = '/access'
export const LOGOUT_PATH = '/access/logout'
/** The phone app trades a one-time pairing code from the QR code (lib/connect-info.ts, v 2) for the token here */
export const PAIR_PATH = '/access/pair'
export const PAIR_TTL_MS = 10 * 60_000
const MAX_PAIR_CODES = 20
/**
 * Set by server.mjs (stripped from every request first) when `/api/v1/route` may treat X-Forwarded-From as a mesh host:
 * the gate is off, or the request passed it with the shared token or loopback (MESH_OK_WHY). Never a verifier credential: a member is not a host
 */
export const MESH_OK_HEADER = 'x-aimaestro-mesh-ok'
/** The address the request came from, for logs a person reads (the email change log, F170). Set by the server only */
export const CLIENT_ADDRESS_HEADER = 'x-aimaestro-client-address'
export const MESH_OK_WHY = new Set(['bearer', 'cookie', 'loopback'])
/** The shape of an AMP API key (lib/amp-auth.ts); the gate asks checkAmpKey about it on /api/v1/* only */
export const AMP_KEY_SHAPE = /^amp_(live|test)_sk_/
const AMP_OPEN_GETS = new Set(['/api/v1/health', '/api/v1/info', '/.well-known/agent-messaging.json'])
/**
 * Held messages (the quarantine routes): the shared token, a verifier credential, loopback or an AMP API key, in every
 * amp mode. Decoded before the match, because a router decodes a segment; one that cannot be decoded counts as held.
 */
function isHeldPath(pathname) {
  try { return /^\/api\/v1\/quarantine(\/|$)/i.test(decodeURIComponent(pathname)) } catch { return true }
}
/** Upload or download of one attachment: the signed link in the URL is the credential (AMP attachments, sections 5 and 6) */
const ATTACHMENT_CONTENT = /^\/api\/v1\/attachments\/([A-Za-z0-9_-]{1,128})\/content$/
/**
 * Refused AMP-shaped Bearers per minute, for the whole process: they are not counted per address, so this bounds the
 * work. Past it a refused one gets 429 until the minute rolls over; a valid key is never capped. Guessing is not the
 * worry: a key is 32 random bytes (lib/amp-auth.ts KEY_LENGTH).
 */
export const AMP_REFUSALS_PER_MINUTE = 300
/**
 * Remove every header the server sets for the routes (SUBJECT_HEADER, HEALTH_FULL_HEADER, MESH_OK_HEADER) that a client
 * sent itself, from headers and rawHeaders (Next may read either). server.mjs calls it first on every request and upgrade.
 */
export function stripInternalHeaders(req, names = [SUBJECT_HEADER, HEALTH_FULL_HEADER, MESH_OK_HEADER, CLIENT_ADDRESS_HEADER]) {
  for (const n of names) delete req.headers[n]
  const raw = req.rawHeaders
  if (Array.isArray(raw)) for (let i = raw.length - 2; i >= 0; i -= 2) if (names.includes(String(raw[i]).toLowerCase())) raw.splice(i, 2)
}

/** Set one of those headers for the routes, in headers and rawHeaders */
export function setInternalHeader(req, name, value) {
  req.headers[name] = value
  if (Array.isArray(req.rawHeaders)) req.rawHeaders.push(name, value)
}

/** Set by the server after the verifier accepted a credential: JSON { subject, role }. Stripped from every incoming request first */
export const SUBJECT_HEADER = 'x-aimaestro-access-subject'
export const TOKEN_FILE = () => path.join(process.env.AIMAESTRO_HOME || path.join(os.homedir(), '.aimaestro'), 'access-token')
const FILE_TTL_MS = 10_000
export const FAILS_BEFORE_DELAY = 5
export const FAIL_WINDOW_MS = 60_000
export const FAIL_DELAY_MS = 2_000
const MAX_ADDRESSES = 2000

/**
 * The token in force: the file, then env (trimmed, one line). Empty string means no token: the gate is off.
 * @param {{ env?: Record<string, string | undefined>, file?: string }} [opts]
 */
export function readToken({ env = process.env, file = TOKEN_FILE() } = {}) {
  let fromFile = ''
  try { fromFile = fs.readFileSync(file, 'utf8').split('\n')[0].trim() } catch { /* no file */ }
  if (fromFile) return fromFile
  return String(env.AIMAESTRO_ACCESS_TOKEN || '').trim()
}

/** @param {Record<string, string | undefined>} [env] */
export function loopbackMode(env = process.env) {
  return String(env.AIMAESTRO_ACCESS_TOKEN_LOOPBACK || '').trim().toLowerCase() === 'require' ? 'require' : 'allow'
}

/** @param {Record<string, string | undefined>} [env] */
export function ampMode(env = process.env) {
  return String(env.AIMAESTRO_ACCESS_TOKEN_AMP || '').trim().toLowerCase() === 'require' ? 'require' : 'open'
}

/** Constant-time equality of two strings */
export function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const ha = crypto.createHash('sha256').update(a).digest()
  const hb = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(ha, hb)
}

/** The bearer of an Authorization header, or null */
export function bearerOf(headers = {}) {
  const h = headers.authorization
  if (!h) return null
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim())
  return m ? m[1].trim() : null
}

/** One cookie's value from a Cookie header, decoded, or null */
export function cookieOf(headers = {}, name = COOKIE) {
  const raw = headers.cookie
  if (!raw) return null
  for (const part of String(raw).split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() !== name) continue
    try { return decodeURIComponent(part.slice(i + 1).trim()) } catch { return part.slice(i + 1).trim() }
  }
  return null
}

const normalise = (a) => { const s = String(a || '').toLowerCase(); return s.startsWith('::ffff:') && net.isIPv4(s.slice(7)) ? s.slice(7) : s }
export const isLoopback = (address) => { const a = normalise(address); return a === '::1' || /^127\./.test(a) }
const forwarded = (headers = {}) => !!(headers['x-forwarded-for'] || headers['forwarded'] || headers['x-real-ip'])

/**
 * Tailscale's addresses: 100.64.0.0/10 and fd7a:115c:a1e0::/48. Traffic between tailnet devices is encrypted by
 * Tailscale (WireGuard), so plain HTTP to or from one of them does not expose the token.
 * shortcut: 100.64.0.0/10 is also carrier-grade NAT space; a host does not receive carrier NAT clients directly, so
 * this is not checked against the host's own interfaces. Upgrade if a host ever sits on a carrier network.
 */
export const isTailscaleAddress = (address) => {
  const a = normalise(address)
  if (net.isIPv4(a)) { const [x, y] = a.split('.').map(Number); return x === 100 && y >= 64 && y <= 127 }
  return a.startsWith('fd7a:115c:a1e0:')
}

/**
 * THE rule for where a token may travel (docs/ACCESS-MODES.md, "Which addresses can carry the token"), for an address
 * a client is about to use: https anywhere; plain http only to this machine (localhost, 127.x, ::1) or over Tailscale
 * (a 100.64.0.0/10 or fd7a:115c:a1e0:: address, or a *.ts.net MagicDNS name). Everything else (a LAN address, a
 * public name or address over http) needs HTTPS in front. The QR code, Settings and the peer calls use this; the gate
 * uses its twin for requests, tokenTransportSafe.
 */
export function tokenSafeUrl(url) {
  let u
  try { u = new URL(String(url || '')) } catch { return false }
  if (u.protocol === 'https:' || u.protocol === 'wss:') return true
  if (u.protocol !== 'http:' && u.protocol !== 'ws:') return false
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost' || isLoopback(h) || isTailscaleAddress(h) || h.endsWith('.ts.net')
}

/**
 * How a client reaches an address, for showing the access model (Settings → Hosts): 'https', 'loopback' (this machine),
 * 'tailscale' (encrypted by Tailscale), or 'http' (plain HTTP on a LAN or the internet: no token can travel there).
 */
export function urlTransport(url) {
  let u
  try { u = new URL(String(url || '')) } catch { return 'http' }
  if (u.protocol === 'https:' || u.protocol === 'wss:') return 'https'
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (h === 'localhost' || isLoopback(h)) return 'loopback'
  return tokenSafeUrl(url) ? 'tailscale' : 'http'
}

/**
 * The same rule for a request that arrived: HTTPS (directly, or a proxy's X-Forwarded-Proto: https), or plain HTTP
 * straight from this machine or a Tailscale address. A proxy that forwards plain HTTP (it adds X-Forwarded-For but no
 * https proto) does not count: the hop before it was plain. X-Forwarded-Proto is trusted from anyone: this rule keeps an
 * honest client from sending its token in the clear by mistake; a client that lies about it only exposes its own token.
 */
export function tokenTransportSafe(req) {
  if (isSecure(req)) return true
  if (forwarded(req.headers || {})) return false
  const a = req.socket?.remoteAddress
  return isLoopback(a) || isTailscaleAddress(a)
}

/**
 * Paths the gate leaves open by default: signed AMP federation and the well-known document, the access page itself, and
 * `extra`: the verifier module's own declared routes (its sign-in pages, an OAuth callback), exact or as a prefix.
 */
export function isOpenPath(pathname, { amp = 'open', extra = [] } = {}) {
  const p = String(pathname || '')
  if (!plainPath(p)) return false
  if (p === ACCESS_PATH || p === `${ACCESS_PATH}/` || p === LOGOUT_PATH || p === PAIR_PATH) return true
  if (amp === 'open' && !isHeldPath(p) && (p.startsWith('/api/v1/') || p === '/api/v1' || p.startsWith('/.well-known/'))) return true
  for (const r of extra || []) {
    if (typeof r !== 'string' || !r.startsWith('/')) continue
    if (p === r || p.startsWith(r.endsWith('/') ? r : `${r}/`)) return true
  }
  return false
}

/**
 * True when the path is what a router serves as sent: no `.` or `..` segment, no encoded dot, slash or backslash, no
 * backslash, no empty segment. The gate opens a path by its prefix, so `/api/v1/../agents` must not count as /api/v1
 * (Next and the headless router answer 404 to it today; this keeps the gate right if a router ever resolves it).
 */
export function plainPath(p) {
  return !/(^|\/)\.{1,2}(\/|$)|%2e|%2f|%5c|\\|\/\//i.test(String(p || ''))
}

/**
 * The two paths an agent's own token opens, for that agent only (POST): its heartbeat, and its own secret request
 * (an agent on another machine asks its person for a credential through its agent server). Matched as sent, so an
 * encoded path is not one
 */
const AGENT_OWN_PATH = /^\/api\/agents\/([A-Za-z0-9_-]{1,128})\/(heartbeat|secret-requests)$/

/** The agent a forwarded call speaks for; its own token (the bearer) proves it */
export const AGENT_HEADER = 'x-aimaestro-agent'

/**
 * What an agent on another machine may ask its host with its own token, through its agent server: its own tasks,
 * reactions, chat and devices, the people it can call, and its calls. A path with an agent id is for that agent only;
 * the call and reaction routes bind the rest to the caller (callerFromHeaders). Matched as sent, so an encoded path is not one.
 */
const ID = '([A-Za-z0-9_-]{1,128})'
const AGENT_HOST_CALLS = [
  [['GET'], new RegExp(`^/api/agents/${ID}/(?:board|chat|devices)$`)],
  [['GET', 'POST'], new RegExp(`^/api/agents/${ID}/tasks$`)],
  [['PATCH', 'PUT', 'DELETE'], new RegExp(`^/api/agents/${ID}/tasks/[A-Za-z0-9_-]{1,128}$`)],
  [['POST'], new RegExp(`^/api/agents/${ID}/tasks/[A-Za-z0-9_-]{1,128}/comments(?:/[A-Za-z0-9_-]{1,128})?$`)],
  [['GET', 'POST', 'DELETE'], new RegExp(`^/api/agents/${ID}/chat/reactions$`)],
  [['POST', 'DELETE'], new RegExp(`^/api/agents/${ID}/devices/[A-Za-z0-9_.:-]{1,256}/jump$`)],
  [['POST'], new RegExp(`^/api/agents/${ID}/devices/[A-Za-z0-9_.:-]{1,256}/(?:invoke|media)$`)],
  [['GET'], /^\/api\/(?:people|people-devices)$/],
  [['POST'], /^\/api\/calls$/],
  [['GET'], /^\/api\/calls\/[A-Za-z0-9_-]{1,128}$/],
  [['POST'], /^\/api\/calls\/[A-Za-z0-9_-]{1,128}\/events$/],
]

/** null: not such a call. Else { id }: the agent in the path, or null when the path names none */
export function agentHostCall(method, pathname) {
  for (const [methods, re] of AGENT_HOST_CALLS) {
    const m = methods.includes(method) ? re.exec(pathname) : null
    if (m) return { id: m[1] ?? null }
  }
  return null
}

/** The agent this request says it speaks for, when it is one of those calls and the path names no other agent; else null */
export function claimedAgent(req) {
  const id = req.headers?.[AGENT_HEADER]
  const call = typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? agentHostCall(req.method, String(req.url || '').split('?')[0]) : null
  return call && (call.id === null || call.id === id) ? id : null
}

export const VERIFIER_TIMEOUT_MS = 5_000

/** True when the browser asked for a page (not a fetch of JSON): the answer is the access page, not JSON */
export function wantsPage(headers = {}, method = 'GET') {
  if (method !== 'GET' && method !== 'HEAD') return false
  const accept = String(headers.accept || '')
  if (headers['sec-fetch-mode'] === 'navigate' || headers['sec-fetch-dest'] === 'document') return true
  return accept.includes('text/html') && !accept.startsWith('application/json')
}

/** True when the request arrived over HTTPS, directly or through a proxy that says so */
export function isSecure(req) {
  if (req.socket?.encrypted) return true
  return String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https'
}

/**
 * Where the browser goes after the access page: a path of this origin only. A second slash or a backslash
 * (`//evil.example`, `/\\evil.example`) and control characters (`/\t/evil.example`, a CR or LF into a header) are
 * refused; the browser would resolve them elsewhere.
 */
export function safeNext(next) {
  const n = String(next || '')
  return /^\/(?![/\\])[^\x00-\x1f\x7f\\]*$/.test(n) ? n : '/'
}

/** Set-Cookie value for the browser, HttpOnly; Secure when the page came over HTTPS */
export function cookieHeader(token, { secure = false, maxAgeSecs = 180 * 24 * 3600 } = {}) {
  return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSecs}${secure ? '; Secure' : ''}`
}

export function clearCookieHeader() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
}

/**
 * The gate as the server uses it. getToken() returns the token in force ('' = off); the gate caches it for
 * FILE_TTL_MS. check(req, { upgrade }) returns { allow, why, delay }:
 *   allow: true  why: 'off' | 'open-path' | 'loopback' | 'bearer' | 'cookie' | 'verifier' | 'agent-heartbeat' | 'agent-secret-request'
 *               | 'agent-own' (an agent's own token, agentHostCall) | 'attachment-link' (amp 'require': a valid signed link, for that attachment's content only)
 *               | 'amp-key' (amp 'require', or a held-messages path: an AMP API key that checkAmpKey accepts, on /api/v1/* only)
 *   allow: false why: 'missing' | 'wrong' | 'too-many' (delay: ms the caller waits before answering 429)
 *               | 'insecure-transport' (a token over plain HTTP from a LAN or the internet: tokenTransportSafe)
 * getVerifierExpected() is true when a module on disk declares a verifier (lib/modules.mjs verifierDeclared): the gate is
 * then on from the first request, and until the module is loaded a credential the shared token does not match is
 * refused with why 'verifier-unavailable' (503 on HTTP, 401 on an upgrade), never let in.
 * @param {{ getToken?: () => string, getVerifier?: () => (null | ((credential: string, req: any) => any)), getVerifierExpected?: () => boolean, getOpenPaths?: () => string[], checkAgentBearer?: (agentId: string, bearer: string) => Promise<boolean>, checkAmpKey?: (bearer: string) => boolean | Promise<boolean>, checkAttachmentLink?: (id: string, token: string) => boolean | Promise<boolean>, getApprovalRequired?: () => boolean | Promise<boolean>, verifierTimeoutMs?: number, env?: Record<string, string | undefined>, log?: (m: string) => void, now?: () => number }} [opts]
 */
export function createAccessGate({ getToken = readToken, getVerifier = () => null, getVerifierExpected = () => false, getOpenPaths = () => [], checkAgentBearer = async () => false, checkAmpKey = () => false, checkAttachmentLink = () => false, getApprovalRequired = () => false, verifierTimeoutMs = VERIFIER_TIMEOUT_MS, env = process.env, log = (m) => console.warn(m), now = Date.now } = {}) {
  const loopback = loopbackMode(env)
  const amp = ampMode(env)
  let token = null, tokenAt = -Infinity
  const fails = new Map() // address -> { times: number[], until: number }
  let warnedPlainHttp = -Infinity
  let warnedVerifier = -Infinity
  const pairCodes = new Map() // sha256(code) -> expiry
  let ampRefused = { minute: -1, n: 0 }
  const hashCode = (c) => crypto.createHash('sha256').update(c).digest('hex')

  function current() {
    if (now() - tokenAt > FILE_TTL_MS) { token = getToken() || ''; tokenAt = now() }
    return token
  }

  function failures(address) {
    const t = now()
    let f = fails.get(address)
    if (!f) {
      if (fails.size >= MAX_ADDRESSES) fails.clear()
      f = { times: [], until: 0 }
      fails.set(address, f)
    }
    f.times = f.times.filter((x) => t - x < FAIL_WINDOW_MS)
    return f
  }

  function recordFailure(address) {
    const f = failures(address)
    f.times.push(now())
    if (f.times.length >= FAILS_BEFORE_DELAY) f.until = now() + FAIL_DELAY_MS
  }

  function presented(req) {
    const b = bearerOf(req.headers)
    if (b) return { value: b, why: 'bearer' }
    const c = cookieOf(req.headers)
    if (c) return { value: c, why: 'cookie' }
    return null
  }

  return {
    get enabled() { return !!current() || !!getVerifier() || !!getVerifierExpected() },
    /** True when a verifier is declared on disk and no module serves it yet */
    get verifierUnavailable() { return !getVerifier() && !!getVerifierExpected() },
    /**
     * The verifier module's answer for a credential, or null: no verifier, or it said no, threw or took longer than
     * verifierTimeoutMs (fail closed; logged once a minute, never with the credential)
     */
    async askVerifier(credential, req) {
      const verify = getVerifier()
      if (!verify) return null
      let timer
      try {
        const v = await Promise.race([
          Promise.resolve(verify(credential, req)),
          new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`no answer in ${verifierTimeoutMs / 1000} s`)), verifierTimeoutMs); timer.unref?.() }),
        ])
        return v && v.ok ? v : null
      } catch (err) {
        if (now() - warnedVerifier > 60_000) { warnedVerifier = now(); log(`[access-token] the verifier module failed closed: ${err?.message || err}`) }
        return null
      } finally {
        clearTimeout(timer)
      }
    },
    loopback,
    amp,
    /** True when `value` is the token in force, or the verifier accepts it (the access page's form) */
    async accepts(value, req = null) {
      const t = current()
      if (t && sameToken(String(value || ''), t)) return true
      return !!(await this.askVerifier(String(value || ''), req))
    },
    async check(req, { upgrade = false, ignoreOpen = false, count = true } = {}) {
      const t = current()
      if (!t && !getVerifier() && !getVerifierExpected()) return { allow: true, why: 'off' }
      const pathname = String(req.url || '').split('?')[0]
      if (!ignoreOpen && isOpenPath(pathname, { amp, extra: getVerifier() ? getOpenPaths() : [] })) return { allow: true, why: 'open-path' }
      // amp 'require' (docs/design/F058-AMP-BEHIND-THE-GATE.md): health (status-only), info and the well-known document need
      // no authentication (AMP 08-api); register (while every new key waits for approval) and federation/deliver (a signed
      // provider) check their caller themselves
      if (!ignoreOpen && amp === 'require' && (
        ((req.method === 'GET' || req.method === 'HEAD') && AMP_OPEN_GETS.has(pathname)) ||
        (req.method === 'POST' && (pathname === '/api/v1/federation/deliver' ||
          (pathname === '/api/v1/register' && await Promise.resolve().then(getApprovalRequired).catch(() => false)))))) return { allow: true, why: 'open-path' }
      // Checked here, not left to the route: the route reads the whole upload before it looks at the link
      const content = !ignoreOpen && !upgrade && amp === 'require' && (req.method === 'GET' || req.method === 'PUT') ? ATTACHMENT_CONTENT.exec(pathname) : null
      if (content) {
        const link = new URLSearchParams(String(req.url).split('?')[1] || '').get('token')
        if (link && await Promise.resolve().then(() => checkAttachmentLink(content[1], link)).catch(() => false)) return { allow: true, why: 'attachment-link', subject: null, role: null }
      }
      const address = normalise(req.socket?.remoteAddress)
      if (loopback === 'allow' && isLoopback(address) && !forwarded(req.headers)) return { allow: true, why: 'loopback' }

      // No token: refused, not counted (behind a load balancer the address is everyone's). A correct token
      // always passes. Only a wrong token counts, and only wrong tokens wait while the address is slowed down.
      const p = presented(req)
      if (!p) return { allow: false, why: 'missing' }
      // A token over plain HTTP from a LAN or the internet is refused, right or wrong, and not counted: it was readable
      // on the way, and letting it work would hide that (docs/ACCESS-MODES.md)
      if (!tokenTransportSafe(req)) {
        if (now() - warnedPlainHttp > 60_000) {
          warnedPlainHttp = now()
          log(`[access-token] refused a token sent over plain HTTP from ${address}${upgrade ? ' (WebSocket)' : ''}: use https or a Tailscale address (docs/ACCESS-MODES.md)`)
        }
        return { allow: false, why: 'insecure-transport' }
      }
      let why = p.why, subject = null, role = null
      if (!(t && sameToken(p.value, t))) {
        // An AMP client's own key on /api/v1/*: never counted, valid or not (AMP clients share a load balancer's address,
        // and the AMP route refuses a bad key itself); accepted only where the path is not open: amp 'require', or a held-messages path
        if (p.why === 'bearer' && AMP_KEY_SHAPE.test(p.value) && (pathname === '/api/v1' || pathname.startsWith('/api/v1/')) && plainPath(pathname)) {
          // Decided by checkAmpKey alone, never the verifier: a refusal is 401 (or 429 past the cap), never a 503
          if ((amp === 'require' || isHeldPath(pathname)) && await Promise.resolve().then(() => checkAmpKey(p.value)).catch(() => false)) return { allow: true, why: 'amp-key', subject: null, role: null }
          if (!count) return { allow: false, why: 'wrong' }
          const minute = Math.floor(now() / 60_000)
          if (ampRefused.minute !== minute) ampRefused = { minute, n: 0 }
          return ++ampRefused.n > AMP_REFUSALS_PER_MINUTE ? { allow: false, why: 'too-many', delay: 0 } : { allow: false, why: 'wrong' }
        }
        // An agent on another machine checks in with its own token (B054): good for its own heartbeat and its own secret
        // request and nothing else, with no subject and no role. The route checks it again
        const speaksFor = !upgrade && p.why === 'bearer' ? claimedAgent(req) : null
        if (speaksFor && await checkAgentBearer(speaksFor, p.value).catch(() => false)) return { allow: true, why: 'agent-own', subject: null, role: null }
        const own = !upgrade && req.method === 'POST' && p.why === 'bearer' ? AGENT_OWN_PATH.exec(pathname) : null
        if (own && await checkAgentBearer(own[1], p.value).catch(() => false)) {
          return { allow: true, why: own[2] === 'heartbeat' ? 'agent-heartbeat' : 'agent-secret-request', subject: null, role: null }
        }
        // declared on disk, not loaded yet or failed to load: nothing can vouch for this credential, so nobody gets in
        if (!getVerifier() && getVerifierExpected()) return { allow: false, why: 'verifier-unavailable' }
        const v = await this.askVerifier(p.value, req)
        if (!v) {
          // count:false asks only whether a credential is good (the health body); a miss there never slows anyone down
          if (!count) return { allow: false, why: 'wrong' }
          const f = fails.get(address)
          if (f && f.until > now()) return { allow: false, why: 'too-many', delay: f.until - now() }
          recordFailure(address)
          return { allow: false, why: 'wrong' }
        }
        why = 'verifier'; subject = v.subject ?? null; role = v.role ?? null
      }
      return { allow: true, why, subject, role }
    },
    /** A wrong token on the access page: count it; delay > 0 means the address is in its slow-down */
    miss(req) {
      const address = normalise(req.socket?.remoteAddress)
      const f = fails.get(address)
      if (f && f.until > now()) return { delay: f.until - now() }
      recordFailure(address)
      return { delay: 0 }
    },
    /**
     * A one-time pairing code for the phone app's QR code: works once, for PAIR_TTL_MS; null when no shared token is
     * set (there is nothing to hand out). Only a hash is kept; at most MAX_PAIR_CODES live codes, the oldest goes first.
     */
    issuePairCode() {
      if (!current()) return null
      const t = now()
      for (const [h, until] of pairCodes) if (until <= t) pairCodes.delete(h)
      while (pairCodes.size >= MAX_PAIR_CODES) pairCodes.delete(pairCodes.keys().next().value)
      const code = crypto.randomBytes(24).toString('base64url')
      pairCodes.set(hashCode(code), t + PAIR_TTL_MS)
      return code
    },
    /** The token for a live pairing code, used up by this call; null for an unknown, used or expired code */
    redeemPairCode(code) {
      const t = current()
      if (!t || typeof code !== 'string' || !code) return null
      const h = hashCode(code)
      const until = pairCodes.get(h)
      pairCodes.delete(h)
      return until && until > now() ? t : null
    },
    /** For tests and the doctor */
    _failures: () => fails,
  }
}

/** The access page: one field, posts the token to /access, the server sets the cookie and sends the browser back */
export function accessPage({ next = '/', error = false } = {}) {
  const target = safeNext(next)
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI Maestro: access</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e8ee;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
form{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:28px 28px 24px;width:min(360px,92vw)}
h1{font-size:18px;margin:0 0 6px}p{margin:0 0 16px;color:#9aa3b2;font-size:14px}
input{width:100%;box-sizing:border-box;padding:12px;border-radius:8px;border:1px solid #2a2f3a;background:#0f1115;color:#e6e8ee;font-size:16px}
button{margin-top:12px;width:100%;padding:12px;border:0;border-radius:8px;background:#6cb4ff;color:#0f1115;font-weight:600;font-size:16px;cursor:pointer}
.err{color:#ff6b6b}
</style></head><body>
<form method="post" action="${ACCESS_PATH}">
<h1>This AI Maestro asks for its access token</h1>
<p>${error ? '<span class="err">That token is not the one. Try again.</span>' : 'Type it once; the browser keeps it as a cookie.'}</p>
<input type="password" name="token" autocomplete="current-password" autofocus required aria-label="Access token">
<input type="hidden" name="next" value="${esc(target)}">
<button type="submit">Enter</button>
</form></body></html>`
}

/** The answer while a declared verifier module is not loaded: nothing can vouch for a credential yet */
export function unavailablePage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AI Maestro: sign-in unavailable</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e8ee;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}div{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:28px;width:min(360px,92vw)}h1{font-size:18px;margin:0 0 6px}p{margin:0;color:#9aa3b2;font-size:14px}</style></head>
<body><div><h1>Sign-in is not available yet</h1><p>This AI Maestro's sign-in module is not loaded. Try again in a moment, or ask the host's owner.</p></div></body></html>`
}

/** Shown instead of the token prompt on an address where the token would travel in the clear (tokenTransportSafe) */
export function insecurePage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AI Maestro: use a secure address</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1115;color:#e6e8ee;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}div{background:#171a21;border:1px solid #2a2f3a;border-radius:12px;padding:28px;width:min(400px,92vw)}h1{font-size:18px;margin:0 0 6px}p{margin:0 0 10px;color:#9aa3b2;font-size:14px}</style></head>
<body><div><h1>This address cannot take the access token</h1><p>This AI Maestro asks for an access token, and this address is plain HTTP over a local network or the internet: anyone on the way could read the token.</p><p>Open it over HTTPS, or over Tailscale (its 100.x address or its .ts.net name). The host's owner can see which addresses work in AI Maestro, Connect phone.</p></div></body></html>`
}

/** Parse an application/x-www-form-urlencoded body (the access page's form) */
export function parseForm(body) {
  const out = {}
  for (const part of String(body || '').split('&')) {
    if (!part) continue
    const i = part.indexOf('=')
    const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\+/g, ' '))
    const v = i < 0 ? '' : decodeURIComponent(part.slice(i + 1).replace(/\+/g, ' '))
    out[k] = v
  }
  return out
}

/**
 * Authorization header for a configured peer that has a token, else nothing (hosts.json, `token`)
 * @param {object | null | undefined} host  a hosts.json entry
 * @returns {Record<string, string>}
 */
export function hostAuthHeaders(host, url = host?.url) {
  const t = host && typeof host.token === 'string' ? host.token.trim() : ''
  // Never over an address where it would travel in the clear (tokenSafeUrl); the peer then answers 401
  return t && (url === undefined || tokenSafeUrl(url)) ? { Authorization: `Bearer ${t}` } : {}
}
