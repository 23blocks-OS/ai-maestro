/** B020: AI Maestro's own keys move into the vault and are never lost on the way */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { loadServiceSecrets, serviceSecret, migrateToVault, storeServiceSecret, vaultReady } from '@/lib/service-secrets'

const fakeVault = (start: Record<string, string> = {}, o: { failGet?: boolean; failSet?: boolean; mangle?: boolean } = {}) => {
  const store = { ...start }
  return {
    store,
    getSecret: async (n: string) => { if (o.failGet) throw new Error('locked'); return store[n] ?? null },
    setSecret: async (n: string, v: string) => { if (o.failSet) throw new Error('denied'); store[n] = o.mangle ? v + 'x' : v },
    hasSecret: async (n: string) => n in store,
    deleteSecret: async (n: string) => { delete store[n] },
  }
}

beforeEach(() => { delete (globalThis as any).__aimServiceSecrets; vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}) })

describe('service secrets in the vault (B020)', () => {
  it('loads what the vault holds', async () => {
    await loadServiceSecrets(fakeVault({ ANTHROPIC_API_KEY: 'sk-ant-123456' }) as any)
    expect(vaultReady()).toBe(true)
    expect(serviceSecret('ANTHROPIC_API_KEY')).toBe('sk-ant-123456')
  })

  it('moves a plain copy, reads it back, then removes the copy', async () => {
    const v = fakeVault()
    await loadServiceSecrets(v as any)
    const removed = vi.fn()
    expect(await migrateToVault('AIM_ATTACHMENT_TOKEN_KEY', 'abcdef123456', removed, v as any)).toBe('moved')
    expect(v.store.AIM_ATTACHMENT_TOKEN_KEY).toBe('abcdef123456')
    expect(removed).toHaveBeenCalledOnce()
    expect(serviceSecret('AIM_ATTACHMENT_TOKEN_KEY')).toBe('abcdef123456')
  })

  it('keeps the copy when the vault fails, refuses, or reads back something else', async () => {
    for (const o of [{ failGet: true }, { failSet: true }, { mangle: true }]) {
      delete (globalThis as any).__aimServiceSecrets
      const v = fakeVault({}, o)
      await loadServiceSecrets(v as any)
      const removed = vi.fn()
      expect(await migrateToVault('AIM_MEMORY_CLASSIFIER_KEY', 'key-123456', removed, v as any)).toBe('kept')
      expect(removed).not.toHaveBeenCalled()
    }
  })

  it('a different value already in the vault wins, and the copy is left alone', async () => {
    const v = fakeVault({ AIM_MEMORY_CLASSIFIER_KEY: 'vault-key-1' })
    await loadServiceSecrets(v as any)
    const removed = vi.fn()
    expect(await migrateToVault('AIM_MEMORY_CLASSIFIER_KEY', 'file-key-22', removed, v as any)).toBe('kept')
    expect(removed).not.toHaveBeenCalled()
    expect(serviceSecret('AIM_MEMORY_CLASSIFIER_KEY')).toBe('vault-key-1')
  })

  it('stores nothing when the vault did not answer at start', async () => {
    const v = fakeVault({}, { failGet: true })
    await loadServiceSecrets(v as any)
    expect(await storeServiceSecret('AIM_ATTACHMENT_TOKEN_KEY', 'abcdef123456', v as any)).toBe(false)
  })
})

describe('forgetting', () => {
  it('leaves the vault alone unless the server loaded it at start', async () => {
    const { forgetServiceSecret } = await import('@/lib/service-secrets')
    const v = fakeVault({ AIM_MEMORY_CLASSIFIER_KEY: 'vault-key-1' })
    await forgetServiceSecret('AIM_MEMORY_CLASSIFIER_KEY', v as any)
    expect(v.store.AIM_MEMORY_CLASSIFIER_KEY).toBe('vault-key-1')
    await loadServiceSecrets(v as any)
    await forgetServiceSecret('AIM_MEMORY_CLASSIFIER_KEY', v as any)
    expect(v.store.AIM_MEMORY_CLASSIFIER_KEY).toBeUndefined()
  })
})
