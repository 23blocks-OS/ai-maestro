/**
 * POST /api/agents/:id/heartbeat: a remote agent must present the value of its hostTokenSecret; others as before.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { agents, heartbeat } = vi.hoisted(() => ({
  agents: {} as Record<string, any>,
  heartbeat: vi.fn(() => ({ data: { success: true }, status: 200 })),
}))

vi.mock('@/lib/agent-registry', () => ({
  getAgent: (id: string) => agents[id] ?? null,
  getAgentByName: () => null,
}))
vi.mock('@/services/sessions-service', () => ({ heartbeat }))
vi.mock('@/lib/secret-vault.mjs', () => ({
  getSecret: async (name: string) => (name === 'MAX_HOST_TOKEN' ? 'host-bearer-value-456' : null),
}))

import { POST } from '@/app/api/agents/[id]/heartbeat/route'

function call(id: string, authorization?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (authorization) headers.set('Authorization', authorization)
  const req = new Request(`http://host/api/agents/${id}/heartbeat`, { method: 'POST', headers, body: JSON.stringify({ status: 'idle' }) })
  return POST(req as any, { params: Promise.resolve({ id }) })
}

beforeEach(() => {
  heartbeat.mockClear()
  agents.remote = {
    id: 'remote', name: 'max',
    deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', websocketUrl: 'ws://10.0.0.5:23000/term', tokenSecret: 'MAX_TOKEN', hostTokenSecret: 'MAX_HOST_TOKEN' } },
  }
  agents.local = { id: 'local', name: 'bob', deployment: { type: 'local' } }
})

describe('heartbeat route', () => {
  it('accepts a remote agent with its host bearer', async () => {
    const res = await call('remote', 'Bearer host-bearer-value-456')
    expect(res.status).toBe(200)
    expect(heartbeat).toHaveBeenCalledWith('remote', 'idle', undefined, undefined)
  })

  it('refuses a remote agent without the bearer, or with a wrong one, and records nothing', async () => {
    expect((await call('remote')).status).toBe(401)
    expect((await call('remote', 'Bearer nope')).status).toBe(401)
    expect(heartbeat).not.toHaveBeenCalled()
  })

  it('accepts a local agent without any bearer, as before', async () => {
    expect((await call('local')).status).toBe(200)
    expect(heartbeat).toHaveBeenCalledTimes(1)
  })
})
