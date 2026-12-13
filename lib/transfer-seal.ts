/**
 * Sealing an agent's secret files for a host-to-host transfer (AI Maestro's own transfer format, not AMP).
 *
 * The target issues a one-time X25519 key (issueSealKey). The source seals the files to it: X25519 ECDH with a
 * fresh key of its own, HKDF-SHA256, AES-256-GCM. The target opens the box once (takeSealKey deletes the key
 * whether or not the box opens). A plain export has no seal key, so it never carries a private key in any form.
 * Format: docs/FEATURE-EXPORT.md, "Transfer package".
 */
import { createPrivateKey, createPublicKey, createCipheriv, createDecipheriv, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, sign, verify, type KeyObject } from 'crypto'

export const SEAL_FORMAT = 'aimaestro-transfer-seal-1'
export const SEAL_KEY_TTL_MS = 5 * 60 * 1000
const MAX_OPEN_KEYS = 32

export interface SealedBox {
  format: typeof SEAL_FORMAT
  keyId: string
  ephemeralPublicKey: string // SPKI DER, base64
  salt: string
  iv: string
  tag: string
  ciphertext: string
}

// globalThis: the route that issues a key and the route that imports may load this module separately
const openKeys: Map<string, { privateKey: KeyObject; expires: number }> = ((globalThis as Record<string, unknown>).__aimSealKeys ??= new Map()) as Map<string, { privateKey: KeyObject; expires: number }>

function dropExpired(now: number) {
  for (const [id, k] of openKeys) if (k.expires <= now) openKeys.delete(id)
}

/** A one-time key for one incoming transfer: kept in memory for SEAL_KEY_TTL_MS, used once. */
export function issueSealKey(now = Date.now()): { keyId: string; publicKey: string; expiresAt: string; features: string[] } {
  dropExpired(now)
  // an unauthenticated route fills this map: the oldest key goes first
  while (openKeys.size >= MAX_OPEN_KEYS) openKeys.delete(openKeys.keys().next().value as string)
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const keyId = randomUUID()
  openKeys.set(keyId, { privateKey, expires: now + SEAL_KEY_TTL_MS })
  // features: what this importer takes from the box. 'sealed-devices': the device key (older targets ignore it there).
  // 'estate': estate.yaml items (F168) in estate/ and secret ones in the box
  return { keyId, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), expiresAt: new Date(now + SEAL_KEY_TTL_MS).toISOString(), features: ['sealed-devices', 'estate'] }
}

/** The private half of a seal key, removed from memory: a second call, or a call after it expired, gets null. */
export function takeSealKey(keyId: string, now = Date.now()): KeyObject | null {
  const k = openKeys.get(keyId)
  openKeys.delete(keyId)
  return k && k.expires > now ? k.privateKey : null
}

function boxKey(shared: Buffer, salt: Buffer, keyId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, salt, `${SEAL_FORMAT}|${keyId}`, 32))
}

/** Seal `plain` to the target's one-time key. `aad` binds the box to its package (the agent id). */
export function seal(target: { keyId: string; publicKey: string }, plain: Buffer, aad: string): SealedBox {
  const targetKey = createPublicKey({ key: Buffer.from(target.publicKey, 'base64'), format: 'der', type: 'spki' })
  if (targetKey.asymmetricKeyType !== 'x25519') throw new Error('The target\'s seal key is not an X25519 key')
  const eph = generateKeyPairSync('x25519')
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', boxKey(diffieHellman({ privateKey: eph.privateKey, publicKey: targetKey }), salt, target.keyId), iv)
  cipher.setAAD(Buffer.from(`${target.keyId}|${aad}`))
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()])
  return {
    format: SEAL_FORMAT,
    keyId: target.keyId,
    ephemeralPublicKey: eph.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  }
}

/** Open a box with the private seal key. Throws when the box was sealed to another key, changed, or moved to another package. */
export function openSealed(box: SealedBox, privateKey: KeyObject, aad: string): Buffer {
  if (box?.format !== SEAL_FORMAT) throw new Error('Unknown sealed format')
  const eph = createPublicKey({ key: Buffer.from(box.ephemeralPublicKey, 'base64'), format: 'der', type: 'spki' })
  const tag = Buffer.from(box.tag, 'base64')
  if (tag.length !== 16) throw new Error('Bad authentication tag')
  const decipher = createDecipheriv('aes-256-gcm', boxKey(diffieHellman({ privateKey, publicKey: eph }), Buffer.from(box.salt, 'base64'), box.keyId), Buffer.from(box.iv, 'base64'), { authTagLength: 16 })
  decipher.setAAD(Buffer.from(`${box.keyId}|${aad}`))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(Buffer.from(box.ciphertext, 'base64')), decipher.final()])
}

/** The raw Ed25519 public key (hex) of a PEM private key. Throws for an empty, broken or non-Ed25519 key. */
export function ed25519PublicHexOfPrivate(privatePem: string): string {
  const key = createPrivateKey(privatePem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key')
  return createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(12).toString('hex')
}

/** The raw Ed25519 public key (hex) of a PEM public key. */
export function ed25519PublicHex(publicPem: string): string {
  const key = createPublicKey(publicPem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key')
  return key.export({ type: 'spki', format: 'der' }).subarray(12).toString('hex')
}

const proofMessage = (keyId: string, agentId: string) => Buffer.from(`aimaestro-transfer-proof-1|${keyId}|${agentId}`)

/** The target's proof that it installed the agent's private key for this transfer: an Ed25519 signature, base64. */
export function proveKeyInstalled(privatePem: string, keyId: string, agentId: string): string {
  return sign(null, proofMessage(keyId, agentId), privatePem).toString('base64')
}

/** True when `proof` was made by the private key of `publicPem` for this transfer. */
export function checkKeyProof(publicPem: string, keyId: string, agentId: string, proof: unknown): boolean {
  if (typeof proof !== 'string' || !proof) return false
  try { return verify(null, proofMessage(keyId, agentId), publicPem, Buffer.from(proof, 'base64')) } catch { return false }
}
