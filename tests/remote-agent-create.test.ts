/**
 * A remote agent end to end on a throwaway home, with an in-memory vault and a stubbed network:
 * creation (names derived, tokens generated, shown once), PATCH cannot change deployment, wake and hibernate
 * through the API, the chat send's shell guard, the transcript cache, AMP registration with the one-time token,
 * the resulting key pulling only its own pending messages, and hard delete removing the vault entries.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-remote-'))
const { store } = vi.hoisted(() => ({ store: new Map<string, string>() }))
vi.mock('os', async (orig) => {
  const real = (await orig()) as typeof os
  return { ...real, default: { ...real, homedir: () => home }, homedir: () => home }
})
vi.mock('@/lib/secret-vault.mjs', async (orig) => ({
  ...(await orig() as object),
  getSecret: async (n: string) => store.get(n) ?? null,
  setSecret: async (n: string, v: string) => { store.set(n, v) },
  deleteSecret: async (n: string) => { store.delete(n) },
}))
vi.mock('@/lib/hosts-config-server.mjs', async (o) => ({ ...(await o<any>()), getOrganization: () => 'acme' }))
vi.mock('@/services/amp-registrations-service', async (o) => ({ ...(await o<any>()), isApprovalRequired: () => false }))

let core: typeof import('@/services/agents-core-service')
let reg: typeof import('@/lib/agent-registry')
let amp: typeof import('@/services/amp-service')
let chat: typeof import('@/services/agents-chat-service')
let relay: typeof import('@/lib/amp-relay')

beforeAll(async () => {
  fs.mkdirSync(path.join(home, '.aimaestro', 'agents'), { recursive: true })
  reg = await import('@/lib/agent-registry')
  core = await import('@/services/agents-core-service')
  amp = await import('@/services/amp-service')
  chat = await import('@/services/agents-chat-service')
  relay = await import('@/lib/amp-relay')
})

const fetchMock = vi.fn()
beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => vi.unstubAllGlobals())

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
const routeOf = (call: any[]) => `${call[1]?.method || 'GET'} ${new URL(call[0]).pathname}`

async function makeRemote(name: string) {
  const r = await core.createRemoteAgent({ name, program: 'claude', taskDescription: 't', workingDirectory: '/workspace', deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000' } } } as any)
  expect(r.status).toBe(201)
  return r.data as any
}

describe('create a remote agent', () => {
  it('derives the vault names, writes generated tokens there, and returns the agent-side values once', async () => {
    const d = await makeRemote('max-remote')
    const names = { tokenSecret: d.agent.deployment.cloud.tokenSecret, hostTokenSecret: d.agent.deployment.cloud.hostTokenSecret }
    expect(names.tokenSecret).toMatch(/^REMOTE_AGENT_[0-9A-F_]+_TOKEN$/)
    expect(store.get(names.tokenSecret)).toBe(d.remoteTokens.AGENT_TOKEN)
    expect(store.get(names.hostTokenSecret)).toBe(d.remoteTokens.AIMAESTRO_HOST_TOKEN)
    expect(d.remoteTokens.AGENT_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(d.remoteTokens.AMP_REGISTRATION_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/)
    // Neither the registry nor GET returns a value
    const stored = fs.readFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), 'utf8')
    expect(stored).not.toContain(d.remoteTokens.AGENT_TOKEN)
    expect(JSON.stringify(core.getAgentById(d.agent.id).data)).not.toContain(d.remoteTokens.AGENT_TOKEN)
  })

  it('refuses a vault name from the caller, a metadata address, and the plain create path (finding 1, 4)', async () => {
    const base = { name: 'evil', program: 'claude', taskDescription: 't' }
    const named = await core.createRemoteAgent({ ...base, deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'ANTHROPIC_API_KEY' } } } as any)
    expect(named.status).toBe(400)
    const meta = await core.createRemoteAgent({ ...base, deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://169.254.169.254' } } } as any)
    expect(meta.status).toBe(400)
    expect(core.createNewAgent({ ...base, deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000' } } } as any).status).toBe(400)
    expect(reg.getAgentByName('evil')).toBeNull()
  })
})

describe('PATCH cannot change deployment (finding 2)', () => {
  it('drops deployment from an update, for a local agent and a remote one', async () => {
    const local = reg.createAgent({ name: 'plain', program: 'claude', taskDescription: 't', workingDirectory: path.join(home, 'agents', 'plain') } as any)
    const evil = { deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://169.254.169.254/latest/meta-data/?', tokenSecret: 'ANTHROPIC_API_KEY' } }, label: 'Renamed' }
    const r = core.updateAgentById(local.id, evil as any)
    expect(r.status).toBe(200)
    expect(reg.getAgent(local.id)!.deployment.type).toBe('local')
    expect(reg.getAgent(local.id)!.label).toBe('Renamed')
    const d = await makeRemote('max-patch')
    core.updateAgentById(d.agent.id, evil as any)
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.apiUrl).toBe('http://10.0.0.5:23000')
  })
})

describe('wake and hibernate through the API', () => {
  it('wakes with the mapped program, records running, hibernates and records stopped', async () => {
    const d = await makeRemote('max-wake')
    fetchMock.mockImplementation(async (url: string, init: any) => {
      expect(init.headers.Authorization).toBe(`Bearer ${d.remoteTokens.AGENT_TOKEN}`)
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: null, program: null, running: false })
      if (p === '/api/wake') return json({ started: true, program: 'claude' })
      if (p === '/api/hibernate') return json({ stopped: true })
      return json({}, 404)
    })
    const w = await core.wakeAgent(d.agent.id, { startProgram: true })
    expect(w.status).toBe(200)
    expect(w.data).toMatchObject({ woken: true, programStarted: true })
    const wakeCall = fetchMock.mock.calls.find(c => routeOf(c) === 'POST /api/wake')!
    expect(JSON.parse(wakeCall[1].body)).toMatchObject({ program: 'claude', args: [], cwd: '/workspace' })
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('running')

    const h = await core.hibernateAgent(d.agent.id, {})
    expect(h.status).toBe(200)
    expect(fetchMock.mock.calls.some(c => routeOf(c) === 'POST /api/hibernate')).toBe(true)
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('stopped')
  })

  it('reports an unreachable machine as a failure, never a host tmux fallback', async () => {
    const d = await makeRemote('max-down')
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'))
    const w = await core.wakeAgent(d.agent.id, { startProgram: true })
    expect(w.status).toBe(500)
    expect(JSON.stringify(w.data)).toContain('ECONNREFUSED')
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('error')
  })
})

describe('chat with a remote agent', () => {
  it('refuses to type into a bare shell (finding 3)', async () => {
    const d = await makeRemote('max-shell')
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: 'max-shell', program: null, running: false })
      if (p === '/api/capture') return json({ text: 'agent@vm:~$ ' })
      return json({ ok: true })
    })
    const r = await chat.sendChatMessage(d.agent.id, 'rm -rf build')
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.data)).toMatch(/shell/)
    expect(fetchMock.mock.calls.some(c => routeOf(c) === 'POST /api/input')).toBe(false)
  })

  it('types into a running program and proves the submission', async () => {
    const d = await makeRemote('max-chat')
    let typed = false
    const inputs: any[] = []
    const msg = 'please summarise the repository'
    fetchMock.mockImplementation(async (url: string, init: any) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: 'max-chat', program: 'claude', running: true })
      const box = '\n' + '─'.repeat(40) + '\n> \n' + '─'.repeat(40) + '\n'
      if (p === '/api/capture') return json({ text: typed ? `> ${msg}\n\n⏺ Working on it\n${box}` : box })
      if (p === '/api/input') { typed = true; inputs.push(JSON.parse(init.body)); return json({ ok: true }) }
      return json({}, 404)
    })
    const r = await chat.sendChatMessage(d.agent.id, msg)
    expect(r.data, JSON.stringify(r.data)).toMatchObject({ success: true })
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ verified: true })
    expect(inputs).toEqual([{ text: msg, enter: true, literal: true }])
  })

  it('reads a transcript once while its path, mtime and size stay the same (finding 5)', async () => {
    const d = await makeRemote('max-transcript')
    const line = JSON.stringify({ type: 'user', uuid: 'u1', timestamp: '2026-12-09T10:00:00Z', message: { role: 'user', content: 'hello' } })
    let mtime = '2026-12-09T10:00:00Z'
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/transcripts') return json([{ path: '.claude/projects/-workspace/s1.jsonl', size: line.length, mtime }, { path: '.codex/sessions/x.jsonl', size: 1, mtime }])
      if (p === '/api/transcripts/file') return new Response(line + '\n', { status: 200 })
      return json({}, 404)
    })
    const files = () => fetchMock.mock.calls.filter(c => routeOf(c) === 'GET /api/transcripts/file').length
    const a = await chat.getConversationMessages(d.agent.id, { limit: 10 })
    expect(a.status).toBe(200)
    expect((a.data as any).conversationFile).toBe('.claude/projects/-workspace/s1.jsonl')
    await chat.getConversationMessages(d.agent.id, { limit: 10 })
    expect(files()).toBe(1)
    mtime = '2026-12-09T10:00:07Z'
    await chat.getConversationMessages(d.agent.id, { limit: 10 })
    expect(files()).toBe(2)
  })
})

describe('AMP identity: the agent registers its own key with the one-time token', () => {
  function keyPem() {
    return crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }
  const anon = { kind: 'anonymous' as const, mode: 'session' as const, local: false }

  it('a wrong token is refused, the right one registers once, and it cannot be reused', async () => {
    const d = await makeRemote('max-amp')
    const pem = keyPem()
    const body = (registration_token: string) => ({ tenant: 'acme', name: 'max-amp', public_key: pem, key_algorithm: 'Ed25519' as const, registration_token })

    const wrong = await amp.registerAgent(body('not-the-token'), null, anon)
    expect(wrong.status).toBe(401)
    // Without the token it is an existing name: only its own session could adopt it
    expect((await amp.registerAgent({ ...body(''), registration_token: undefined }, null, anon)).status).toBe(409)

    const ok = await amp.registerAgent(body(d.remoteTokens.AMP_REGISTRATION_TOKEN), null, anon)
    expect(ok.status).toBe(201)
    const apiKey = (ok.data as any).api_key as string
    expect(apiKey).toBeTruthy()
    expect(reg.getAgent(d.agent.id)!.ampRegistered).toBe(true)

    const again = await amp.registerAgent(body(d.remoteTokens.AMP_REGISTRATION_TOKEN), null, anon)
    expect(again.status).toBeGreaterThanOrEqual(400)
    expect((again.data as any).api_key).toBeUndefined()

    // The key pulls this agent's pending messages, and only this agent's
    const other = reg.createAgent({ name: 'someone-else', program: 'claude', taskDescription: 't', workingDirectory: path.join(home, 'agents', 'else') } as any)
    const env = (id: string, to: string) => ({ version: 'amp/0.1', id, from: 'alice@acme.aimaestro.local', to, subject: 's', priority: 'normal', timestamp: new Date().toISOString(), signature: '' }) as any
    relay.queueMessage(d.agent.id, env('msg_mine_1', 'max-amp@acme.aimaestro.local'), { type: 'notification', message: 'for max' } as any, '')
    relay.queueMessage(other.id, env('msg_theirs_1', 'someone-else@acme.aimaestro.local'), { type: 'notification', message: 'not for max' } as any, '')
    const pending = amp.listPendingMessages(`Bearer ${apiKey}`)
    expect(pending.status).toBe(200)
    const ids = ((pending.data as any).messages as any[]).map(m => m.envelope?.id ?? m.id)
    expect(ids).toEqual(['msg_mine_1'])
    expect(amp.listPendingMessages('Bearer amp_live_sk_wrong').status).toBe(401)
  })
})

describe('hard delete', () => {
  it('stops the program and removes the three vault entries', async () => {
    const d = await makeRemote('max-delete')
    const names = Object.values(d.agent.deployment.cloud).filter((v: any) => typeof v === 'string' && v.startsWith('REMOTE_AGENT_')) as string[]
    expect(names).toHaveLength(2)
    expect([...store.keys()].filter(k => k.includes(d.agent.id.toUpperCase().replace(/-/g, '_')))).toHaveLength(3)
    fetchMock.mockResolvedValue(json({ stopped: true }))
    const r = await core.deleteAgentById(d.agent.id, true)
    expect(r.status).toBe(200)
    expect(fetchMock.mock.calls.some(c => routeOf(c) === 'POST /api/hibernate')).toBe(true)
    expect([...store.keys()].filter(k => k.includes(d.agent.id.toUpperCase().replace(/-/g, '_')))).toHaveLength(0)
  })
})
