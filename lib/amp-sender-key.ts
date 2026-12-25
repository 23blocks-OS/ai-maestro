/**
 * The key a pulled message is checked against (F169, docs/design/full-host-external-pull.md 4.2 step 5).
 *
 * Pending messages carry no sender key, so the host finds it the way the plugin does since 1.19.66: the agent's own
 * pin store first (`<AMP_DIR>/e2e/pins.json`, the identity key in `e2e/identity/<fingerprint>.pem`), else, at first
 * contact, the sender's own provider (`GET <base>/agents/resolve/<address>`): through the agent's registration
 * there with its key, else the endpoint the provider publishes (AMP 06 discovery, https, no credential). A key the
 * message brings along is never used. A first contact is pinned only after the signature checked out against the
 * resolved key (pinSender), under the lock file amp-e2e.mjs uses, and never replaces a pin.
 */
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { calculateFingerprint } from '@/lib/amp-keys'
import { fetchProviderDocument, publicHexFromPem } from '@/lib/amp-federation-auth'
import { readBounded, writeNewFile } from '@/lib/amp-pending-pull.mjs'

export interface PullRegistration {
  /** The registration file's provider name */
  provider: string
  address: string
  /** Addresses this mailbox had before a move, lower-cased: they still receive (AMP 22.5.6) */
  formerAddresses?: string[]
  apiKey: string
  /** The API base (…/v1), on the apiUrl origin */
  base: string
}

export type SenderKey =
  | { status: 'pinned' | 'resolved'; publicHex: string; fingerprint: string }
  /** The provider serves another key than the pinned one: not used, not pinned */
  | { status: 'key_changed'; pinned: string; served: string }
  | { status: 'none' }

const RESOLVE_TIMEOUT_MS = 5_000
const RESOLVE_MAX_BYTES = 64 * 1024
const MISS_TTL_MS = 10 * 60_000
// A sender that could not be resolved is not asked again for 10 minutes (the plugin keeps the same marker per address)
const misses = ((globalThis as Record<string, unknown>).__aimSenderKeyMisses as Map<string, number>) ||
  ((globalThis as Record<string, unknown>).__aimSenderKeyMisses = new Map<string, number>())

const pinsFile = (ampDir: string) => path.join(ampDir, 'e2e', 'pins.json')
/** amp-helper.sh amp_identity_key_path: the fingerprint, URL-safe, without padding */
export const identityKeyPath = (ampDir: string, fp: string) =>
  path.join(ampDir, 'e2e', 'identity', `${fp.replace(/^SHA256:/, '').replace(/\//g, '_').replace(/\+/g, '-').replace(/=/g, '')}.pem`)

function readPins(ampDir: string): Record<string, { identity_fingerprint?: string }> {
  try { return JSON.parse(fs.readFileSync(pinsFile(ampDir), 'utf8')) || {} } catch { return {} }
}

function hexOfKeyFile(file: string): string | null {
  try { return publicHexFromPem(fs.readFileSync(file, 'utf8')) } catch { return null }
}

/** `name@tenant.provider`: the provider is the last two labels (parse_address) */
function providerOf(address: string): string {
  const domain = (address.split('@')[1] || '').toLowerCase()
  return domain.split('.').slice(-2).join('.')
}

/** Where to resolve the sender: the agent's registration with its provider (with the key), else the published endpoint */
async function resolveTarget(address: string, regs: PullRegistration[]): Promise<{ url: string; apiKey?: string } | null> {
  const p = providerOf(address)
  if (!p.includes('.')) return null
  const reg = regs.find(r => { const rp = r.provider.toLowerCase(); return rp === p || rp.endsWith(`.${p}`) })
  if (reg) return { url: `${reg.base}/agents/resolve/`, apiKey: reg.apiKey }
  const doc = await fetchProviderDocument(p) as { endpoint?: unknown } | null
  const ep = typeof doc?.endpoint === 'string' ? doc.endpoint : ''
  const m = /^https:\/\/([a-z0-9.-]+)(\/[!-~]*)?$/.exec(ep)
  if (!m || !(m[1] === p || m[1].endsWith(`.${p}`))) return null
  return { url: `${ep.replace(/\/+$/, '')}/agents/resolve/` }
}

async function resolveAtProvider(address: string, regs: PullRegistration[], fetchImpl: typeof fetch): Promise<{ publicHex: string; fingerprint: string } | null> {
  const missAt = misses.get(address)
  if (missAt && Date.now() - missAt < MISS_TTL_MS) return null
  try {
    const target = await resolveTarget(address, regs)
    if (target) {
      const res = await fetchImpl(`${target.url}${encodeURIComponent(address)}`, {
        headers: { Accept: 'application/json', ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
      })
      // The sender's provider is chosen by the sender: never read more than the cap
      const text = res.ok ? await readBounded(res, RESOLVE_MAX_BYTES) : ''
      if (!res.ok) await res.body?.cancel().catch(() => {})
      const d = text ? JSON.parse(text) : null
      // The answer must be about this address; the key may be PEM or 64 hex characters
      if (d && String(d.address || '').toLowerCase() === address && typeof d.public_key === 'string') {
        const publicHex = publicHexFromPem(d.public_key)
        const fingerprint = publicHex ? calculateFingerprint(publicHex) : ''
        if (publicHex && (!d.fingerprint || d.fingerprint === fingerprint)) {
          misses.delete(address)
          return { publicHex, fingerprint }
        }
      }
    }
  } catch { /* below */ }
  misses.set(address, Date.now())
  return null
}

/** The sender's key: pinned, resolved at first contact, changed (refuse), or none (deliver as untrusted) */
export async function senderKey(ampDir: string, from: string, regs: PullRegistration[], fetchImpl: typeof fetch = fetch): Promise<SenderKey> {
  const address = from.toLowerCase()
  const pinned = readPins(ampDir)[address]?.identity_fingerprint
  if (pinned) {
    const hex = hexOfKeyFile(identityKeyPath(ampDir, pinned))
    if (hex && calculateFingerprint(hex) === pinned) return { status: 'pinned', publicHex: hex, fingerprint: pinned }
  }
  const served = await resolveAtProvider(address, regs, fetchImpl)
  if (!served) return { status: 'none' }
  if (pinned && pinned !== served.fingerprint) return { status: 'key_changed', pinned, served: served.fingerprint }
  return { status: 'resolved', ...served }
}

async function withPinLock<T>(lockFile: string, fn: () => T): Promise<T> {
  for (let i = 0; ; i++) {
    try { fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx', mode: 0o600 }); break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      // amp-e2e.mjs takes over a lock older than a minute
      try { if (Date.now() - fs.statSync(lockFile).mtimeMs > 60_000) fs.rmSync(lockFile, { force: true }) } catch { /* gone */ }
      if (i >= 100) throw new Error('pins.json is busy')
      await new Promise(r => setTimeout(r, 50))
    }
  }
  try { return fn() } finally { fs.rmSync(lockFile, { force: true }) }
}

/**
 * Pin a first contact after its signature checked out: the key file, then the pin, never replacing one. Best
 * effort: a failed pin costs a resolve next time, never the message.
 */
export async function pinSender(ampDir: string, from: string, publicHex: string): Promise<void> {
  const address = from.toLowerCase()
  const fp = calculateFingerprint(publicHex)
  const e2e = path.join(ampDir, 'e2e')
  try {
    fs.mkdirSync(path.join(e2e, 'identity'), { recursive: true, mode: 0o700 })
    const pem = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicHex, 'hex')]), format: 'der', type: 'spki' })
      .export({ type: 'spki', format: 'pem' }).toString()
    await writeNewFile(identityKeyPath(ampDir, fp), pem, 0o644)
    await withPinLock(`${pinsFile(ampDir)}.lock`, () => {
      let pins: Record<string, Record<string, unknown>> = {}
      if (fs.existsSync(pinsFile(ampDir))) {
        const text = fs.readFileSync(pinsFile(ampDir), 'utf8')
        // One that exists but cannot be read is never replaced
        pins = text.trim() ? JSON.parse(text) : {}
      }
      if (pins[address]?.identity_fingerprint) return
      pins[address] = { ...(pins[address] || {}), identity_fingerprint: fp, identity_pinned_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') }
      const tmp = `${pinsFile(ampDir)}.tmp${process.pid}.${crypto.randomBytes(6).toString('hex')}`
      fs.writeFileSync(tmp, JSON.stringify(pins, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      fs.renameSync(tmp, pinsFile(ampDir))
    })
  } catch (err) {
    console.warn(`[ExternalPull] could not pin ${address}: ${(err as Error).message}`)
  }
}

export function __clearSenderKeyMisses(): void { misses.clear() }
