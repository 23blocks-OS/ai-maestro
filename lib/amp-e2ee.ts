/**
 * AMP end-to-end encryption, provider side (spec 14, Draft, capability e2ee:v1).
 *
 * This provider never decrypts. It verifies and serves an agent's key bindings, revocations and policy (14.3.3,
 * 14.9.3), checks the `recipients` of an encrypted payload against the recipient's served keys (14.9.7), refuses
 * plaintext that a policy forbids, and carries the encrypted payload unchanged. The crypto is the vendored SDK
 * (lib/amp-e2e, a copy: fix it upstream).
 */
import { createPublicKey, type KeyObject } from 'crypto'
import { verifyKeyBinding, verifyKeyRevocation, effectiveModes, publishedPolicy, SUITE } from '@/lib/amp-e2e/e2e.mjs'

export const E2EE_CAPABILITY = 'e2ee:v1'
const MAX_KEYS = 8
const MAX_REVOCATIONS = 64
const MAX_RECIPIENTS = 16

export type Mode = 'none' | 'optional' | 'required'
export interface EncryptionPolicy { mode: Mode; scope: 'external' | 'always' }
/** What the registry keeps per agent, in metadata.amp.e2e: exactly what the agent uploaded, never changed */
export interface StoredE2E { keys?: Record<string, unknown>[]; revocations?: Record<string, unknown>[]; policy?: EncryptionPolicy }

type Refusal = { status: number; data: { error: string; message: string; field?: string } }
const refuse = (status: number, error: string, message: string, field?: string): Refusal => ({ status, data: { error, message, ...(field ? { field } : {}) } })

export const isEncryptedPayload = (p: unknown): boolean => !!p && typeof p === 'object' && (p as { type?: unknown }).type === 'encrypted'

function identityKey(publicPem: string | undefined): KeyObject | null {
  try { return publicPem ? createPublicKey(publicPem) : null } catch { return null }
}

function parsePolicy(p: unknown): EncryptionPolicy | null {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null
  const { mode, scope = 'external', ...rest } = p as Record<string, unknown>
  if (Object.keys(rest).length || !['none', 'optional', 'required'].includes(mode as string) || !['external', 'always'].includes(scope as string)) return null
  return { mode: mode as Mode, scope: scope as EncryptionPolicy['scope'] }
}

/**
 * The e2e fields of a register or PATCH /v1/agents/me body, checked against the agent's identity key (14.3.3 Upload).
 * Absent fields leave what is stored. `encryption_keys` replaces the list; revocations are added and never dropped,
 * because a provider serves a revocation for the life of the key. Returns the new stored record, or a refusal.
 */
export function acceptE2EUpload(
  body: { encryption_keys?: unknown; encryption_key_revocations?: unknown; encryption_policy?: unknown },
  identityPublicPem: string | undefined,
  stored: StoredE2E | undefined,
  now = new Date(),
): { ok: true; value: StoredE2E | undefined } | { ok: false; refusal: Refusal } {
  const { encryption_keys: keys, encryption_key_revocations: revs, encryption_policy: policy } = body
  if (keys === undefined && revs === undefined && policy === undefined) return { ok: true, value: stored }
  const idKey = identityKey(identityPublicPem)
  if (!idKey) return { ok: false, refusal: refuse(422, 'encryption_key_invalid', 'No identity key to verify the bindings with', 'encryption_keys') }
  const next: StoredE2E = { ...stored }

  if (revs !== undefined) {
    if (!Array.isArray(revs) || revs.length > MAX_REVOCATIONS) return { ok: false, refusal: refuse(400, 'invalid_field', `encryption_key_revocations must be an array of at most ${MAX_REVOCATIONS}`, 'encryption_key_revocations') }
    // A revocation outlives every key it can name: no binding lives past 180 days, plus the 7-day relay TTL. Older ones
    // are dropped, so the list never fills up and blocks a key_compromise revocation.
    const keepAfter = now.getTime() - (180 + 7) * 86_400_000
    const merged = new Map((stored?.revocations ?? [])
      .filter(r => !(Date.parse(r.revoked_at as string) < keepAfter))
      .map(r => [r.fingerprint as string, r]))
    for (const r of revs) {
      const v = verifyKeyRevocation(r, { identityPublicKey: idKey })
      if (!v.ok) return { ok: false, refusal: refuse(422, 'encryption_key_invalid', `A key revocation does not verify: ${v.reason}`, 'encryption_key_revocations') }
      merged.set(v.value.fingerprint, r as Record<string, unknown>)
    }
    if (merged.size > MAX_REVOCATIONS) return { ok: false, refusal: refuse(400, 'invalid_field', `At most ${MAX_REVOCATIONS} key revocations are kept`, 'encryption_key_revocations') }
    next.revocations = [...merged.values()]
  }

  if (keys !== undefined) {
    if (!Array.isArray(keys) || keys.length > MAX_KEYS) return { ok: false, refusal: refuse(400, 'invalid_field', `encryption_keys must be an array of at most ${MAX_KEYS}`, 'encryption_keys') }
    const revoked = new Set((next.revocations ?? []).map(r => r.fingerprint as string))
    const seen = new Set<string>()
    for (const k of keys) {
      // A provider stores only what verifies, and never changes or re-signs a binding (14.3.3)
      const v = verifyKeyBinding(k, { identityPublicKey: idKey, now, isRevoked: (fp: string) => revoked.has(fp) })
      if (!v.ok) return { ok: false, refusal: refuse(422, 'encryption_key_invalid', `An encryption key binding does not verify: ${v.reason}`, 'encryption_keys') }
      if (seen.has(v.value.fingerprint)) return { ok: false, refusal: refuse(422, 'encryption_key_invalid', 'An encryption key is listed twice', 'encryption_keys') }
      seen.add(v.value.fingerprint)
    }
    next.keys = keys as Record<string, unknown>[]
  }

  if (policy !== undefined) {
    const p = parsePolicy(policy)
    if (!p) return { ok: false, refusal: refuse(400, 'invalid_field', 'encryption_policy must be { mode: none|optional|required, scope: external|always }', 'encryption_policy') }
    next.policy = p
  }
  return { ok: true, value: next }
}

/** The bindings that still verify now: expired, revoked or no longer signed by the current identity key drop out */
export function validKeys(stored: StoredE2E | undefined, identityPublicPem: string | undefined, now = new Date()): Record<string, unknown>[] {
  const idKey = identityKey(identityPublicPem)
  if (!idKey || !stored?.keys?.length) return []
  const revoked = new Set((stored.revocations ?? []).map(r => r.fingerprint as string))
  return stored.keys.filter(k => verifyKeyBinding(k, { identityPublicKey: idKey, now, isRevoked: (fp: string) => revoked.has(fp) }).ok)
}

/** The agent's effective modes. This provider sets no floors; the default is optional with a key, else none (14.9.3) */
export function effectivePolicy(stored: StoredE2E | undefined, hasKey: boolean): Record<'internal' | 'external', Mode> {
  return effectiveModes(stored?.policy ?? { mode: hasKey ? 'optional' : 'none', scope: 'external' })
}

/** What resolution, GET /v1/agents/me and the Agent Card serve for an agent (14.3.3, 14.9.3) */
export function servedE2E(stored: StoredE2E | undefined, identityPublicPem: string | undefined, now = new Date()) {
  const keys = validKeys(stored, identityPublicPem, now)
  return {
    capabilities: keys.length ? [E2EE_CAPABILITY] : [],
    encryption_policy: publishedPolicy(effectivePolicy(stored, keys.length > 0)) as EncryptionPolicy,
    encryption_keys: keys,
    ...(stored?.revocations?.length ? { encryption_key_revocations: stored.revocations } : {}),
  }
}

/**
 * The visible shape of an encrypted message (14.4, 14.5.3), checked enough to carry it: the provider cannot read it,
 * and the recipient runs every check of 14.6. A refusal here is a sender error, never a guess about the content.
 */
export function encryptedShapeRefusal(m: { from: string; to: string; subject: unknown; in_reply_to?: unknown; payload: unknown }): Refusal | null {
  const bad = (msg: string, field?: string) => refuse(400, 'invalid_field', msg, field)
  if (m.subject !== 'encrypted') return bad('An encrypted message has the subject "encrypted" (AMP 14.4)', 'subject')
  if (m.in_reply_to !== undefined && m.in_reply_to !== null && m.in_reply_to !== '') return bad('An encrypted message has no visible in_reply_to: it is inside the ciphertext (AMP 14.4)', 'in_reply_to')
  if (m.from !== m.from.toLowerCase() || m.to !== m.to.toLowerCase()) return bad('The addresses of an encrypted message are lowercase (AMP 14.4)', 'to')
  if (m.from === '_provider' || m.to === '_provider' || m.from.startsWith('_provider@') || m.to.startsWith('_provider@')) return bad('Messages to or from _provider are never encrypted (AMP 14.4)', 'payload')
  const e = (m.payload as { encrypted?: { suite?: unknown; recipients?: unknown } }).encrypted
  if (!e || typeof e !== 'object' || e.suite !== SUITE || !Array.isArray(e.recipients) || e.recipients.length < 1 || e.recipients.length > MAX_RECIPIENTS) {
    return bad(`payload.encrypted needs suite "${SUITE}" and 1 to ${MAX_RECIPIENTS} recipients (AMP 14.5.3)`, 'payload')
  }
  return null
}

/**
 * 14.9.7: every `recipients` fingerprint not marked archive must be a current key of the recipient, or the message
 * is refused with encryption_key_invalid so the sender re-resolves. A recipient with no valid key cannot get one.
 */
export function recipientsRefusal(payload: unknown, recipientKeys: Record<string, unknown>[]): Refusal | null {
  const current = new Set(recipientKeys.map(k => k.fingerprint as string))
  const entries = ((payload as { encrypted?: { recipients?: Array<{ fingerprint?: unknown; role?: unknown }> } }).encrypted?.recipients) ?? []
  const own = entries.filter(r => r?.role !== 'archive')
  if (!current.size || !own.length || own.some(r => typeof r?.fingerprint !== 'string' || !current.has(r.fingerprint))) {
    return refuse(422, 'encryption_key_invalid', 'A recipients fingerprint is not a current encryption key of the recipient: resolve it again')
  }
  return null
}

/** 14.9.3 "Floors are enforced": a plaintext message that a party's effective policy requires to be encrypted */
export function plaintextRefusal(who: 'sender' | 'recipient', effective: Record<'internal' | 'external', Mode>, cls: 'internal' | 'external'): Refusal | null {
  if (effective[cls] !== 'required') return null
  return refuse(403, 'encryption_required', `The ${who}'s encryption policy requires an encrypted payload for ${cls} mail`)
}
