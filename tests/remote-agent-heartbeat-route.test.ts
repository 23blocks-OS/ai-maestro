/**
 * POST /api/agents/:id/heartbeat, on the Next route and the headless router: heartbeat() (services/sessions-service.ts)
 * takes the request's Authorization header once. A remote agent must present the value of its hostTokenSecret as
 * that bearer, beside #1000's check for a container agent's token; other agents as before. A refusal records nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { PassThrough } from 'stream'

const ID = '0f8e2c1a-1111-4222-8333-944455556666'
const { agents, wakeForFetchedMail } = vi.hoisted(() => ({ agents: {} as Record<string, any>, wakeForFetchedMail: vi.fn() }))

vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig() as object),
  getAgent: (id: string) => agents[id] ?? null,
  getAgentByName: () => null,
  loadAgents: () => Object.values(agents),
}))
vi.mock('@/lib/remote-wake-hook', async (orig) => ({ ...(await orig() as object), wakeForFetchedMail }))
vi.mock('@/lib/agent-token.mjs', () => ({ readAgentToken: () => '' }))
vi.mock('@/lib/secret-vault.mjs', async (orig) => ({
  ...(await orig() as object),
  getSecret: async (name: string) => (name === 'REMOTE_AGENT_0F8E2C1A_1111_4222_8333_944455556666_HOST_TOKEN' ? 'host-bearer-value-456' : null),
}))

import { POST } from '@/app/api/agents/[id]/heartbeat/route'
import { createHeadlessRouter } from '@/services/headless-router'
import { getActivity, heartbeat, isAgentBearer } from '@/services/sessions-service'
import { agentActivity, hookStatus, remoteStates, remoteStateOf } from '@/services/shared-state'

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

  beforeEach(() => { hookStatus.clear(); remoteStates.clear() })

  it('is what its hook says', async () => {
    await beat({ hookStatus: 'active' })
    expect(await status()).toBe('active')
    await beat({ hookStatus: 'permission_request' })
    expect(await status()).toBe('waiting')
    await beat({ hookStatus: 'idle' })
    expect(await status()).toBe('idle')
  })

  it('is Needs you with the reason after a turn only a person can fix, until a new turn starts', async () => {
    const entry = async () => (await getActivity({ localOnly: true }))[agents[ID].name]
    await beat({ hookStatus: 'idle', stopFailure: 'model_not_found' })
    expect(await entry()).toMatchObject({ status: 'waiting', blocked: expect.stringContaining('not answering') })
    await beat({ report: { state: 'idle', idleMs: 0 } }) // its machine's minute report does not hide it
    expect(await entry()).toMatchObject({ status: 'waiting', blocked: expect.stringContaining('not answering') })
    agentActivity.set(ID, Date.now() - 3600_000) // its machine is gone: offline, not Needs you
    expect((await entry())?.blocked).toBeUndefined()
    await beat({ hookStatus: 'active' })
    expect(await entry()).toMatchObject({ status: 'active' })
    expect((await entry())?.blocked).toBeUndefined()
    await beat({ hookStatus: 'idle', stopFailure: 'rate_limit' }) // passes on its own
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

/** F151: every minute the machine of a remote agent says what the agent does. */
describe('the report of a remote agent\'s machine', () => {
  const T0 = Date.parse('2026-12-11T10:00:00.000Z')
  const at = (ms: number) => vi.setSystemTime(T0 + ms)
  const iso = (ms: number) => new Date(T0 + ms).toISOString()
  const beat = (body: object, token = 'host-bearer-value-456') => heartbeat(ID, 'active', undefined, undefined, `Bearer ${token}`, body)
  const machine = (state: unknown, idleMs?: unknown) => beat({ status: 'active', report: { state, idleMs } })
  const entry = async () => (await getActivity({ localOnly: true }))[agents[ID].name]
  const MIN = 60_000

  beforeEach(() => { hookStatus.clear(); remoteStates.clear(); vi.useFakeTimers({ toFake: ['Date'] }); at(0) })
  afterEach(() => vi.useRealTimers())

  it('is in the activity, with this host\'s clock', async () => {
    at(10 * MIN)
    await machine('idle', 4 * MIN)
    expect(await entry()).toEqual({ status: 'idle', lastActivity: iso(6 * MIN), remote: { state: 'idle', idleSince: iso(6 * MIN), reportedAt: iso(10 * MIN) } })
    await machine('working')
    expect(await entry()).toMatchObject({ status: 'active', remote: { state: 'working', idleSince: null } })
    await machine('waiting')
    expect((await entry()).remote?.state).toBe('waiting')
  })

  it('corrects the hook when its "working" was lost, and the reverse', async () => {
    await beat({ hookStatus: 'idle' })
    at(MIN)
    await machine('working')
    expect(await entry()).toMatchObject({ status: 'active', remote: { state: 'working' } })
    expect((await entry()).hookStatus).toBeUndefined()
    await beat({ hookStatus: 'active' })
    at(2 * MIN)
    await machine('idle', 0)
    expect((await entry()).status).toBe('idle')
  })

  it('keeps an agent that was quiet longer than its hook word lasts', async () => {
    await beat({ hookStatus: 'idle' })
    at(20 * MIN)
    expect(await entry()).toBeUndefined()
    await machine('idle', 19 * MIN)
    expect(await entry()).toMatchObject({ status: 'idle', remote: { idleSince: iso(MIN) } })
  })

  it('follows the hook at once between two reports', async () => {
    await machine('idle', 0)
    at(5 * MIN)
    await machine('idle', 5 * MIN)
    await beat({ hookStatus: 'waiting_for_input', notificationType: 'idle_prompt' })
    expect((await entry()).remote).toMatchObject({ state: 'idle', idleSince: iso(0) })
    await beat({ hookStatus: 'active' })
    expect((await entry()).remote).toMatchObject({ state: 'working', idleSince: null })
    // A report that was on its way does not undo it
    at(5 * MIN + 2_000)
    await machine('idle', 5 * MIN)
    expect(await entry()).toMatchObject({ status: 'active', remote: { state: 'working' } })
    await beat({ hookStatus: 'permission_request' })
    expect((await entry()).remote?.state).toBe('waiting')
    await beat({ hookStatus: 'idle' })
    expect((await entry()).remote).toMatchObject({ state: 'idle', idleSince: iso(5 * MIN + 2_000) })
    await beat({ hookStatus: 'ended' })
    expect(remoteStateOf(ID)?.state).toBe('unknown')
  })

  it('unknown and signed_out are no status: on the agent, and on an activity entry that is there', async () => {
    for (const state of ['unknown', 'signed_out']) {
      hookStatus.clear()
      await machine(state)
      expect(await entry()).toBeUndefined()
      expect(remoteStateOf(ID)).toMatchObject({ state, idleSince: null })
      await beat({ hookStatus: 'idle' })
      await machine(state)
      expect(await entry()).toMatchObject({ status: 'idle', hookStatus: 'idle', remote: { state } })
    }
  })

  it('is dropped after 15 minutes, while its machine still beats', async () => {
    await machine('idle', 0)
    at(15 * MIN)
    await beat({})
    expect((await entry()).remote?.state).toBe('idle')
    at(15 * MIN + 1)
    expect(await entry()).toBeUndefined()
  })

  it('is dropped as soon as its machine stops beating, as the agent reads offline (HEARTBEAT_LIVE_MS)', async () => {
    await machine('idle', 0)
    at(30_000)
    expect(await entry()).toMatchObject({ status: 'idle', remote: { state: 'idle' } })
    expect(remoteStateOf(ID)?.state).toBe('idle')
    at(200_000)
    expect(await entry()).toBeUndefined()
    expect(remoteStateOf(ID)).toBeUndefined()  // GET /api/agents remoteState reads it too
  })

  it('is dropped while the agent reads offline though its machine still beats (stopped: hibernated or deregistered)', async () => {
    await machine('idle', 0)
    at(30_000)
    await beat({})
    expect((await entry()).remote?.state).toBe('idle')
    agents[ID].deployment.cloud.status = 'stopped'
    expect(await entry()).toBeUndefined()
    expect(remoteStateOf(ID, agents[ID])).toBeUndefined()
    agents[ID].deployment.cloud.status = 'running'
    expect(remoteStateOf(ID, agents[ID])?.state).toBe('idle')
  })

  it('is not taken when it is wrong, or with a wrong token', async () => {
    for (const [state, idleMs] of [['sleeping'], [1], ['idle'], ['idle', -1], ['idle', '5'], ['idle', Infinity], ['idle', NaN]]) await machine(state, idleMs)
    for (const report of [null, 'idle', [], 7]) await beat({ report })
    expect((await beat({ report: { state: 'idle', idleMs: 0 } }, 'nope')).status).toBe(401)
    expect(remoteStates.size).toBe(0)
    await machine('idle', 1e15)
    expect(remoteStateOf(ID)?.idleSince).toBe(iso(-30 * 24 * 60 * MIN))
  })

  it('names the mail that waits for a program, only with the right token', async () => {
    wakeForFetchedMail.mockClear()
    await beat({ report: { state: 'signed_out', waiting: ['msg_1'] } }, 'nope')
    expect(wakeForFetchedMail).not.toHaveBeenCalled()
    await beat({ report: { state: 'signed_out', waiting: ['msg_1'] } })
    expect(wakeForFetchedMail).toHaveBeenCalledWith(agents[ID], ['msg_1'])
  })

  it('of an older image, which sends none, adds nothing', async () => {
    await beat({ hookStatus: 'idle' })
    await beat({ status: 'active' })
    expect(await entry()).not.toHaveProperty('remote')
    expect(remoteStates.size).toBe(0)
  })

  it('is taken on the headless router too', async () => {
    const req: any = new PassThrough()
    Object.assign(req, { method: 'POST', url: `/api/agents/${ID}/heartbeat`, headers: { 'content-type': 'application/json', authorization: 'Bearer host-bearer-value-456' } })
    const done = createHeadlessRouter().handle(req, { writeHead() {}, setHeader() {}, end() {} } as any)
    req.end(JSON.stringify({ status: 'active', report: { state: 'working' } }))
    await done
    expect(remoteStateOf(ID)?.state).toBe('working')
  })

  it('of an agent that is not remote is ignored', async () => {
    await heartbeat('local', 'active', undefined, undefined, null, { report: { state: 'idle', idleMs: 0 } })
    expect(remoteStates.size).toBe(0)
  })
})
