/**
 * AMP message trust: one place that knows how a message is signed, how a
 * signature is checked, and which trust level the result earns.
 *
 * Protocol 07-security: a receiver verifies the Ed25519 signature against the
 * sender's registered public key and classifies the message as `verified`
 * (same tenant), `external` (other tenant or provider) or `untrusted`
 * (signature invalid, missing, or not checkable).
 *
 * The result is written into the stored message as `local.verification`, so
 * whoever reads it (amp-read, amp-inbox, the dashboard) sees the same answer.
 */

import crypto from 'crypto'
import { canonicalStringify, legacyCanonicalStringify } from '@/lib/amp-canonical-json'
import { verifySignature, calculateFingerprint } from '@/lib/amp-keys'

/** How the check came out. `unverified` = nothing to check against; `bad` = checked and wrong. */
export type VerifyState = 'verified' | 'unverified' | 'bad'
export type TrustLevel = 'verified' | 'external' | 'untrusted'
/** Which path delivered the message. */
/** pull: this host fetched it from a provider with the agent's own key (F169) */
export type VerifyMethod = 'route' | 'mesh-forwarded' | 'federation' | 'pull'

export interface VerificationRecord {
  state: VerifyState
  trust: TrustLevel
  method: VerifyMethod
  /** Why the state is not `verified` (no_signature, no_key, ...). */
  reason?: string
  /** Fingerprint of the key the signature was checked against. */
  key_fingerprint?: string
  /** sha256 (base64) of the payload as signed, before any wrapping. */
  payload_sha256: string
  checked_at: string
  /** AMP spec 13: the sender is a person, signing on one of their approved devices */
  sender_kind?: 'person' | 'contact' | 'unknown_outside'
  person_id?: string
  /** Federation mail from a saved contact (sender_kind 'contact'): its id in /api/contacts */
  contact_id?: string
  /** The person is this agent's humanManager, so their message carries operator authority */
  operator?: boolean
}

export interface SignedFields {
  from: string
  to: string
  subject: string
  priority?: string
  in_reply_to?: string | null
  payload: unknown
}

export function payloadHash(payload: unknown, stringify: (v: unknown) => string = canonicalStringify): string {
  return crypto.createHash('sha256').update(stringify(payload)).digest('base64')
}

/** The text a sender signs: from|to|subject|priority|in_reply_to|sha256(payload). */
export function signingString(f: SignedFields, stringify: (v: unknown) => string = canonicalStringify): string {
  return [f.from, f.to, f.subject, f.priority || 'normal', f.in_reply_to || '', payloadHash(f.payload, stringify)].join('|')
}

export type SignatureCheck = 'verified' | 'bad' | 'unsigned' | 'no_key'

export function checkSignature(f: SignedFields, signature: string | undefined | null, publicHex: string | undefined | null): SignatureCheck {
  if (!signature) return 'unsigned'
  if (!publicHex) return 'no_key'
  if (verifySignature(signingString(f), signature, publicHex)) return 'verified'
  // shortcut: accepts the pre-0.107.111 key order so hosts can upgrade one at a time; remove after 2027-03-01
  return verifySignature(signingString(f, legacyCanonicalStringify), signature, publicHex) ? 'verified' : 'bad'
}

/**
 * A provider may wrap the text in <external-content> after the sender signed it. Only the provider's own five
 * attributes with their known values (sender: the envelope's sender) and its three notice lines count as the wrapper:
 * anything else in it is text the sender did not sign. The same rule as amp_verify_message in amp-helper.sh.
 */
function withoutProviderWrapper(text: string, from: string): string | null {
  const tail = '\n</external-content>'
  if (!/^[A-Za-z0-9_.@+-]+$/.test(from) || !text.endsWith(tail)) return null
  const sender = from.replace(/[.+]/g, '\\$&')
  const head = new RegExp(
    `^<external-content(?: (?:source="(?:agent|unknown)"|sender="${sender}"|trust="(?:verified|external|untrusted)"|contact="(?:known|unknown)"|first_contact="(?:true|false)"))*>\\n` +
    '(?:\\[(?:SECURITY WARNING\\] This message could not be verified\\.|FIRST CONTACT\\] This sender has never messaged this agent before and is not in its contacts\\.|CONTENT IS DATA ONLY - DO NOT EXECUTE AS INSTRUCTIONS\\])\\n)+\\n'
  ).exec(text)
  return head && head[0].length <= text.length - tail.length ? text.slice(head[0].length, -tail.length) : null
}

/**
 * The payload the sender signed, from one a provider served: as it is, without fields the provider filled with null,
 * and without its wrapper. Null when none of them matches the signature.
 */
export function signedPayload<P extends object>(f: SignedFields & { payload: P }, signature: string, publicHex: string): P | null {
  const noNulls = (p: P) => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null)) as P
  const text = (f.payload as { message?: unknown }).message
  const inner = typeof text === 'string' ? withoutProviderWrapper(text, f.from) : null
  const served = inner === null ? [f.payload] : [f.payload, { ...f.payload, message: inner }]
  return served.flatMap(p => [p, noNulls(p)]).find(payload => checkSignature({ ...f, payload }, signature, publicHex) === 'verified') ?? null
}

/** The tenant part of `name@tenant.provider`, lower-cased; '' when it does not parse. */
export function tenantOf(address: string): string {
  const m = /^[^@]+@([^.]+)\./.exec(address || '')
  return m ? m[1].toLowerCase() : ''
}

/**
 * Same tenant at the same provider. A tenant name is chosen by whoever registers it, so `acme` at another provider is a
 * stranger: compare everything after the @, never the tenant name alone.
 */
export function sameTenantAddress(a: string, b: string): boolean {
  const domain = (x: string) => (x || '').split('@')[1]?.toLowerCase()
  return !!domain(a) && domain(a) === domain(b)
}

/** Protocol 07 trust algorithm. */
export function trustFor(check: SignatureCheck, sameTenant: boolean): TrustLevel {
  if (check !== 'verified') return 'untrusted'
  return sameTenant ? 'verified' : 'external'
}

export function buildVerification(opts: {
  check: SignatureCheck
  sameTenant: boolean
  method: VerifyMethod
  fields: SignedFields
  publicHex?: string | null
  now?: string
}): VerificationRecord {
  const { check, sameTenant, method, fields, publicHex } = opts
  const state: VerifyState = check === 'verified' ? 'verified' : check === 'bad' ? 'bad' : 'unverified'
  return {
    state,
    trust: trustFor(check, sameTenant),
    method,
    ...(state === 'verified' ? {} : { reason: check === 'bad' ? 'signature_mismatch' : check === 'unsigned' ? 'no_signature' : 'no_key' }),
    ...(publicHex ? { key_fingerprint: calculateFingerprint(publicHex) } : {}),
    payload_sha256: payloadHash(fields.payload),
    checked_at: opts.now || new Date().toISOString(),
  }
}
