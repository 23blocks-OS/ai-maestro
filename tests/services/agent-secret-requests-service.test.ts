import { describe, it, expect, beforeEach, vi } from 'vitest'

const VALUE = 'sk-live-Z9x8y7w6V5u4-do-not-leak'

const mocks = vi.hoisted(() => ({
  getAgent: vi.fn(),
  isSelf: vi.fn(),
  findPeerHostUrl: vi.fn(async (_id: string): Promise<string | undefined> => undefined),
  setSecret: vi.fn(async (_n: string, _v: string) => {}),
  hasSecret: vi.fn(async (_n: string) => false),
  runWakeChain: vi.fn(async (_ctx: any) => ({ confirmed: true, notified: true, deferred: false })),
  checkRemoteAgentBearer: vi.fn(async (_a: any, _auth: any): Promise<{ status: number; error: string } | null> => null),
  answerSecret: vi.fn(async (_b: any): Promise<any> => ({ stored: true, notified: true })),
}))

vi.mock('@/lib/agent-registry', () => ({ getAgent: mocks.getAgent }))
vi.mock('@/lib/hosts-config', () => ({ isSelf: mocks.isSelf }))
vi.mock('@/lib/owning-host', () => ({ findPeerHostUrl: mocks.findPeerHostUrl }))
vi.mock('@/lib/wake-chain', () => ({ runWakeChain: mocks.runWakeChain }))
vi.mock('@/lib/remote-agent-client', async () => {
  const real = await vi.importActual<any>('@/lib/remote-agent-client')
  return { ...real, checkRemoteAgentBearer: mocks.checkRemoteAgentBearer, remoteClientFor: () => ({ answerSecret: mocks.answerSecret }) }
})
vi.mock('@/lib/secret-vault.mjs', async () => {
  const real = await vi.importActual<any>('@/lib/secret-vault.mjs')
  return { ...real, setSecret: mocks.setSecret, hasSecret: mocks.hasSecret }
})

import { createSecretRequest, listSecretRequests, answerSecretRequest } from '@/services/agent-secret-requests-service'
import { resetSecretRequests } from '@/lib/secret-requests'
import { RemoteAgentError } from '@/lib/remote-agent-client'

const LOCAL = { id: 'agent-1', name: 'lbf-hr', hostId: 'this-host' }

let logged: string[]
beforeEach(() => {
  resetSecretRequests()
  vi.clearAllMocks()
  mocks.getAgent.mockImplementation((id: string) => (id === 'agent-1' ? LOCAL : undefined))
  mocks.isSelf.mockReturnValue(true)
  mocks.hasSecret.mockResolvedValue(false)
  logged = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')) })
  }
})

async function ask(name = 'OPENAI_API_KEY') {
  const r = await createSecretRequest('agent-1', { name, note: 'for the job' })
  return r.data as any
}

describe('asking', () => {
  it('creates a request and says it is waiting', async () => {
    const r = await createSecretRequest('agent-1', { name: 'OPENAI_API_KEY' })
    expect(r.status).toBe(201)
    expect((r.data as any).alreadyStored).toBe(false)
    expect((r.data as any).requestId).toBeTruthy()
  })

  it('does not ask again for a secret that is already stored', async () => {
    mocks.hasSecret.mockResolvedValue(true)
    const r = await createSecretRequest('agent-1', { name: 'OPENAI_API_KEY' })
    expect(r.status).toBe(200)
    expect((r.data as any).alreadyStored).toBe(true)
    expect(((await listSecretRequests('agent-1')).data as any).requests).toEqual([])
  })

  it('refuses unknown agents, unsafe ids and bad names', async () => {
    expect((await createSecretRequest('nope', { name: 'A_KEY' })).status).toBe(404)
    expect((await createSecretRequest('../x', { name: 'A_KEY' })).status).toBe(404)
    for (const name of ['', 'lower', 'A B', 'A;rm', '../x', undefined, 5]) {
      expect((await createSecretRequest('agent-1', { name })).status).toBe(400)
    }
  })

  it('lists names and notes only', async () => {
    await ask()
    const list = (await listSecretRequests('agent-1')).data as any
    expect(list.requests.length).toBe(1)
    expect(Object.keys(list.requests[0]).sort()).toEqual(['createdAt', 'id', 'name', 'note'])
  })
})

describe('answering', () => {
  it('stores the value, tells the agent only the name, and forgets the request', async () => {
    const { requestId } = await ask()
    const r = await answerSecretRequest('agent-1', requestId, { value: VALUE })
    expect(r.status).toBe(200)
    expect(mocks.setSecret).toHaveBeenCalledWith('OPENAI_API_KEY', VALUE)
    expect((r.data as any)).toMatchObject({ stored: true, name: 'OPENAI_API_KEY' })
    expect(mocks.runWakeChain).toHaveBeenCalledTimes(1)
    expect(((await listSecretRequests('agent-1')).data as any).requests).toEqual([])
  })

  it('NEVER lets the value reach the agent, the response or any log', async () => {
    const { requestId } = await ask()
    const r = await answerSecretRequest('agent-1', requestId, { value: VALUE })
    expect(JSON.stringify(mocks.runWakeChain.mock.calls)).not.toContain(VALUE)
    expect(JSON.stringify(r)).not.toContain(VALUE)
    expect(logged.join('\n')).not.toContain(VALUE)
    expect(JSON.stringify((await listSecretRequests('agent-1')).data)).not.toContain(VALUE)
  })

  it('a vault failure answers an error that does not contain the value, and keeps the request', async () => {
    mocks.setSecret.mockRejectedValueOnce(new Error('the keyring did not answer'))
    const { requestId } = await ask()
    const r = await answerSecretRequest('agent-1', requestId, { value: VALUE })
    expect(r.status).toBe(400)
    expect(JSON.stringify(r)).not.toContain(VALUE)
    expect(logged.join('\n')).not.toContain(VALUE)
    expect(((await listSecretRequests('agent-1')).data as any).requests.length).toBe(1)
    expect(mocks.runWakeChain).not.toHaveBeenCalled()
  })

  it('lets the person correct the name and tells the agent which one was used', async () => {
    const { requestId } = await ask('OPENAI_KEY')
    await answerSecretRequest('agent-1', requestId, { value: VALUE, name: 'OPENAI_API_KEY' })
    expect(mocks.setSecret).toHaveBeenCalledWith('OPENAI_API_KEY', VALUE)
    expect(mocks.runWakeChain.mock.calls[0][0].injectBody).toContain('use OPENAI_API_KEY')
  })

  it('never overwrites a stored secret, even through a corrected name', async () => {
    const { requestId } = await ask('NEW_TOOL_KEY')
    mocks.hasSecret.mockImplementation(async (n: string) => n === 'ANTHROPIC_API_KEY')
    const r = await answerSecretRequest('agent-1', requestId, { value: VALUE, name: 'ANTHROPIC_API_KEY' })
    expect(r.status).toBe(409)
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(JSON.stringify(r)).not.toContain(VALUE)
    const ok = await answerSecretRequest('agent-1', requestId, { value: VALUE })
    expect(ok.status).toBe(200)
    expect(mocks.setSecret).toHaveBeenCalledWith('NEW_TOOL_KEY', VALUE)
  })

  it('declining tells the agent and stores nothing', async () => {
    const { requestId } = await ask()
    const r = await answerSecretRequest('agent-1', requestId, { decline: true })
    expect((r.data as any).declined).toBe(true)
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(mocks.runWakeChain.mock.calls[0][0].injectBody).toContain('declined')
  })

  it('rejects a missing or oversized value, a bad name, and a request of another agent', async () => {
    const { requestId } = await ask()
    expect((await answerSecretRequest('agent-1', requestId, {})).status).toBe(400)
    expect((await answerSecretRequest('agent-1', requestId, { value: 'x'.repeat(70000) })).status).toBe(400)
    expect((await answerSecretRequest('agent-1', requestId, { value: VALUE, name: 'bad name' })).status).toBe(400)
    mocks.getAgent.mockImplementation((id: string) => ({ id, name: id, hostId: 'this-host' }))
    expect((await answerSecretRequest('agent-2', requestId, { value: VALUE })).status).toBe(404)
    expect(mocks.setSecret).not.toHaveBeenCalled()
  })

  it('an unknown or malformed request id is a clean error', async () => {
    expect((await answerSecretRequest('agent-1', '00000000-0000-0000-0000-000000000000', { value: VALUE })).status).toBe(404)
    expect((await answerSecretRequest('agent-1', '../../x', { value: VALUE })).status).toBe(400)
  })

  it('a request can be answered once', async () => {
    const { requestId } = await ask()
    expect((await answerSecretRequest('agent-1', requestId, { value: VALUE })).status).toBe(200)
    expect((await answerSecretRequest('agent-1', requestId, { value: VALUE })).status).toBe(404)
  })
})

describe('an agent on another host', () => {
  it('forwards the request to that host and never stores or logs the value here', async () => {
    mocks.getAgent.mockImplementation(() => ({ id: 'agent-1', name: 'pas-lola', hostId: 'mini-lola', hostUrl: 'http://100.76.17.128:23000' }))
    mocks.isSelf.mockReturnValue(false)
    const seen: { url: string; body: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      seen.push({ url, body: String(init?.body ?? '') })
      return { status: 200, json: async () => ({ stored: true, name: 'OPENAI_API_KEY' }) }
    }))
    const r = await answerSecretRequest('agent-1', '11111111-2222-3333-4444-555555555555', { value: VALUE })
    expect(r.status).toBe(200)
    expect(seen[0].url).toBe('http://100.76.17.128:23000/api/agents/agent-1/secret-requests/11111111-2222-3333-4444-555555555555')
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(logged.join('\n')).not.toContain(VALUE)
    vi.unstubAllGlobals()
  })

  it('answers 502 without the value when the host is unreachable', async () => {
    mocks.getAgent.mockImplementation(() => ({ id: 'agent-1', name: 'pas-lola', hostId: 'mini-lola', hostUrl: 'http://100.76.17.128:23000' }))
    mocks.isSelf.mockReturnValue(false)
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('connect ECONNREFUSED') }))
    const r = await answerSecretRequest('agent-1', '11111111-2222-3333-4444-555555555555', { value: VALUE })
    expect(r.status).toBe(502)
    expect(JSON.stringify(r)).not.toContain(VALUE)
    expect(logged.join('\n')).not.toContain(VALUE)
    vi.unstubAllGlobals()
  })
})

describe('an agent this host does not know, that lives on a peer (the dashboard shows it, the registry here does not)', () => {
  it('lists its requests from the peer instead of answering "agent not found"', async () => {
    mocks.findPeerHostUrl.mockResolvedValue('http://100.80.12.6:23000')
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      seen.push(url)
      return { status: 200, json: async () => ({ requests: [{ id: 'r1', name: 'HUNTER_API_KEY', note: null, createdAt: 1 }] }) }
    }))
    const r = await listSecretRequests('33bcd570-5424-4a97-94a4-ec52c597827d')
    expect(r.status).toBe(200)
    expect((r.data as any).requests[0].name).toBe('HUNTER_API_KEY')
    expect(seen[0]).toBe('http://100.80.12.6:23000/api/agents/33bcd570-5424-4a97-94a4-ec52c597827d/secret-requests')
    vi.unstubAllGlobals()
  })

  it('forwards the answer to the peer; the value is not stored or logged here', async () => {
    mocks.findPeerHostUrl.mockResolvedValue('http://100.80.12.6:23000')
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200, json: async () => ({ stored: true, name: 'HUNTER_API_KEY' }) })))
    const r = await answerSecretRequest('33bcd570-5424-4a97-94a4-ec52c597827d', '11111111-2222-3333-4444-555555555555', { value: VALUE })
    expect(r.status).toBe(200)
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(logged.join('\n')).not.toContain(VALUE)
    vi.unstubAllGlobals()
  })

  it('is still "agent not found" when no peer knows it', async () => {
    mocks.findPeerHostUrl.mockResolvedValue(undefined)
    expect((await listSecretRequests('nobody-anywhere')).status).toBe(404)
  })
})

describe('an agent on a machine of its own (provider remote), asking through its agent server', () => {
  const MACHINE = { id: 'agent-9', name: 'vm-agent', hostId: 'this-host', deployment: { type: 'cloud', cloud: { provider: 'remote' } } }
  beforeEach(() => {
    mocks.getAgent.mockImplementation((id: string) => (id === 'agent-9' ? MACHINE : id === 'agent-1' ? LOCAL : undefined))
    mocks.checkRemoteAgentBearer.mockResolvedValue(null)
    mocks.answerSecret.mockResolvedValue({ stored: true, notified: true })
  })

  it('takes the request with its host token; this host vault is not asked', async () => {
    mocks.hasSecret.mockResolvedValue(true) // a host-wide secret of the same name says nothing about the machine
    const r = await createSecretRequest('agent-9', { name: 'OPENAI_API_KEY' }, 'Bearer host-token')
    expect(r.status).toBe(201)
    expect(mocks.checkRemoteAgentBearer).toHaveBeenCalledWith(MACHINE, 'Bearer host-token')
    expect(((await listSecretRequests('agent-9')).data as any).requests.map((x: any) => x.name)).toEqual(['OPENAI_API_KEY'])
  })

  it('refuses a missing or wrong bearer, and creates nothing', async () => {
    for (const refused of [{ status: 401, error: 'A remote agent must send Authorization: Bearer' }, { status: 401, error: 'Invalid bearer token' }, { status: 403, error: 'bad record' }]) {
      mocks.checkRemoteAgentBearer.mockResolvedValueOnce(refused)
      const r = await createSecretRequest('agent-9', { name: 'OPENAI_API_KEY' }, undefined)
      expect(r.status).toBe(refused.status)
    }
    expect(((await listSecretRequests('agent-9')).data as any).requests).toEqual([])
  })

  it('a local agent is unchanged: no bearer asked', async () => {
    const r = await createSecretRequest('agent-1', { name: 'OPENAI_API_KEY' })
    expect(r.status).toBe(201)
    expect(mocks.checkRemoteAgentBearer).not.toHaveBeenCalled()
  })

  it('sends the answer to its agent server, never into this host vault, and logs no value', async () => {
    const id = ((await createSecretRequest('agent-9', { name: 'OPENAI_API_KEY' }, 'Bearer t')).data as any).requestId
    const r = await answerSecretRequest('agent-9', id, { value: VALUE })
    expect(r.status).toBe(200)
    expect(r.data).toEqual({ stored: true, name: 'OPENAI_API_KEY', notified: true })
    expect(mocks.answerSecret).toHaveBeenCalledWith({ name: 'OPENAI_API_KEY', asked: 'OPENAI_API_KEY', value: VALUE })
    expect(mocks.setSecret).not.toHaveBeenCalled()
    expect(mocks.runWakeChain).not.toHaveBeenCalled()
    expect(JSON.stringify(r.data) + logged.join('\n')).not.toContain(VALUE)
  })

  it('a name already stored on the machine is 409 and the request stays', async () => {
    const id = ((await createSecretRequest('agent-9', { name: 'OPENAI_API_KEY' }, 'Bearer t')).data as any).requestId
    mocks.answerSecret.mockRejectedValueOnce(new RemoteAgentError('POST /api/secret-answer on vm-agent answered HTTP 409', 'http', 409))
    const r = await answerSecretRequest('agent-9', id, { value: VALUE })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.data)).not.toContain(VALUE)
    expect(((await listSecretRequests('agent-9')).data as any).requests).toHaveLength(1)
  })

  it('a decline goes to the agent server too', async () => {
    const id = ((await createSecretRequest('agent-9', { name: 'OPENAI_API_KEY' }, 'Bearer t')).data as any).requestId
    mocks.answerSecret.mockResolvedValueOnce({ declined: true, notified: true })
    const r = await answerSecretRequest('agent-9', id, { decline: true })
    expect(r.data).toEqual({ declined: true, name: 'OPENAI_API_KEY', notified: true })
    expect(mocks.answerSecret).toHaveBeenCalledWith({ name: 'OPENAI_API_KEY', asked: 'OPENAI_API_KEY', decline: true })
  })

  it('a decline its machine did not get keeps the request', async () => {
    const id = ((await createSecretRequest('agent-9', { name: 'OPENAI_API_KEY' }, 'Bearer t')).data as any).requestId
    mocks.answerSecret.mockRejectedValueOnce(new RemoteAgentError('POST /api/secret-answer on vm-agent failed: ECONNREFUSED', 'network'))
    expect((await answerSecretRequest('agent-9', id, { decline: true })).status).toBe(502)
    expect(((await listSecretRequests('agent-9')).data as any).requests).toHaveLength(1)
  })

  it('a copy of another host remote agent goes to that host, as before', async () => {
    mocks.getAgent.mockImplementation((id: string) => (id === 'agent-9' ? { ...MACHINE, hostId: 'other', hostUrl: 'http://10.0.0.5:23000' } : undefined))
    mocks.isSelf.mockReturnValue(false)
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { seen.push(u); return { status: 200, json: async () => ({ requests: [] }) } }))
    await listSecretRequests('agent-9')
    expect(seen[0]).toBe('http://10.0.0.5:23000/api/agents/agent-9/secret-requests')
    expect(mocks.checkRemoteAgentBearer).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
