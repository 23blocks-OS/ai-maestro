/** B063 rule 2: which directory homes publishDirectory treats as this host's own */
import { describe, it, expect, vi } from 'vitest'

// This host is "mac", once called "old-mac". "peer" is in hosts.json with an alias 10.0.0.18, its old LAN IP, which
// DHCP has since given to this machine, so isSelf falls back to yes for "peer" too.
vi.mock('@/lib/hosts-config', () => ({
  isSelf: (h: string) => ['mac', 'old-mac', 'local', 'peer'].includes(h.toLowerCase()),
  getHostById: (h: string) => (['mac', 'peer'].includes(h.toLowerCase()) ? { id: h } : undefined),
  getOrganization: () => null,
}))
vi.mock('@/lib/agent-registry', () => ({ loadAgents: () => [] }))
vi.mock('@/lib/agent-addresses', () => ({ agentAddresses: () => [] }))
vi.mock('@/lib/person-address', () => ({ personAddress: (id: string) => id }))
vi.mock('@/services/people-service', () => ({ listPeople: () => ({ data: { people: [] } }) }))

const { isMyHome } = await import('@/lib/mesh-directory-own')
const { syncLocal, valuesOf, entryKey } = await import('@/lib/mesh-directory')

describe('isMyHome (B063 rule 2)', () => {
  it('this host and its old id are mine; a peer in hosts.json never is, even when isSelf says yes', () => {
    const mine = isMyHome('mac')
    expect(['mac', 'MAC', 'old-mac', 'local'].map(mine)).toEqual([true, true, true, true])
    expect(['peer', 'stranger'].map(mine)).toEqual([false, false])
  })

  it("syncLocal with it tombstones this host's old-id entries and leaves the live peer's entries alone", () => {
    const dir: any = {}
    syncLocal(dir, [{ type: 'agent', id: 'p1', values: { name: 'backend' } }], 'peer', 1)
    syncLocal(dir, [{ type: 'agent', id: 'o1', values: { name: 'gone' } }], 'old-mac', 1)
    syncLocal(dir, [], 'mac', 2, isMyHome('mac'))
    expect(valuesOf(dir[entryKey('agent', 'p1')])).toMatchObject({ home: 'peer', deleted: false })
    expect(valuesOf(dir[entryKey('agent', 'o1')])).toMatchObject({ home: 'old-mac', deleted: true })
  })
})
