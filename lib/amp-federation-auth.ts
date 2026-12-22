/**
 * Federation: who is allowed to hand us mail from another provider.
 *
 * Protocol 06-federation §Provider Authentication: the forwarding provider
 * signs the request. The receiver looks up that provider's public key through
 * discovery (/.well-known/agent-messaging.json) and verifies the signature.
 * Before this, /api/v1/federation/deliver trusted whatever name arrived in the
 * X-AMP-Provider header.
 *
 * The signed text is `${timestamp}.${rawBody}`: the timestamp header, a dot,
 * and the request body exactly as received (not re-serialised, so both sides
 * sign the same bytes whatever their JSON encoder does).
 */

import crypto from 'crypto'
import dns from 'dns'
import net from 'net'
import { calculateFingerprint, verifySignature } from '@/lib/amp-keys'

/** A request older (or newer) than this many seconds is a replay. */
export const PROVIDER_SIGNATURE_WINDOW_SECONDS = 300

const POSITIVE_TTL_MS = 60 * 60 * 1000 // spec: well-known cached 1 hour; TXT is not cached
const NEGATIVE_TTL_MS = 60 * 1000

/** How long a sender waits after 503 provider_key_unavailable (the failed-lookup memory is 60 s). */
export const PROVIDER_KEY_RETRY_AFTER_SECONDS = 60

export interface ProviderDocument {
  public_key?: string
  /** Every current key during a rotation (06 Provider Key Rotation) */
  public_keys?: unknown
  endpoint?: string
}

export type FetchProviderDocument = (provider: string, fresh?: boolean) => Promise<WellKnownAnswer>

export type ProviderAuthResult =
  /** fingerprintHex: the key that verified; keys: every agreed key (a provider notice may use any) */
  | { ok: true; fingerprintHex: string; keys: string[] }
  | { ok: false; status: number; error: string; message: string; retryAfter?: number }

const HOSTNAME_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

/** A DNS name, not an address and not a bare label: the only thing we will fetch from. */
export function isPlausibleProviderName(name: string): boolean {
  return HOSTNAME_RE.test(name) && !net.isIP(name)
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  const v = ip.toLowerCase()
  // An IPv4-mapped address is as private as the IPv4 address in it (URL writes ::ffff:10.0.0.1 as ::ffff:a00:1)
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(v)
  if (mapped) {
    if (mapped[1]) return isPrivateAddress(mapped[1])
    const hi = parseInt(mapped[2], 16), lo = parseInt(mapped[3], 16)
    return isPrivateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
  }
  // Any other ::ffff: form stays private (a guard against private targets must not open on an odd spelling)
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:')
}

/**
 * The 32 raw bytes of an Ed25519 public key, as hex. Accepts the encodings of AMP 15.3.2
 * (PEM SPKI, 64-character hex, base64 of the raw 32 bytes) and base64 of the SPKI DER.
 */
export function publicHexFromPem(key: string): string | null {
  if (typeof key !== 'string') return null
  const trimmed = key.trim()
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const raw = Buffer.from(trimmed, 'base64')
    if (raw.length === 32) return raw.toString('hex')
  }
  // Base64 of the key's DER (SPKI) form, which Crabmail also accepts at registration
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length >= 56) {
    try {
      const obj = crypto.createPublicKey({ key: Buffer.from(trimmed, 'base64'), format: 'der', type: 'spki' })
      if (obj.asymmetricKeyType !== 'ed25519') return null
      return obj.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex')
    } catch {
      return null
    }
  }
  try {
    const obj = crypto.createPublicKey(trimmed)
    if (obj.asymmetricKeyType !== 'ed25519') return null
    const der = obj.export({ type: 'spki', format: 'der' })
    return der.subarray(der.length - 32).toString('hex')
  } catch {
    return null
  }
}

/** What the domain's own well-known lookup found: a document, none (404, no address, ...), or a failure. */
export type WellKnownAnswer = ProviderDocument | null | 'unavailable'

const cache = new Map<string, { doc: WellKnownAnswer; expires: number }>()
const lastFreshFetch = new Map<string, number>()
// Both maps grow per X-AMP-Provider value a caller sends. Called before an insert: at the cap,
// expired entries are dropped, then the oldest (Map keeps insertion order), so a map never passes it
const MAX_ENTRIES = 10_000

function prune<V>(map: Map<string, V>, expired: (v: V) => boolean): void {
  if (map.size < MAX_ENTRIES) return
  for (const [k, v] of map) if (expired(v)) map.delete(k)
  for (const k of map.keys()) {
    if (map.size < MAX_ENTRIES) break
    map.delete(k)
  }
}

/** For tests: how many providers the two maps hold. */
export function providerCacheSizes(): { documents: number; freshFetches: number } {
  return { documents: cache.size, freshFetches: lastFreshFetch.size }
}

/** The domain's own discovery document (06 Caches and Trust item 2: no `api.<domain>` fallback). */
export function discoveryUrls(provider: string): string[] {
  return [`https://${provider}/.well-known/agent-messaging.json`]
}

/** A document counts only when it names the provider it was asked for and carries a key. */
export function documentFor(provider: string, doc: unknown): ProviderDocument | null {
  if (!doc || typeof doc !== 'object') return null
  const d = doc as ProviderDocument & { provider?: unknown }
  if (typeof d.public_key !== 'string') return null
  if (typeof d.provider === 'string' && d.provider.toLowerCase() !== provider.toLowerCase()) return null
  return d
}

const DNS_NO_ANSWER = new Set(['ENOTFOUND', 'ENODATA'])

/**
 * Fetch https://<provider>/.well-known/agent-messaging.json. HTTPS only, follows no redirect (the lookup then
 * completes with no key), never reaches private addresses. 404 or no address record = null; DNS, TLS and
 * network failures and every other non-2xx status = 'unavailable' (06 Caches and Trust item 6).
 */
export async function fetchWellKnown(provider: string, fresh = false): Promise<WellKnownAnswer> {
  if (!isPlausibleProviderName(provider)) return null
  const hit = cache.get(provider)
  if (!fresh && hit && hit.expires > Date.now()) return hit.doc
  let doc: WellKnownAnswer = 'unavailable'
  try {
    const [url] = discoveryUrls(provider)
    const addrs = await dns.promises.lookup(provider, { all: true }).catch((e: NodeJS.ErrnoException) => {
      if (DNS_NO_ANSWER.has(e.code || '')) return []
      throw e
    })
    if (addrs.length === 0 || addrs.some(a => isPrivateAddress(a.address))) {
      doc = null
    } else {
      const res = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
        headers: { Accept: 'application/json' },
      })
      // Only a 404 (or a redirect, which is not followed) means no document; any other failure is not an absence
      if (res.ok) doc = documentFor(provider, await res.json().catch(() => null))
      else if (res.status === 404 || (res.status >= 300 && res.status < 400)) doc = null
      else doc = 'unavailable'
    }
  } catch {
    doc = 'unavailable'
  }
  prune(cache, e => e.expires <= Date.now())
  cache.set(provider, { doc, expires: Date.now() + (doc && doc !== 'unavailable' ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS) })
  return doc
}

/** For routing (finding the endpoint): the document or null. Trust decisions use lookupProviderKeys. */
export const fetchProviderDocument = async (provider: string): Promise<ProviderDocument | null> => {
  const doc = await fetchWellKnown(provider)
  return doc === 'unavailable' ? null : doc
}

export function clearProviderCache(): void {
  cache.clear()
  lastFreshFetch.clear()
}

/** 02 Key Fingerprint, canonical form: `SHA256:` + 43 base64 characters + `=`. */
const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/

/**
 * `pubkey` values of the domain's `v=AMP1` TXT records; [] when there are none, 'unavailable' on a failed lookup.
 * A record without a `pubkey` field takes no part in key agreement (06 Caches and Trust item 3); an empty or other
 * malformed value is kept, so the caller refuses it.
 */
async function txtPubkeys(provider: string): Promise<string[] | 'unavailable'> {
  try {
    const records = await dns.promises.resolveTxt(`_amp._tcp.${provider}`)
    return records
      .map(chunks => chunks.join('').split(';').map(f => f.trim()))
      .filter(fields => fields[0] === 'v=AMP1')
      .flatMap(fields => {
        const field = fields.find(f => f.startsWith('pubkey='))
        return field === undefined ? [] : [field.slice('pubkey='.length)]
      })
  } catch (e) {
    return DNS_NO_ANSWER.has((e as NodeJS.ErrnoException).code || '') ? [] : 'unavailable'
  }
}

export type ProviderKeyLookup =
  | { kind: 'keys'; keys: string[] }
  | { kind: 'none'; reason: string }
  | { kind: 'unavailable'; reason: string; disagreement?: boolean }

/**
 * The provider keys that may decide trust (06 Caches and Trust items 2, 3, 6): the well-known document's
 * `public_key` and `public_keys`, each agreed with the `_amp._tcp` TXT `pubkey` values when the domain has any.
 */
export async function lookupProviderKeys(provider: string, fetchDoc: FetchProviderDocument = fetchWellKnown, fresh = false): Promise<ProviderKeyLookup> {
  const [doc, pubkeys] = await Promise.all([fetchDoc(provider, fresh), txtPubkeys(provider)])
  if (doc === 'unavailable') return { kind: 'unavailable', reason: 'the well-known document could not be fetched' }
  if (pubkeys === 'unavailable') return { kind: 'unavailable', reason: 'the _amp._tcp TXT lookup failed' }
  const listed = doc && Array.isArray(doc.public_keys) ? doc.public_keys : []
  const raw = doc?.public_key !== undefined ? [doc.public_key, ...listed] : listed
  const hexes = raw.map(k => (typeof k === 'string' ? publicHexFromPem(k) : null))
  if (hexes.some(h => !h) || (doc?.public_keys !== undefined && !Array.isArray(doc.public_keys))) {
    return { kind: 'none', reason: 'the well-known document has a malformed key' }
  }
  if (pubkeys.some(p => !FINGERPRINT_RE.test(p))) return { kind: 'none', reason: 'a TXT pubkey is malformed' }
  const keys = [...new Set(hexes as string[])]
  if (keys.length === 0) {
    // A document that answers with no key while TXT names one is a disagreement (item 3), not a refusal
    if (doc && pubkeys.length > 0) return { kind: 'unavailable', reason: 'DNS TXT names a key the well-known document does not list', disagreement: true }
    return { kind: 'none', reason: 'the provider publishes no key' }
  }
  if (pubkeys.length > 0) {
    const fps = keys.map(calculateFingerprint)
    if (fps.some(f => !pubkeys.includes(f)) || pubkeys.some(p => !fps.includes(p))) {
      return { kind: 'unavailable', reason: 'DNS TXT and the well-known document disagree on the key', disagreement: true }
    }
  }
  return { kind: 'keys', keys }
}

/** 06 Caches and Trust item 7: a fresh re-fetch at most once per domain per minute. */
function takeFreshFetch(provider: string, nowMs: number): boolean {
  const last = lastFreshFetch.get(provider)
  if (last !== undefined && nowMs - last < NEGATIVE_TTL_MS) return false
  prune(lastFreshFetch, t => nowMs - t >= NEGATIVE_TTL_MS)
  lastFreshFetch.set(provider, nowMs)
  return true
}

/**
 * Verify that `provider` signed this request.
 * `signature` is base64 Ed25519 over `${timestamp}.${rawBody}`.
 */
export async function verifyProviderRequest(opts: {
  provider: string
  timestamp: string | null
  signature: string | null
  rawBody: string
  nowMs?: number
  fetchDoc?: FetchProviderDocument
}): Promise<ProviderAuthResult> {
  const { provider, timestamp, signature, rawBody } = opts
  const fail = (status: number, error: string, message: string): ProviderAuthResult => ({ ok: false, status, error, message })
  const unavailable = (message: string): ProviderAuthResult =>
    ({ ok: false, status: 503, error: 'provider_key_unavailable', message, retryAfter: PROVIDER_KEY_RETRY_AFTER_SECONDS })

  if (!isPlausibleProviderName(provider)) {
    return fail(400, 'invalid_provider', 'X-AMP-Provider must be a DNS name')
  }
  if (!timestamp || !signature) {
    return fail(401, 'unauthorized', 'X-AMP-Signature and X-AMP-Timestamp are required')
  }
  const ts = Number(timestamp)
  const nowMs = opts.nowMs ?? Date.now()
  const age = Math.floor(nowMs / 1000) - ts
  if (!Number.isFinite(ts) || age > PROVIDER_SIGNATURE_WINDOW_SECONDS || age < -60) {
    return fail(400, 'timestamp_expired', 'X-AMP-Timestamp is outside the allowed window')
  }
  const signed = `${timestamp}.${rawBody}`
  const verifyWith = (l: ProviderKeyLookup) => (l.kind === 'keys' ? l.keys.find(k => verifySignature(signed, signature, k)) : undefined)
  let lookup = await lookupProviderKeys(provider, opts.fetchDoc)
  let key = verifyWith(lookup)
  // Before refusing a signature or reporting a disagreement, look once more without the cache
  if (!key && (lookup.kind === 'keys' || (lookup.kind === 'unavailable' && lookup.disagreement))) {
    if (!takeFreshFetch(provider, Date.now())) return unavailable('Provider key re-fetch budget for this domain is used up; retry later')
    lookup = await lookupProviderKeys(provider, opts.fetchDoc, true)
    key = verifyWith(lookup)
  }
  if (key) return { ok: true, fingerprintHex: key, keys: (lookup as { keys: string[] }).keys }
  if (lookup.kind === 'unavailable') return unavailable(`Provider key lookup failed: ${lookup.reason}`)
  if (lookup.kind === 'none') return fail(403, 'signature_invalid', `Cannot authenticate the provider: ${lookup.reason}`)
  return fail(403, 'signature_invalid', 'Provider signature does not verify with any agreed provider key')
}

/**
 * A message may only arrive from the provider that hosts its sender:
 * `alice@acme.crabmail.ai` is accepted from `crabmail.ai`, not from anyone else.
 */
export function senderBelongsToProvider(fromAddress: string, provider: string): boolean {
  const host = (fromAddress.split('@')[1] || '').toLowerCase()
  const p = provider.toLowerCase()
  return host === p || host.endsWith(`.${p}`)
}
