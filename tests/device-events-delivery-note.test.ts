import { describe, it, expect, vi } from 'vitest'
vi.mock('@/lib/agent-registry', () => ({ getAgent: vi.fn() }))
vi.mock('@/lib/message-send', () => ({ sendFromUI: vi.fn() }))
import { deliveryNote } from '@/lib/device-events'

describe('deliveryNote (B037)', () => {
  it('says whether the agent saw the input, or why it waits', () => {
    expect(deliveryNote({ verified: true, verifiedBy: 'pane' })).toBe('seen (pane)')
    expect(deliveryNote({ deferred: true })).toMatch(/busy/)
    expect(deliveryNote({ notified: true })).toMatch(/not proven/)
    expect(deliveryNote({ notified: false })).toMatch(/inbox only/)
  })
})
