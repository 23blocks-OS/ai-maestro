/**
 * POST /api/agents/:id/heartbeat, on the Next route and the headless router: a remote agent must present the value
 * of its hostTokenSecret; other agents as before.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PassThrough } from 'stream'

const ID = '0f8e2c1a-1111-4222-8333-944455556666'
const { agents, heartbeat } = vi.hoisted(() => ({
  agents: {} as Record<string, any>,
  heartbeat: vi.fn(() => ({ data: { success: true }, status: 200 })),
}))

vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig() as object),
  getAgent: (id: string) => agents[id] ?? null,
  getAgentByName: () => null,
}))
vi.mock('@/services/sessions-service', async (orig) => ({ ...(await orig() as object), heartbeat }))
vi.mock('@/lib/secret-vault.mjs', async (orig) => ({
  ...(await orig() as object),
  getSecret: async (name: string) => (name === 'REMOTE_AGENT_0F8E2C1A_1111_4222_8333_944455556666_HOST_TOKEN' ? 'host-bearer-value-456' : null),
}))

import { POST } from '@/app/api/agents/[id]/heartbeat/route'
import { createHeadlessRouter } from '@/services/headless-router'

function next(id: string, authorization?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (authorization) headers.set('Authorization', authorization)
  const req = new Request(`http://host/api/agents/${id}/heartbeat`, { method: 'POST', headers, body: JSON.stringify({ status: 'idle' }) })
  return POST(req as any, { params: Promise.resolve({ id }) }).then(r => r.status)
}

async function headless(id: string, authorization?: string) {
  const req: any = new PassThrough()
  req.method = 'POST'
  req.url = `/api/agents/${id}/heartbeat`
  req.headers = { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }
  const res: any = {
    headersSent: false, status: 0, out: '',
    writeHead(code: number) { this.status = code; this.headersSent = true },
    setHeader() {},
    end(chunk?: string) { this.out += chunk ?? '' },
  }
  const done = createHeadlessRouter().handle(req, res)
  req.end(JSON.stringify({ status: 'idle' }))
  await done
  return res.status
}

beforeEach(() => {
  heartbeat.mockClear()
  agents[ID] = {
    id: ID, name: 'max',
    deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', websocketUrl: 'ws://10.0.0.5:23000/term' } },
  }
  agents.local = { id: 'local', name: 'bob', deployment: { type: 'local' } }
})

describe.each([['Next route', next], ['headless router', headless]] as const)('heartbeat on the %s', (_label, call) => {
  it('accepts a remote agent with its host bearer', async () => {
    expect(await call(ID, 'Bearer host-bearer-value-456')).toBe(200)
    expect(heartbeat).toHaveBeenCalledWith(ID, 'idle', undefined, undefined)
  })

  it('refuses a remote agent without the bearer, or with a wrong one, and records nothing', async () => {
    expect(await call(ID)).toBe(401)
    expect(await call(ID, 'Bearer nope')).toBe(401)
    expect(heartbeat).not.toHaveBeenCalled()
  })

  it('accepts a local agent without any bearer, as before', async () => {
    expect(await call('local')).toBe(200)
    expect(heartbeat).toHaveBeenCalledTimes(1)
  })
})
