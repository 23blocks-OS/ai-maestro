/** F169 section 7: each host lists the agents with an outside AMP registration on it, for the fleet view */
import { describe, it, expect } from 'vitest'
import { getSelfHostId } from '@/lib/hosts-config'
import { checkExternalPull } from '@/services/doctor-checks'

describe('checkExternalPull', () => {
  it('lists local, live, non-remote agents with an outside registration; always passes', () => {
    const agents = [
      { id: '1', name: 'here' },
      { id: '2', name: 'here-too', hostId: getSelfHostId() },
      { id: '3', name: 'elsewhere', hostId: 'acme-other-host', hostUrl: 'http://203.0.113.7:23000' },
      { id: '4', name: 'gone', deletedAt: '2026-12-01' },
      { id: '5', name: 'vm', deployment: { type: 'cloud', cloud: { provider: 'remote' } } },
      { id: '6', name: 'local-mail-only' },
    ] as any[]
    const c = checkExternalPull(agents, id => id !== '6')
    expect(c).toMatchObject({ name: 'external-pull', status: 'pass', category: 'agents', message: '2 agent(s) have an outside AMP registration on this host' })
    expect(c.details).toEqual({ agents: [{ id: '1', name: 'here' }, { id: '2', name: 'here-too' }] })
  })
})
