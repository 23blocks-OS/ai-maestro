/** B061 rule 6: the address list shows what an agent answers to, and cannot be edited */
import { describe, it, expect, vi } from 'vitest'

const agent = { id: 'a1', name: 'bob', metadata: { amp: { address: 'bob@acme.aimaestro.local' } } }
vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getAgent: (id: string) => (id === 'a1' ? agent : null),
  getAgentAMPAddresses: () => [{ address: 'Bob@acme.aimaestro.local', provider: 'aimaestro.local', type: 'local' }, { address: 'bob-extra@acme.aimaestro.local', provider: 'aimaestro.local', type: 'local' }],
}))
vi.mock('@/lib/agent-addresses', () => ({ agentAddresses: () => ['bob@acme.aimaestro.local', 'bob@acme.crabmail.ai'] }))

import { listAMPAddresses, getAMPAddress, addAMPAddressToAgent, updateAMPAddressOnAgent, removeAMPAddressFromAgent } from '@/services/agents-messaging-service'

describe('agent AMP addresses', () => {
  it('lists the addresses the agent answers to, and an old stored one apart, read-only', () => {
    const r = listAMPAddresses('a1')
    expect(r.status).toBe(200)
    expect((r.data as any).addresses).toEqual([{ address: 'bob@acme.aimaestro.local', primary: true }, { address: 'bob@acme.crabmail.ai', primary: false }])
    // The registered address is stored too: only the extra one is listed apart
    expect((r.data as any).stored.map((x: any) => x.address)).toEqual(['bob-extra@acme.aimaestro.local'])
    expect(listAMPAddresses('nobody').status).toBe(404)
    expect(getAMPAddress('a1', 'bob%40acme.crabmail.ai').status).toBe(200)
    expect(getAMPAddress('a1', 'bob-extra@acme.aimaestro.local').status).toBe(404)
  })

  it('adding, changing or removing one answers 410', () => {
    expect(addAMPAddressToAgent('a1', { address: 'x@acme.aimaestro.local', provider: 'aimaestro.local', type: 'local' } as any).status).toBe(410)
    expect(updateAMPAddressOnAgent('a1', 'x', {}).status).toBe(410)
    expect(removeAMPAddressFromAgent('a1', 'x').status).toBe(410)
  })
})
