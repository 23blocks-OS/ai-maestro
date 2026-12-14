// The avatar service must load without sharp (old CPUs cannot load its binary) and refuse uploads with 503.
import { describe, it, expect, vi } from 'vitest'

vi.mock('sharp', () => { throw new Error('Unsupported CPU: Prebuilt binaries for Linux x64 require v2 microarchitecture') })
vi.mock('@/lib/agent-registry', () => ({
  getAgent: () => ({ id: 'agent-abc123', name: 'acme-dev' }),
  getAgentBySession: () => null,
  updateAgent: vi.fn(),
}))
vi.mock('@/lib/hosts-config', () => ({ isSelf: () => true }))
vi.mock('@/lib/host-sync', () => ({ peerAuth: () => ({}) }))

describe('avatar service without sharp', () => {
  it('imports, and an upload gets 503 instead of breaking the build', async () => {
    const { setAgentAvatar } = await import('@/services/agent-avatar-service')
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const r = await setAgentAvatar('agent-abc123', png)
    expect(r.status).toBe(503)
    expect((r.data as { message: string }).message).toMatch(/cannot process pictures/)
  })
})
