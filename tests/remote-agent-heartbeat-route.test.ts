/**
 * POST /api/agents/:id/heartbeat, on the Next route and the headless router: heartbeat() (services/sessions-service.ts)
 * takes the request's Authorization header once. A remote agent must present the value of its hostTokenSecret as
 * that bearer, beside #1000's check for a container agent's token; other agents as before. A refusal records nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PassThrough } from 'stream'

const ID = '0f8e2c1a-1111-4222-8333-944455556666'
const { agents } = vi.hoisted(() => ({ agents: {} as Record<string, any> }))

vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig() as object),
  getAgent: (id: string) => agents[id] ?? null,
  getAgentByName: () => null,
}))
vi.mock('@/lib/agent-token.mjs', () => ({ readAgentToken: () => '' }))
vi.mock('@/lib/secret-vault.mjs', async (orig) => ({
  ...(await orig() as object),
  getSecret: async (name: string) => (name === 'REMOTE_AGENT_0F8E2C1A_1111_4222_8333_944455556666_HOST_TOKEN' ? 'host-bearer-value-456' : null),
}))

import { POST } from '@/app/api/agents/[id]/heartbeat/route'
import { createHeadlessRouter } from '@/services/headless-router'
import { getActivity, heartbeat, isAgentBearer } from '@/services/sessions-service'
import { agentActivity, hookStatus } from '@/services/shared-state'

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
  agentActivity.delete(ID)
  agentActivity.delete('local')
  agents[ID] = {
    id: ID, name: 'max',
    deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', websocketUrl: 'ws://10.0.0.5:23000/term' } },
  }
  agents.local = { id: 'local', name: 'bob', deployment: { type: 'local' } }
})

describe.each([['Next route', next], ['headless router', headless]] as const)('heartbeat on the %s', (_label, call) => {
  it('accepts a remote agent with its host bearer', async () => {
    expect(await call(ID, 'Bearer host-bearer-value-456')).toBe(200)
    expect(agentActivity.has(ID)).toBe(true)
  })

  it('refuses a remote agent without the bearer, or with a wrong one, and records nothing', async () => {
    expect(await call(ID)).toBe(401)
    expect(await call(ID, 'Bearer nope')).toBe(401)
    expect(agentActivity.has(ID)).toBe(false)
  })

  it('accepts a local agent without any bearer, as before', async () => {
    expect(await call('local')).toBe(200)
    expect(agentActivity.has('local')).toBe(true)
  })
})

/** B054: what the access gate asks before it lets a check-in through. */
describe('isAgentBearer', () => {
  it('accepts only the own token of a remote agent', async () => {
    expect(await isAgentBearer(ID, 'host-bearer-value-456')).toBe(true)
    expect(await isAgentBearer(ID, 'nope')).toBe(false)
    expect(await isAgentBearer(ID, '')).toBe(false)
  })

  it('never accepts an agent without a token, or an unknown one, which the heartbeat route itself would', async () => {
    expect(await isAgentBearer('local', 'anything')).toBe(false)
    expect(await isAgentBearer('local', '')).toBe(false)
    expect(await isAgentBearer('unknown', 'host-bearer-value-456')).toBe(false)
  })
})

/** B059: the hook of a remote agent reports its state in the heartbeat, the one route its token opens. */
describe('the status of a remote agent', () => {
  const beat = (report: object, token = 'host-bearer-value-456') =>
    heartbeat(ID, 'active', undefined, undefined, `Bearer ${token}`, report)
  const status = async () => (await getActivity({ localOnly: true }))[agents[ID].name]?.status

  beforeEach(() => hookStatus.clear())

  it('is what its hook says', async () => {
    await beat({ hookStatus: 'active' })
    expect(await status()).toBe('active')
    await beat({ hookStatus: 'permission_request' })
    expect(await status()).toBe('waiting')
    await beat({ hookStatus: 'idle' })
    expect(await status()).toBe('idle')
  })

  it('does not change with the heartbeat of its agent server, which always says active', async () => {
    await beat({ status: 'active' })
    expect(await status()).toBeUndefined()
    await beat({ hookStatus: 'idle' })
    await beat({ status: 'active' })
    expect(await status()).toBe('idle')
  })

  it('is not taken with a wrong token, or a word that is not a status', async () => {
    expect((await beat({ hookStatus: 'active' }, 'wrong')).status).not.toBe(200)
    await beat({ hookStatus: 'sleeping' })
    expect(await status()).toBeUndefined()
  })
})
