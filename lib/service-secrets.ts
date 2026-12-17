/**
 * AI Maestro's own secrets in the vault (B020): the ones the service uses itself, not an agent.
 *
 * The vault is async (Keychain, libsecret, the encrypted file) and some readers are not (the attachment token is
 * signed inside a sync call), so the server loads these once at start (server.mjs, before Next) into a cache on
 * globalThis, which the custom server and the Next routes share. A value that cannot go to the vault stays where
 * it was: a failed vault never loses a key. Not here on purpose: ~/.aimaestro/claude-oauth-token, which exists for a
 * server that cannot reach the login Keychain (services/doctor-checks.ts), so the vault cannot hold it.
 */
import * as vault from '@/lib/secret-vault.mjs'

export const CLASSIFIER_KEY = 'AIM_MEMORY_CLASSIFIER_KEY'
export const ATTACHMENT_KEY = 'AIM_ATTACHMENT_TOKEN_KEY'
export const ANTHROPIC_KEY = 'ANTHROPIC_API_KEY'
/** The bearer for the platform's agent-wake hook (F163, lib/remote-wake-hook.ts) */
export const REMOTE_WAKE_KEY = 'AIM_REMOTE_WAKE_TOKEN'
const NAMES = [CLASSIFIER_KEY, ATTACHMENT_KEY, ANTHROPIC_KEY, REMOTE_WAKE_KEY]

type Vault = Pick<typeof vault, 'getSecret' | 'setSecret' | 'hasSecret' | 'deleteSecret'>
interface Cache { ok: boolean; values: Map<string, string> }
const g = globalThis as { __aimServiceSecrets?: Cache }
const cache = (): Cache => (g.__aimServiceSecrets ??= { ok: false, values: new Map() })

/** The value loaded at start, or undefined (not set, or the vault could not be read) */
export function serviceSecret(name: string): string | undefined {
  return cache().values.get(name)
}

/** Did the vault answer at start? Without it, values stay in their old files */
export function vaultReady(): boolean {
  return cache().ok
}

/** Read every service secret once. Never throws: a vault that fails leaves the old files in use */
export async function loadServiceSecrets(v: Vault = vault): Promise<void> {
  try {
    for (const name of NAMES) {
      const value = await v.getSecret(name)
      if (value) cache().values.set(name, value)
    }
    cache().ok = true
  } catch (err) {
    cache().ok = false
    console.warn(`[Secrets] The vault could not be read, service keys stay in their files: ${(err as Error).message}`)
  }
}

/** Read one value again (rotated since start). Only on a server whose vault answered at start; else the cached value */
export async function reloadServiceSecret(name: string, v: Vault = vault): Promise<string | undefined> {
  if (!cache().ok) return serviceSecret(name)
  try {
    const value = await v.getSecret(name)
    if (value) cache().values.set(name, value)
    else cache().values.delete(name)
    return value || undefined
  } catch {
    return serviceSecret(name)
  }
}

/** Put a value in the vault and read it back. True only when the vault holds exactly this value */
export async function storeServiceSecret(name: string, value: string, v: Vault = vault): Promise<boolean> {
  if (!cache().ok) return false
  try {
    await v.setSecret(name, value)
    if ((await v.getSecret(name)) !== value) return false
    cache().values.set(name, value)
    return true
  } catch (err) {
    console.warn(`[Secrets] ${name} stays in its file: ${(err as Error).message}`)
    return false
  }
}

export async function forgetServiceSecret(name: string, v: Vault = vault): Promise<void> {
  cache().values.delete(name)
  // Only a server that loaded the vault at start changes it: tests and scripts never touch a real Keychain
  if (!cache().ok) return
  try { if (await v.hasSecret(name)) await v.deleteSecret(name) } catch { /* nothing stored */ }
}

/**
 * Move a plain copy into the vault: store, read back, then remove the plain copy. Already in the vault with the
 * same value: just remove the copy. A different value in the vault wins and the copy is left alone (logged).
 */
export async function migrateToVault(name: string, plain: string | null, removePlain: () => void, v: Vault = vault): Promise<'moved' | 'kept' | 'none'> {
  if (!plain) return 'none'
  const stored = serviceSecret(name)
  if (stored && stored !== plain) {
    console.warn(`[Secrets] ${name}: the vault and the old file differ; the vault's is used, the file is left as it is`)
    return 'kept'
  }
  if (!stored && !(await storeServiceSecret(name, plain, v))) return 'kept'
  removePlain()
  console.log(`[Secrets] ${name} moved into the vault`)
  return 'moved'
}
