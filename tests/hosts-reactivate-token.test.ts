/** Reactivating a host never returns the access token saved for it (F058). */
import { it, expect, vi } from 'vitest'

vi.mock('@/lib/hosts-config', async (o) => ({
  ...(await o<any>()),
  loadAllHostsRaw: () => [{ id: 'away', name: 'Away', url: 'http://away:23000', enabled: false, token: 'secret-token' }],
  updateHostRaw: () => ({ success: true }),
  clearHostsCache: () => {},
}))
const { reactivateHost } = await import('@/services/hosts-service')

it('answers with the host and whether it has a token, never the token', async () => {
  const r = await reactivateHost('away')
  expect(r).toMatchObject({ status: 200, data: { success: true, host: { id: 'away', hasToken: true } } })
  expect(JSON.stringify(r)).not.toContain('secret-token')
})
