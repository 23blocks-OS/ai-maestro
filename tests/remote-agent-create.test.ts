/**
 * A remote agent end to end on a throwaway home, with an in-memory vault and a stubbed network:
 * creation (names derived, tokens generated, shown once), PATCH cannot change deployment, wake and hibernate
 * through the API, the chat send's shell guard, the transcript cache, the AMP identity registered in-process
 * from the public key made in the agent's machine (same checks as POST /api/v1/register), the API key shown once
 * and never logged, that key pulling only its own pending messages, and hard delete removing the vault entries.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { remoteTokenNames } from '@/lib/remote-agent-client'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-remote-'))
const { store, tmux } = vi.hoisted(() => ({
  store: new Map<string, string>(),
  // Tests never touch the real tmux server: every tmux call the registry and the services make is a spy here
  tmux: { kill: vi.fn(), rename: vi.fn(), exists: vi.fn(() => false) },
}))
vi.mock('@/lib/agent-runtime', async (orig) => {
  const real = (await orig()) as typeof import('@/lib/agent-runtime')
  const none = async () => false
  const runtime = new Proxy({}, { get: (_t, k) => (k === 'listSessions' ? async () => [] : k === 'capturePane' || k === 'capturePaneRaw' ? async () => '' : none) })
  return {
    ...real,
    getRuntime: () => runtime as any,
    sessionExistsSync: tmux.exists,
    killSessionSync: tmux.kill,
    renameSessionSync: tmux.rename,
  }
})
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

function keyPem() {
  return crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
}
const remoteBody = (name: string, cloud: Record<string, unknown> = {}) => ({
  name, program: 'claude', taskDescription: 't', workingDirectory: '/workspace',
  deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', ampPublicKey: keyPem(), ...cloud } },
}) as any

async function makeRemote(name: string) {
  const r = await core.createRemoteAgent(remoteBody(name))
  expect(r.status, JSON.stringify(r.data)).toBe(201)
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
    expect(d.remoteTokens.AMP_API_KEY).toBeTruthy()
    expect(d.agent.deployment.cloud.ampPublicKey).toBeUndefined()
    // Neither the registry nor GET returns a value
    const stored = fs.readFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), 'utf8')
    expect(stored).not.toContain(d.remoteTokens.AGENT_TOKEN)
    expect(JSON.stringify(core.getAgentById(d.agent.id).data)).not.toContain(d.remoteTokens.AGENT_TOKEN)
  })

  it('refuses a vault name from the caller, a metadata address, and the plain create path (finding 1, 4)', async () => {
    expect((await core.createRemoteAgent(remoteBody('evil', { tokenSecret: 'ANTHROPIC_API_KEY' }))).status).toBe(400)
    expect((await core.createRemoteAgent(remoteBody('evil', { apiUrl: 'http://169.254.169.254' }))).status).toBe(400)
    expect(core.createNewAgent(remoteBody('evil')).status).toBe(400)
    expect(reg.getAgentByName('evil')).toBeNull()
  })

  it('a Jarvis agent with its cerebellum can be remote (F162); its login stays in its machine, so credential is refused', async () => {
    const r = await core.createRemoteAgent({ ...remoteBody('lola-remote'), type: 'jarvis', brain: { cerebellum: 'always' } })
    expect(r.status, JSON.stringify(r.data)).toBe(201)
    expect((r.data as any).agent).toMatchObject({ type: 'jarvis', brain: { cerebellum: 'always' } })
    const c = await core.createRemoteAgent({ ...remoteBody('lola-cred'), type: 'jarvis', credential: { kind: 'api-key', secret: 'ACME_KEY' } })
    expect(c.status).toBe(400)
    expect(reg.getAgentByName('lola-cred')).toBeNull()
  })
})

describe('a created remote agent that beats is online with a terminal', () => {
  const listed = async (id: string) => ((await core.listAgents()).data as any).agents.find((a: any) => a.id === id)

  it('never woken from AI Maestro: online, a session named after it, not standalone; hibernated: offline while beating', async () => {
    const d = await makeRemote('max-beat')
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBeUndefined()
    const sessions = await import('@/services/sessions-service')
    const beat = async () => expect((await sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${d.remoteTokens.AIMAESTRO_HOST_TOKEN}`)).status).toBe(200)
    await beat()

    let a = await listed(d.agent.id)
    expect(a.session).toMatchObject({ status: 'online', tmuxSessionName: 'max-beat', runtime: 'terminal' })
    expect(a.session.standalone).toBeUndefined()
    expect(a.lifecycle).toBe('running')
    expect(a).not.toHaveProperty('remoteState')
    // F151: what its machine reports, unknown and signed_out too; never in the stored record
    await sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${d.remoteTokens.AIMAESTRO_HOST_TOKEN}`, { report: { state: 'signed_out' } })
    a = await listed(d.agent.id)
    expect(a.remoteState).toEqual({ state: 'signed_out', idleSince: null, reportedAt: expect.any(String) })
    expect(reg.storedAgent(a)).not.toHaveProperty('remoteState')

    fetchMock.mockImplementation(async (url: string) => new URL(url).pathname === '/api/hibernate' ? json({ stopped: true }) : json({}, 404))
    expect((await core.hibernateAgent(d.agent.id, {})).status).toBe(200)
    await beat()  // its agent server keeps beating after the hibernate
    a = await listed(d.agent.id)
    expect(a.session.status).toBe('offline')
    expect(a.lifecycle).toBe('hibernated')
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

describe('PATCH cannot change id (review C)', () => {
  it('keeps the record id, and never makes a second record with the id it names', async () => {
    const a = reg.createAgent({ name: 'id-a', program: 'claude', taskDescription: 't', workingDirectory: path.join(home, 'agents', 'id-a') } as any)
    const b = reg.createAgent({ name: 'id-b', program: 'claude', taskDescription: 't', workingDirectory: path.join(home, 'agents', 'id-b') } as any)
    expect(core.updateAgentById(a.id, { id: b.id, label: 'A2' } as any).status).toBe(200)
    const all = reg.loadAgents()
    expect(all.filter(x => x.id === b.id)).toHaveLength(1)
    expect(all.find(x => x.id === a.id)!.label).toBe('A2')
  })
})

describe('export and transfer refuse a remote agent (review D)', () => {
  it('returns a clear error and leaves the vault entries and record alone', async () => {
    const t = await import('@/services/agents-transfer-service')
    const d = await makeRemote('max-export')
    const before = [...store.keys()].length
    const e = await t.exportAgentZip(d.agent.id)
    expect(e.status).toBe(400)
    expect(JSON.stringify(e.data)).toContain('cannot be exported')
    const tr = await t.transferAgent(d.agent.id, { targetHostUrl: 'http://10.0.0.9:23000', mode: 'move' } as any)
    expect(tr.status).toBe(400)
    expect([...store.keys()].length).toBe(before)
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.provider).toBe('remote')
  })
})

describe('wake and hibernate through the API', () => {
  const listedWake = async (id: string) => ((await core.listAgents()).data as any).agents.find((a: any) => a.id === id)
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

    const shared = await import('@/services/shared-state')
    const report = { state: 'idle' as const, idleSince: new Date().toISOString(), reportedAt: new Date().toISOString() }
    shared.remoteStates.set(d.agent.id, report)
    const h = await core.hibernateAgent(d.agent.id, {})
    expect(h.status).toBe(200)
    // An idle report from before the hibernate must not come back with the wake (a platform suspends on idle, F151)
    expect(shared.remoteStates.has(d.agent.id)).toBe(false)
    shared.remoteStates.set(d.agent.id, report)
    expect(fetchMock.mock.calls.some(c => routeOf(c) === 'POST /api/hibernate')).toBe(true)
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('stopped')
    expect((await listedWake(d.agent.id)).session.status).toBe('offline')

    // Woken again: online at once, not at the next beat of its agent server (Docker simulation, PR #1111)
    expect((await core.wakeAgent(d.agent.id, { startProgram: true })).status).toBe(200)
    expect((await listedWake(d.agent.id)).session).toMatchObject({ status: 'online', runtime: 'terminal' })
    expect(shared.remoteStates.has(d.agent.id)).toBe(false)
  })

  it('sends the agent\'s settings by the local rules, continue instead of a conversation id, and no identity or secret (F159)', async () => {
    const d = await makeRemote('max-settings')
    reg.updateAgent(d.agent.id, { model: 'opus', permissionMode: 'trustEdits', programArgs: '--chrome --add-dir /data', launchOptions: { continue: true }, credential: { kind: 'oauth-token', secret: 'KEY_NAME' } } as any)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const before = { tel: process.env.AIMAESTRO_TELEMETRY, chan: process.env.AIMAESTRO_CHANNEL_FLAG }
    process.env.AIMAESTRO_TELEMETRY = 'on'
    process.env.AIMAESTRO_CHANNEL_FLAG = '--channels plugin:amp@x'
    try {
      fetchMock.mockImplementation(async (url: string) => {
        const p = new URL(url).pathname
        if (p === '/api/status') return json({ session: null, running: false }) // an agent server older than F159: no features
        if (p === '/api/wake') return json({ started: true, program: 'claude' })
        return json({}, 404)
      })
      expect((await core.wakeAgent(d.agent.id, { startProgram: true, resumeSessionId: 'abcd-1234' })).status).toBe(200)
      expect((await core.wakeAgent(d.agent.id, { startProgram: true })).status).toBe(200)
      const bodies = fetchMock.mock.calls.filter(c => routeOf(c) === 'POST /api/wake').map(c => JSON.parse(c[1].body))
      expect(bodies[0]).toEqual({
        program: 'claude', cwd: '/workspace', continue: true,
        args: ['--chrome', '--add-dir', '/data', '--model', 'opus', '--permission-mode', 'acceptEdits'],
        env: { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' },
      })
      expect(bodies[1]).toEqual(bodies[0])
      const wire = JSON.stringify(bodies)
      for (const never of ['abcd-1234', '--resume', 'aim-launch', 'KEY_NAME', 'OTEL', 'AIM_AGENT', 'AMP_DIR', '--channels']) expect(wire).not.toContain(never)
      // Told once per agent that its agent server lacks the features; the wake still succeeded
      expect(warn.mock.calls.filter(c => String(c[0]).includes('older than F159'))).toHaveLength(1)
    } finally {
      warn.mockRestore()
      for (const [k, v] of [['AIMAESTRO_TELEMETRY', before.tel], ['AIMAESTRO_CHANNEL_FLAG', before.chan]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v
      }
    }
  })

  it('per-agent MCP: the wake records what the machine left out; a restart stops it and starts it again, continuing', async () => {
    const d = await makeRemote('max-mcp')
    const mcpService = await import('@/services/agent-mcp-service')
    expect(mcpService.setAgentMcp(d.agent.id, { servers: [{ name: 'apps', url: 'https://gw.example/mcp', auth: { bearerSecret: 'AIM_MCP_APPS' } }] }).status).toBe(200)
    let features = ['wake-env', 'wake-identity', 'mcp-config']
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: null, running: false, features })
      if (p === '/api/wake') return json({ started: true, program: 'claude', mcp: { omitted: [{ name: 'apps', reason: 'token' }] } })
      if (p === '/api/hibernate') return json({ stopped: true })
      return json({}, 404)
    })
    expect((await core.wakeAgent(d.agent.id, { startProgram: true })).status).toBe(200)
    expect(mcpService.mcpState(reg.getAgent(d.agent.id)!)).toEqual({ omitted: [{ name: 'apps', reason: 'token' }] })
    // An agent server without mcp-config: started without the servers, and the card says so
    features = ['wake-env', 'wake-identity']
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    fetchMock.mockClear()
    expect((await core.restartAgentResuming(d.agent.id)).status).toBe(200)
    warn.mockRestore()
    expect(fetchMock.mock.calls.map(routeOf).filter(r => r !== 'GET /api/status')).toEqual(['POST /api/hibernate', 'POST /api/wake'])
    const body = JSON.parse(fetchMock.mock.calls.find(c => routeOf(c) === 'POST /api/wake')![1].body)
    expect(body.continue).toBe(true)
    expect(body.mcp).toBeUndefined()
    expect(mcpService.mcpState(reg.getAgent(d.agent.id)!)).toMatchObject({ tooOld: true })
  })

  it('a remote Codex agent restarts in its last conversation: `codex resume --last`, as a local one does', async () => {
    const d = await makeRemote('max-codex')
    reg.updateAgent(d.agent.id, { program: 'codex' })
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: null, running: false, features: ['wake-env', 'wake-identity', 'mcp-config'] })
      if (p === '/api/wake') return json({ started: true, program: 'codex' })
      if (p === '/api/hibernate') return json({ stopped: true })
      return json({}, 404)
    })
    fetchMock.mockClear()
    expect((await core.restartAgentResuming(d.agent.id)).status).toBe(200)
    const body = JSON.parse(fetchMock.mock.calls.find(c => routeOf(c) === 'POST /api/wake')![1].body)
    expect(body.program).toBe('codex')
    expect(body.args.slice(0, 2)).toEqual(['resume', '--last'])
  })

  it('per-agent MCP: the gate and the stop are one locked step; a send queued during the gate runs after the stop', async () => {
    const d = await makeRemote('max-mcp-lock')
    const { withPaneLock } = await import('@/lib/chat-verify.mjs')
    const order: string[] = []
    let wakeAnswer: unknown = { started: true, program: 'claude' }
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: null, running: false, features: ['wake-env', 'wake-identity', 'mcp-config'] })
      if (p === '/api/hibernate') { order.push('stop'); return json({ stopped: true }) }
      if (p === '/api/wake') { order.push('wake'); return json(wakeAnswer) }
      return json({}, 404)
    })
    let send: Promise<unknown> | null = null
    const gate = async () => {
      order.push('gate')
      // A chat send arrives while the gate looks at the pane: it waits for the lock
      send = withPaneLock(`remote:${d.agent.id}`, async () => { order.push('send') })
      await new Promise(r => setTimeout(r, 20))
      return null
    }
    expect((await core.restartAgentResuming(d.agent.id, { gate })).status).toBe(200)
    await send
    expect(order.indexOf('send')).toBeGreaterThan(order.indexOf('stop'))
    expect(order.indexOf('gate')).toBeLessThan(order.indexOf('stop'))

    // A gate that says no stops nothing
    order.length = 0
    const held = await core.restartAgentResuming(d.agent.id, { gate: async () => 'a turn is running' })
    expect(held.status).toBe(409)
    expect(held.data).toMatchObject({ held: 'a turn is running' })
    expect(order).toEqual([])

    // The machine answers without starting the program: a failure after the stop, never a success to try again
    wakeAnswer = { started: false, program: 'claude', reason: 'A program is already running' }
    const failed = await core.restartAgentResuming(d.agent.id, { gate: async () => null })
    expect(failed.status).not.toBe(200)
    expect(failed.stopped).toBe(true)
  })

  it('merges concurrent wakes of one agent into one call; a later wake calls again; a failed wake clears the entry', async () => {
    const d = await makeRemote('max-twice')
    let release!: () => void
    let fail = false
    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: null, running: false })
      if (p === '/api/wake') {
        await new Promise<void>(r => { release = r })
        return fail ? json({ error: 'boom' }, 500) : json({ started: true, program: 'claude' })
      }
      return json({}, 404)
    })
    const wakes = () => fetchMock.mock.calls.filter(c => routeOf(c) === 'POST /api/wake').length
    const settle = async () => { while (wakes() === 0 || !release) await new Promise(r => setTimeout(r, 1)) }

    // Wake pressed twice while the first is slow: one call, the same result for both
    const first = core.wakeAgent(d.agent.id, { startProgram: true })
    const second = core.wakeAgent(d.agent.id, { startProgram: true })
    await settle(); release()
    const [a, b] = await Promise.all([first, second])
    expect(a).toBe(b)
    expect(a.status).toBe(200)
    expect(wakes()).toBe(1)

    // After it finished: a new call
    fetchMock.mockClear(); release = undefined as any
    const later = core.wakeAgent(d.agent.id, { startProgram: true })
    await settle(); release()
    expect((await later).status).toBe(200)
    expect(wakes()).toBe(1)

    // A failed wake does not stay in flight: the next one calls the machine again
    fetchMock.mockClear(); release = undefined as any; fail = true
    const failed = core.wakeAgent(d.agent.id, { startProgram: true })
    await settle(); release()
    expect((await failed).status).toBe(500)
    fetchMock.mockClear(); release = undefined as any; fail = false
    const retry = core.wakeAgent(d.agent.id, { startProgram: true })
    await settle(); release()
    expect((await retry).status).toBe(200)
    expect(wakes()).toBe(1)
  })

  it('reports an unreachable machine as a failure, never a host tmux fallback', async () => {
    const d = await makeRemote('max-down')
    const shared = await import('@/services/shared-state')
    shared.agentActivity.delete(d.agent.id) // no beat: a failed wake must not make it read online
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'))
    const w = await core.wakeAgent(d.agent.id, { startProgram: true })
    expect(w.status).toBe(500)
    expect(JSON.stringify(w.data)).toContain('ECONNREFUSED')
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('error')
    expect((await listedWake(d.agent.id)).session.status).toBe('offline')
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

describe('AMP identity: the key made in the agent machine, registered in-process', () => {
  it('refuses an invalid ampPublicKey at create, and leaves nothing behind', async () => {
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const before = store.size
    for (const ampPublicKey of [undefined, 'not a key', rsa]) {
      const r = await core.createRemoteAgent(remoteBody('bad-key', { ampPublicKey }))
      expect(r.status).toBe(400)
      expect(JSON.stringify(r.data)).toMatch(/ampPublicKey/)
    }
    expect(reg.getAgentByName('bad-key')).toBeNull()
    expect(store.size).toBe(before)
  })

  // The same cases through POST /api/v1/register and through the create flow: the same verdict, no second rule set
  it('applies the same checks as POST /api/v1/register', async () => {
    const { POST } = await import('@/app/api/v1/register/route')
    const { NextRequest } = await import('next/server')
    const http = async (b: Record<string, unknown>) => {
      const res = await POST(new NextRequest('http://localhost:23000/api/v1/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }))
      return { status: res.status, error: (await res.json()).error }
    }
    const create = async (name: string, ampPublicKey: string) => {
      const r = await core.createRemoteAgent(remoteBody(name, { ampPublicKey }))
      const result = { status: r.status, error: (r.data as any).error }
      expect(reg.getAgentByName(name)).toBeNull()
      return result
    }
    const takenKey = keyPem()
    expect((await core.createRemoteAgent(remoteBody('key-owner', { ampPublicKey: takenKey }))).status).toBe(201)
    const cases = [
      // AMP names are letters, digits and hyphens; the registry also allows dots
      { label: 'a name AMP refuses', name: 'max.dotted', key: keyPem() },
      { label: 'a key another agent holds', name: 'key-thief', key: takenKey },
    ]
    for (const c of cases) {
      const viaHttp = await http({ tenant: 'acme', name: c.name, public_key: c.key, key_algorithm: 'Ed25519' })
      const viaCreate = await create(c.name, c.key)
      expect(viaCreate, c.label).toEqual(viaHttp)
      expect(viaHttp.status, c.label).toBeGreaterThanOrEqual(400)
    }
  })

  it('returns the API key once, never logs it, stores only its hash, and the key pulls only its own messages', async () => {
    const seen: string[] = []
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(k => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { seen.push(a.map(String).join(' ')) }))
    let d: any
    try {
      d = await makeRemote('max-amp')
    } finally {
      spies.forEach(s => s.mockRestore())
    }
    const apiKey = d.remoteTokens.AMP_API_KEY as string
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.some(l => l.includes(apiKey))).toBe(false)
    expect(reg.getAgent(d.agent.id)!.ampRegistered).toBe(true)
    expect(d.amp.address).toMatch(/^max-amp@/)
    for (const f of ['registry.json', 'amp-api-keys.json']) {
      const p = f === 'registry.json' ? path.join(home, '.aimaestro', 'agents', f) : path.join(home, '.aimaestro', f)
      expect(fs.readFileSync(p, 'utf8')).not.toContain(apiKey)
    }
    expect(JSON.stringify(core.getAgentById(d.agent.id).data)).not.toContain(apiKey)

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
  it('stops the program and removes the two vault entries', async () => {
    const d = await makeRemote('max-delete')
    const names = Object.values(d.agent.deployment.cloud).filter((v: any) => typeof v === 'string' && v.startsWith('REMOTE_AGENT_')) as string[]
    expect(names).toHaveLength(2)
    expect([...store.keys()].filter(k => k.includes(d.agent.id.toUpperCase().replace(/-/g, '_')))).toHaveLength(2)
    fetchMock.mockResolvedValue(json({ stopped: true }))
    tmux.kill.mockClear()
    const r = await core.deleteAgentById(d.agent.id, true)
    expect(r.status).toBe(200)
    // The registry's session cleanup ran, against the spy and not the developer's tmux server
    expect(tmux.kill).toHaveBeenCalledWith('max-delete')
    expect(fetchMock.mock.calls.some(c => routeOf(c) === 'POST /api/hibernate')).toBe(true)
    expect([...store.keys()].filter(k => k.includes(d.agent.id.toUpperCase().replace(/-/g, '_')))).toHaveLength(0)
  })
})

describe('F154: a remote agent gets new tokens without being re-created', () => {
  const bearerSent = async (agentId: string) => {
    const { remoteClientFor } = await import('@/lib/remote-agent-client')
    fetchMock.mockResolvedValueOnce(json({ session: null }))
    await remoteClientFor(reg.getAgent(agentId)!).status()
    return (fetchMock.mock.calls.at(-1)![1] as any).headers.Authorization
  }

  it('the old tokens work until the agent heartbeats with the new host token; then they are deleted', async () => {
    const d = await makeRemote('rot-a')
    const sessions = await import('@/services/sessions-service')
    const beat = async (token: string) => (await sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${token}`)).status
    const first = d.remoteTokens

    const r = await core.rotateRemoteTokens(d.agent.id, {})
    expect(r.status, JSON.stringify(r.data)).toBe(200)
    const next = (r.data as any).remoteTokens
    expect(next.AGENT_TOKEN).not.toBe(first.AGENT_TOKEN)
    expect(next.AIMAESTRO_HOST_TOKEN).not.toBe(first.AIMAESTRO_HOST_TOKEN)

    // The agent still runs with the old tokens: the host presents the old one and accepts the old one
    expect(await bearerSent(d.agent.id)).toBe(`Bearer ${first.AGENT_TOKEN}`)
    expect(await beat(first.AIMAESTRO_HOST_TOKEN)).toBe(200)
    expect(await beat('neither')).toBe(401)

    // Restarted with the new ones: the first heartbeat with the new host token ends the rotation
    expect(await beat(next.AIMAESTRO_HOST_TOKEN)).toBe(200)
    expect(await bearerSent(d.agent.id)).toBe(`Bearer ${next.AGENT_TOKEN}`)
    expect(await beat(first.AIMAESTRO_HOST_TOKEN)).toBe(401)
    expect([...store.keys()].some(k => k.endsWith('_OLD'))).toBe(false)
    expect((reg.getAgent(d.agent.id)!.deployment.cloud as any).rotation).toBeUndefined()
  })

  it('a second rotation before the agent picked up the first keeps the tokens the agent has', async () => {
    const d = await makeRemote('rot-b')
    await core.rotateRemoteTokens(d.agent.id, {})
    const again = (await core.rotateRemoteTokens(d.agent.id, {})).data as any
    expect(await bearerSent(d.agent.id)).toBe(`Bearer ${d.remoteTokens.AGENT_TOKEN}`)
    const sessions = await import('@/services/sessions-service')
    expect((await sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${again.remoteTokens.AIMAESTRO_HOST_TOKEN}`)).status).toBe(200)
  })

  it('past the deadline the old tokens are refused; only a remote agent rotates; hours are checked', async () => {
    const { pendingRotation } = await import('@/lib/remote-agent-client')
    const rotation = { since: '2026-12-01T00:00:00Z', until: '2026-12-02T00:00:00Z' }
    const agent = { deployment: { type: 'cloud', cloud: { provider: 'remote', rotation } } } as any
    expect(pendingRotation(agent, Date.parse('2026-12-01T12:00:00Z'))).toEqual(rotation)
    expect(pendingRotation(agent, Date.parse('2026-12-02T00:00:01Z'))).toBeNull()

    const d = await makeRemote('rot-c')
    expect((await core.rotateRemoteTokens(d.agent.id, { hours: -1 })).status).toBe(400)
    expect((await core.rotateRemoteTokens(d.agent.id, { hours: 1.5 })).status).toBe(400)
    expect((await core.rotateRemoteTokens(d.agent.id, { hours: 721 })).status).toBe(400)
    const local = core.createNewAgent({ name: 'rot-local', program: 'claude', taskDescription: 't', workingDirectory: home } as any)
    expect((await core.rotateRemoteTokens((local.data as any).agent.id, {})).status).toBe(400)
    expect((await core.rotateRemoteTokens('no-such-agent', {})).status).toBe(404)
  })

  it('a hard delete removes the old tokens too', async () => {
    const d = await makeRemote('rot-d')
    await core.rotateRemoteTokens(d.agent.id, {})
    expect([...store.keys()].some(k => k.endsWith('_OLD'))).toBe(true)
    fetchMock.mockResolvedValue(json({}))
    await core.deleteAgentById(d.agent.id, true)
    expect([...store.keys()].filter(k => k.includes(d.agent.id.toUpperCase().replace(/-/g, '_')))).toEqual([])
  })

  it('a heartbeat before the new host token is written does not end the rotation', async () => {
    const d = await makeRemote('rot-e')
    await core.rotateRemoteTokens(d.agent.id, {})
    const n = d.agent.id.toUpperCase().replace(/-/g, '_')
    const fresh = store.get(`REMOTE_AGENT_${n}_HOST_TOKEN`)!
    store.set(`REMOTE_AGENT_${n}_HOST_TOKEN`, d.remoteTokens.AIMAESTRO_HOST_TOKEN) // as between the record and the new value
    const sessions = await import('@/services/sessions-service')
    expect((await sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${d.remoteTokens.AIMAESTRO_HOST_TOKEN}`)).status).toBe(200)
    expect((reg.getAgent(d.agent.id)!.deployment.cloud as any).rotation).toBeTruthy()
    expect(store.has(`REMOTE_AGENT_${n}_HOST_OLD`)).toBe(true)
    store.set(`REMOTE_AGENT_${n}_HOST_TOKEN`, fresh)
  })

  it('two rotations at once: the vault holds the pair the second one gave', async () => {
    const d = await makeRemote('rot-f')
    const [a, b] = await Promise.all([core.rotateRemoteTokens(d.agent.id, {}), core.rotateRemoteTokens(d.agent.id, {})])
    const n = d.agent.id.toUpperCase().replace(/-/g, '_')
    const last = (b.data as any).remoteTokens
    expect(store.get(`REMOTE_AGENT_${n}_TOKEN`)).toBe(last.AGENT_TOKEN)
    expect(store.get(`REMOTE_AGENT_${n}_HOST_TOKEN`)).toBe(last.AIMAESTRO_HOST_TOKEN)
    expect((a.data as any).remoteTokens.AGENT_TOKEN).not.toBe(last.AGENT_TOKEN)
    expect(store.get(`REMOTE_AGENT_${n}_TOKEN_OLD`)).toBe(d.remoteTokens.AGENT_TOKEN) // still the agent's
  })

  it('hours 0 stops the old tokens at once; an expired rotation does not bring them back', async () => {
    const d = await makeRemote('rot-g')
    const sessions = await import('@/services/sessions-service')
    const beat = async (t: string) => (await sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${t}`)).status
    const now0 = (await core.rotateRemoteTokens(d.agent.id, { hours: 0 })).data as any
    expect(await beat(d.remoteTokens.AIMAESTRO_HOST_TOKEN)).toBe(401)
    expect(await beat(now0.remoteTokens.AIMAESTRO_HOST_TOKEN)).toBe(200)

    // A rotation whose deadline passed: rotating again keeps none of the pre-rotation tokens
    await core.rotateRemoteTokens(d.agent.id, { hours: 1 }, undefined, undefined, Date.now() - 2 * 3_600_000)
    const again = (await core.rotateRemoteTokens(d.agent.id, {})).data as any
    expect(await beat(now0.remoteTokens.AIMAESTRO_HOST_TOKEN)).toBe(401) // the expired rotation's old pair
    expect(again.remoteTokens.AIMAESTRO_HOST_TOKEN).toBeTruthy()
  })
})

describe('F158: deregister takes a remote agent out of service before its machine is suspended', () => {
  const listed = async (id: string) => ((await core.listAgents()).data as any).agents.find((a: any) => a.id === id)

  it('reads hibernated at once while it still beats, calls nothing on the machine, and a wake puts it back', async () => {
    const d = await makeRemote('max-dereg')
    const sessions = await import('@/services/sessions-service')
    const beat = () => sessions.heartbeat(d.agent.id, 'active', undefined, undefined, `Bearer ${d.remoteTokens.AIMAESTRO_HOST_TOKEN}`)
    await beat()
    expect((await listed(d.agent.id)).lifecycle).toBe('running')

    const r = core.deregisterRemoteAgent(d.agent.id)
    expect(r.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('stopped')
    await beat()
    const a = await listed(d.agent.id)
    expect(a.session.status).toBe('offline')
    expect(a.lifecycle).toBe('hibernated')

    fetchMock.mockImplementation(async (url: string) => {
      const p = new URL(url).pathname
      if (p === '/api/status') return json({ session: 'max-dereg', program: 'claude', running: true })
      if (p === '/api/wake') return json({ started: false, program: 'claude' })
      return json({}, 404)
    })
    const woke = await core.wakeAgent(d.agent.id, { startProgram: true })
    expect(woke.status).toBe(200)
    expect((woke.data as any).alreadyRunning).toBe(true)
    // The program still runs in the resumed machine: no second one is typed
    expect(fetchMock.mock.calls.some(([u]) => new URL(String(u)).pathname === '/api/wake')).toBe(false)
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('running')
    expect((await listed(d.agent.id)).lifecycle).toBe('running')
  })

  it('a wake that fails while deregistered keeps the agent stopped', async () => {
    const d = await makeRemote('max-dereg-fail')
    expect(core.deregisterRemoteAgent(d.agent.id).status).toBe(200)
    fetchMock.mockImplementation(async () => { throw new Error('machine suspended') })
    expect((await core.wakeAgent(d.agent.id, { startProgram: true })).status).not.toBe(200)
    expect(reg.getAgent(d.agent.id)!.deployment.cloud!.status).toBe('stopped')
  })

  it('refuses an agent that is not remote, and an unknown id', () => {
    const local = core.createNewAgent({ name: 'dereg-local', program: 'claude', taskDescription: 't', workingDirectory: fs.mkdtempSync(path.join(home, 'dereg-')) } as any)
    expect(local.status, JSON.stringify(local.data)).toBe(201)
    expect(core.deregisterRemoteAgent((local.data as any).agent.id).status).toBe(400)
    expect(core.deregisterRemoteAgent('no-such-agent').status).toBe(404)
  })
})

describe('a caller-given id (F161): a restore keeps the agent id, and never takes another agent\'s', () => {
  const gid = () => crypto.randomUUID()
  const create = (name: string, id: unknown, ampPublicKey = keyPem()) => core.createRemoteAgent({ ...remoteBody(name, { ampPublicKey }), id })
  const error = (r: { data?: unknown }) => (r.data as any).error

  it('takes a UUID, and the vault entries and the record use it', async () => {
    const id = gid()
    const r = await create('given-ok', id.toUpperCase())
    expect(r.status, JSON.stringify(r.data)).toBe(201)
    expect((r.data as any).agent.id).toBe(id)
    expect(reg.getAgent(id)!.deployment.cloud!.tokenSecret).toBe(remoteTokenNames(id).tokenSecret)
  })

  it('refuses an id that is not a UUID, and writes nothing', async () => {
    const before = store.size
    for (const id of ['../x', 'not-a-uuid', 42, null, '']) {
      const r = await create('given-bad', id)
      expect(r.status).toBe(400)
      expect((r.data as any).field).toBe('id')
    }
    expect(reg.getAgentByName('given-bad')).toBeNull()
    expect(store.size).toBe(before)
  })

  it('refuses an id this host has, deleted or not', async () => {
    const live = await makeRemote('given-live')
    const r = await create('given-clash', live.agent.id)
    expect(r.status).toBe(409)
    expect(error(r)).toBe('already_exists')
    const gone = await makeRemote('given-soft')
    reg.deleteAgent(gone.agent.id)
    expect((await create('given-clash', gone.agent.id)).status).toBe(409)
    expect(reg.getAgentByName('given-clash')).toBeNull()
  })

  it('refuses an id the directory has live on another computer, not a tombstone there', async () => {
    const { loadDirectory, writeLocal } = await import('@/lib/mesh-directory')
    const id = gid()
    writeLocal(loadDirectory(), 'agent', id, { name: 'elsewhere', home: 'far-host', deleted: false }, 'far-host')
    const r = await create('given-far', id)
    expect(r.status).toBe(409)
    expect((r.data as any).message).toMatch(/far-host/)
    writeLocal(loadDirectory(), 'agent', id, { deleted: true }, 'far-host')
    expect((await create('given-far', id)).status).toBe(201)
  })

  it('refuses an id whose kept key is another one, and takes it with the same key (a restore)', async () => {
    const { getKeysDir } = await import('@/lib/amp-keys')
    const id = gid()
    const key = keyPem()
    fs.mkdirSync(getKeysDir(id), { recursive: true })
    fs.writeFileSync(path.join(getKeysDir(id), 'public.pem'), key)
    const r = await create('given-key', id)
    expect(r.status).toBe(409)
    expect(error(r)).toBe('key_conflict')
    expect((await create('given-key', id, key)).status).toBe(201)
  })

  it('also compares the AMP folder key, and refuses a key file it cannot read', async () => {
    const id = gid()
    const key = keyPem()
    const dir = path.join(home, '.agent-messaging', 'agents', id, 'keys')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'public.pem'), keyPem())
    expect(error(await create('given-ampkey', id, key))).toBe('key_conflict')
    fs.rmSync(path.join(dir, 'public.pem'))
    fs.mkdirSync(path.join(dir, 'public.pem')) // there, but not a readable file
    expect(error(await create('given-ampkey', id, key))).toBe('key_conflict')
    fs.rmdirSync(path.join(dir, 'public.pem'))
    fs.writeFileSync(path.join(dir, 'public.pem'), key)
    expect((await create('given-ampkey', id, key)).status).toBe(201)
  })

  it('a purged agent comes back under its id and key; its old AMP key no longer works', async () => {
    const { validateApiKey } = await import('@/lib/amp-auth')
    const id = gid()
    const key = keyPem()
    const first = await create('given-restore', id, key)
    expect(first.status).toBe(201)
    const oldApiKey = (first.data as any).remoteTokens.AMP_API_KEY
    reg.deleteAgent(id, true)
    const again = await create('given-restore', id, key)
    expect(again.status, JSON.stringify(again.data)).toBe(201)
    expect((again.data as any).agent.id).toBe(id)
    expect((again.data as any).amp.address).toBe((first.data as any).amp.address)
    expect(validateApiKey(oldApiKey)).toBeNull()
    expect(validateApiKey((again.data as any).remoteTokens.AMP_API_KEY)).not.toBeNull()
  })

  it('without an id, a new UUID as before', async () => {
    const d = await makeRemote('given-none')
    expect(d.agent.id).toMatch(/^[0-9a-f-]{36}$/)
  })
})
