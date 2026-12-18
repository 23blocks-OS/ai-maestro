/**
 * Settings → Email (F170 phase 2): Sign in with Google and Microsoft (docs/design/email-page.md 9.1).
 *
 * - Google: authorization code + PKCE. The redirect is AI Maestro itself on loopback
 *   (http://127.0.0.1:<port>/api/email/oauth/callback). A browser on another computer cannot load it, so the person
 *   copies the address bar of that tab into the page (paste-back); the code and the state are in it.
 * - Microsoft: the device code flow first ("go to microsoft.com/devicelogin, type ABCD-1234"), polled by the page. A
 *   tenant that blocks it falls back to the code flow with PKCE and the same paste-back.
 *
 * The state and the PKCE verifier stay here, in memory, short-lived and single-use. The refresh token never leaves the
 * server: a signed-in flow is taken once by the connect call, which puts the token in the vault. Nothing in this
 * file logs a token, a code or a provider answer.
 */

import crypto from 'crypto'

export type OAuthProvider = 'google' | 'microsoft'

/**
 * The project's shared Microsoft app (Entra multi-tenant public client, publisher verified). Empty until the operator
 * registers it: while empty, Microsoft is bring-your-own like Google, and the one-click button appears once it is set.
 */
export const MICROSOFT_SHARED_CLIENT_ID = ''
/** The shared app signs in work, school and personal accounts */
export const MICROSOFT_SHARED_TENANT = 'common'

export const OAUTH_SCOPES: Record<OAuthProvider, string> = {
  google: 'https://mail.google.com/',
  microsoft: 'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access',
}

export const CALLBACK_PATH = '/api/email/oauth/callback'
/** Google allows loopback by IP for installed apps; Entra ignores the port of a localhost redirect (RFC 8252 7.3) */
export function redirectUri(provider: OAuthProvider, port: number): string {
  return `http://${provider === 'google' ? '127.0.0.1' : 'localhost'}:${port}${CALLBACK_PATH}`
}

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token'
const ms = (tenant: string, p: string) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/${p}`

/** The app (client) the person signs in to: theirs (bring your own) or the project's shared Microsoft app */
export interface OAuthClient { provider: OAuthProvider; clientId: string; clientSecret?: string; tenant?: string }

// ---------- input checks (trust boundary: these go into provider URLs and form bodies) ----------

export const isGoogleClientId = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(v)
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isMicrosoftClientId = (v: unknown): v is string => typeof v === 'string' && GUID.test(v)
/** A tenant id, a verified domain, or common / organizations / consumers: one path segment, nothing else */
export const isMicrosoftTenant = (v: unknown): v is string =>
  typeof v === 'string' && (GUID.test(v) || /^(common|organizations|consumers)$/.test(v) || /^(?=.{3,100}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(v))
// eslint-disable-next-line no-control-regex
export const isClientSecret = (v: unknown): v is string => typeof v === 'string' && v.length >= 8 && v.length <= 200 && !/[\u0000- \u007f]/.test(v)

// ---------- PKCE (RFC 7636) ----------

const b64url = (b: Buffer) => b.toString('base64url')
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(32))
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }
}

// ---------- the flows (in memory, on globalThis: server.mjs and the Next.js bundle share them) ----------

export const CODE_FLOW_TTL_MS = 10 * 60_000
/** A signed-in flow holds its refresh token at most this long before the connect call takes it */
export const SIGNED_IN_TTL_MS = 10 * 60_000
const MAX_FLOWS = 20

export interface OAuthFlow {
  /** The page's handle (not the state: the state only travels through the provider) */
  id: string
  client: OAuthClient
  /** The mailbox address the person typed; the connect call must name the same one */
  address: string
  method: 'code' | 'device'
  /** Empty once used: a state is good for one callback or paste */
  state: string
  verifier: string
  redirectUri: string
  expiresAt: number
  device?: { deviceCode: string; userCode: string; verificationUri: string; interval: number; nextPollAt: number; polling: boolean }
  status: 'waiting' | 'signed-in' | 'failed'
  /** A code the page turns into words (declined, expired, blocked, refused, no-refresh-token, …) */
  error?: string
  /** Only while signed-in; never in an answer */
  refreshToken?: string
}

const flows = (): Map<string, OAuthFlow> => ((globalThis as any).__aimEmailOAuthFlows ??= new Map())

function prune(now: number): void {
  for (const [id, f] of flows()) if (f.expiresAt <= now) flows().delete(id)
  // Oldest first out, waiting ones before signed-in ones (those hold a person's token until connect)
  const out = [...flows().values()].sort((a, b) => Number(a.status === 'signed-in') - Number(b.status === 'signed-in'))
  while (flows().size >= MAX_FLOWS) flows().delete(out.shift()!.id)
}

export function newFlow(input: { client: OAuthClient; address: string; method: 'code' | 'device'; redirectUri: string; now?: number; ttlMs?: number }): OAuthFlow {
  const now = input.now ?? Date.now()
  prune(now)
  const { verifier } = pkcePair()
  const f: OAuthFlow = {
    id: b64url(crypto.randomBytes(18)), client: input.client, address: input.address, method: input.method,
    state: b64url(crypto.randomBytes(24)), verifier, redirectUri: input.redirectUri, expiresAt: now + (input.ttlMs ?? CODE_FLOW_TTL_MS), status: 'waiting',
  }
  flows().set(f.id, f)
  return f
}

export function getFlow(id: unknown, now = Date.now()): OAuthFlow | null {
  if (typeof id !== 'string') return null
  const f = flows().get(id)
  if (!f) return null
  if (f.expiresAt <= now) { flows().delete(id); return null }
  return f
}

export const dropFlow = (id: string) => { flows().delete(id) }

const sameText = (a: string, b: string) => {
  const x = crypto.createHash('sha256').update(a).digest()
  const y = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(x, y)
}

/** The code flow waiting for this state, which is used up by the lookup (a second callback or paste finds nothing) */
export function claimState(state: unknown, flowId?: string, now = Date.now()): OAuthFlow | null {
  if (typeof state !== 'string' || !state) return null
  const list = flowId ? [getFlow(flowId, now)].filter(Boolean) as OAuthFlow[] : [...flows().values()]
  const f = list.find(x => x.method === 'code' && x.status === 'waiting' && x.state && x.expiresAt > now && sameText(x.state, state))
  if (!f) return null
  f.state = ''
  return f
}

/** The connect call takes the refresh token once; the flow is gone after it */
export function takeSignedIn(id: unknown, now = Date.now()): { client: OAuthClient; address: string; refreshToken: string } | null {
  const f = getFlow(id, now)
  if (!f || f.status !== 'signed-in' || !f.refreshToken) return null
  flows().delete(f.id)
  return { client: f.client, address: f.address, refreshToken: f.refreshToken }
}

export function peekSignedIn(id: unknown, now = Date.now()): { client: OAuthClient; address: string; refreshToken: string } | null {
  const f = getFlow(id, now)
  return f && f.status === 'signed-in' && f.refreshToken ? { client: f.client, address: f.address, refreshToken: f.refreshToken } : null
}

/** What the page may see of a flow: never the state, the verifier, the device code or a token */
export function publicFlow(f: OAuthFlow): { flow: string; provider: OAuthProvider; method: 'code' | 'device'; status: OAuthFlow['status']; error?: string; userCode?: string; verificationUri?: string; interval?: number; expiresAt: number } {
  return {
    flow: f.id, provider: f.client.provider, method: f.method, status: f.status, ...(f.error ? { error: f.error } : {}),
    ...(f.device ? { userCode: f.device.userCode, verificationUri: f.device.verificationUri, interval: f.device.interval } : {}),
    expiresAt: f.expiresAt,
  }
}

// ---------- URLs ----------

export function authorizationUrl(f: OAuthFlow): string {
  const challenge = b64url(crypto.createHash('sha256').update(f.verifier).digest())
  const c = f.client
  const q = new URLSearchParams({
    client_id: c.clientId, redirect_uri: f.redirectUri, response_type: 'code', scope: OAUTH_SCOPES[c.provider], state: f.state,
    code_challenge: challenge, code_challenge_method: 'S256', login_hint: f.address,
    // Google: a refresh token every time (offline + consent); Microsoft: the code in the query string
    ...(c.provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : { response_mode: 'query', prompt: 'select_account' }),
  })
  return `${c.provider === 'google' ? GOOGLE_AUTH : ms(c.tenant || MICROSOFT_SHARED_TENANT, 'authorize')}?${q}`
}

/**
 * The paste-back (spec 9.1): the address bar of the tab the provider sent back, or only its query. Answers the code
 * and the state, the provider's error, or null when the text holds neither. Nothing else of the text is used.
 */
export function parsePasteBack(text: unknown): { code: string; state: string } | { error: string; state: string } | null {
  if (typeof text !== 'string') return null
  const raw = text.trim()
  if (!raw || raw.length > 8192) return null
  let params: URLSearchParams
  try {
    params = new URL(raw).searchParams
  } catch {
    params = new URLSearchParams(raw.slice(raw.indexOf('?') + 1))
  }
  const err = params.get('error')
  const state = params.get('state') ?? ''
  if (err) return { error: /^[a-z_]{1,64}$/.test(err) ? err : 'error', state: /^[A-Za-z0-9_-]{16,128}$/.test(state) ? state : '' }
  const code = params.get('code') ?? ''
  // Codes are opaque printable text (Google's start with "4/"); a state is ours (base64url)
  // eslint-disable-next-line no-control-regex
  if (!code || code.length > 4096 || /[\u0000- \u007f]/.test(code) || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return null
  return { code, state }
}

// ---------- calls to the provider ----------

export type FetchFn = typeof fetch

interface TokenAnswer { ok: boolean; status: number; body: Record<string, any> }

async function post(fetchImpl: FetchFn, url: string, form: Record<string, string>): Promise<TokenAnswer> {
  const res = await fetchImpl(url, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(20_000), redirect: 'error',
  })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body: body && typeof body === 'object' ? body : {} }
}

const tokenUrl = (c: OAuthClient) => (c.provider === 'google' ? GOOGLE_TOKEN : ms(c.tenant || MICROSOFT_SHARED_TENANT, 'token'))

/** A provider refusal in one word for the page; the provider's own text is not passed on (it can be long and is English only) */
function refusal(body: Record<string, any>): string {
  const e = String(body?.error || '')
  const codes: number[] = Array.isArray(body?.error_codes) ? body.error_codes : []
  // AADSTS53000-53005: Conditional Access refused this sign-in (how a tenant blocks the device code flow)
  if (codes.some(c => c >= 53000 && c <= 53005)) return 'blocked'
  // AADSTS65001: no consent yet (the tenant admin must consent once)
  if (codes.includes(65001) || e === 'consent_required') return 'admin-consent'
  if (e === 'access_denied' || e === 'authorization_declined') return 'declined'
  if (e === 'expired_token' || e === 'code_expired') return 'expired'
  if (e === 'invalid_client' || e === 'unauthorized_client') return 'client-refused'
  return 'refused'
}

/** Finish a code flow: the code for the tokens. The flow becomes signed-in (the token stays in it) or failed. */
export async function exchangeCode(f: OAuthFlow, code: string, fetchImpl: FetchFn = fetch, now = Date.now()): Promise<void> {
  try {
    const r = await post(fetchImpl, tokenUrl(f.client), {
      grant_type: 'authorization_code', code, redirect_uri: f.redirectUri, client_id: f.client.clientId, code_verifier: f.verifier,
      ...(f.client.clientSecret ? { client_secret: f.client.clientSecret } : {}),
      ...(f.client.provider === 'microsoft' ? { scope: OAUTH_SCOPES.microsoft } : {}),
    })
    signedInOr(f, r, now)
  } catch {
    f.status = 'failed'; f.error = 'network'
  }
  f.verifier = ''
}

function signedInOr(f: OAuthFlow, r: TokenAnswer, now: number): void {
  if (r.ok && typeof r.body.refresh_token === 'string' && r.body.refresh_token) {
    f.status = 'signed-in'
    f.refreshToken = r.body.refresh_token
    f.expiresAt = now + SIGNED_IN_TTL_MS
    return
  }
  f.status = 'failed'
  f.error = r.ok ? 'no-refresh-token' : refusal(r.body)
}

/** Start a device code flow (Microsoft). Null with a reason when the tenant or the app does not allow it. */
export async function startDeviceCode(f: OAuthFlow, fetchImpl: FetchFn = fetch, now = Date.now()): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const r = await post(fetchImpl, ms(f.client.tenant || MICROSOFT_SHARED_TENANT, 'devicecode'), { client_id: f.client.clientId, scope: OAUTH_SCOPES.microsoft })
    const b = r.body
    if (!r.ok || typeof b.device_code !== 'string' || typeof b.user_code !== 'string') return { ok: false, error: r.ok ? 'refused' : refusal(b) }
    const interval = Math.min(Math.max(Number(b.interval) || 5, 1), 60)
    const verificationUri = typeof b.verification_uri === 'string' && /^https:\/\/([a-z0-9-]+\.)*(microsoft|microsoftonline)\.com\//i.test(b.verification_uri)
      ? b.verification_uri : 'https://microsoft.com/devicelogin'
    f.device = { deviceCode: b.device_code, userCode: String(b.user_code).slice(0, 32), verificationUri, interval, nextPollAt: now + interval * 1000, polling: false }
    f.expiresAt = now + Math.min(Math.max(Number(b.expires_in) || 900, 60), 1800) * 1000
    return { ok: true }
  } catch {
    return { ok: false, error: 'network' }
  }
}

/**
 * One poll of a device code flow, at most once per interval: an early call asks the provider nothing.
 * `slow_down` adds 5 seconds to the interval (RFC 8628 3.5).
 */
export async function pollDeviceCode(f: OAuthFlow, fetchImpl: FetchFn = fetch, now = Date.now()): Promise<void> {
  const d = f.device
  if (!d || f.status !== 'waiting' || d.polling || now < d.nextPollAt) return
  d.polling = true
  try {
    const r = await post(fetchImpl, tokenUrl(f.client), {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: f.client.clientId, device_code: d.deviceCode,
    })
    const e = String(r.body?.error || '')
    if (!r.ok && e === 'authorization_pending') d.nextPollAt = now + d.interval * 1000
    else if (!r.ok && e === 'slow_down') { d.interval += 5; d.nextPollAt = now + d.interval * 1000 }
    else { signedInOr(f, r, now); if (f.status !== 'waiting') d.deviceCode = '' }
  } catch {
    d.nextPollAt = now + d.interval * 1000
  } finally {
    d.polling = false
  }
}

/** The mailbox entry the gateway reads (gateway G1): never written to a file, only to the vault and the child's pipe */
export interface OAuthEntry { provider: OAuthProvider; client_id: string; client_secret?: string; refresh_token: string; tenant?: string }
export function oauthEntry(c: OAuthClient, refreshToken: string): OAuthEntry {
  return {
    provider: c.provider, client_id: c.clientId, refresh_token: refreshToken,
    ...(c.clientSecret ? { client_secret: c.clientSecret } : {}), ...(c.provider === 'microsoft' ? { tenant: c.tenant || MICROSOFT_SHARED_TENANT } : {}),
  }
}
