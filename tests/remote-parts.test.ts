/**
 * F162: a remote agent's cerebellum runs in its own machine. On the host, the speaking-side router hands a remote
 * agent's turn to its agent server (lib/remote-parts.mjs), and POST /api/agents/:id/parts lets the parts use this host
 * as that agent only (services/remote-parts-service.ts), on the Next route and the headless router.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PassThrough } from 'stream'

const ID = '0f8e2c1a-1111-4222-8333-944455556666'
const { agents } = vi.hoisted(() => ({ agents: {} as Record<string, any> }))

vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig() as object),
  getAgent: (id: string) => agents[id] ?? null,
  getAgentByName: () => null,
  loadAgents: () => Object.values(agents),
}))
vi.mock('@/lib/secret-vault.mjs', async (orig) => ({
  ...(await orig() as object),
  getSecret: async (name: string) => (name === 'REMOTE_AGENT_0F8E2C1A_1111_4222_8333_944455556666_HOST_TOKEN' ? 'host-bearer-value-456' : null),
}))

import { POST } from '@/app/api/agents/[id]/parts/route'
import { createHeadlessRouter } from '@/services/headless-router'
import { remotePartsCall } from '@/services/remote-parts-service'
import { routeSpeakingSides, keepFallback, runFallback } from '@/lib/remote-parts.mjs'

const BEARER = 'Bearer host-bearer-value-456'
const jarvis = { type: 'jarvis', brain: { cerebellum: 'when-used' } }
const remote = (o: object = {}) => ({ id: ID, name: 'lola', ...jarvis, deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', websocketUrl: 'ws://10.0.0.5:23000/term' } }, ...o })
const cerebellumOf = (a: any) => (a?.type === 'jarvis' ? a.brain?.cerebellum || false : false)
const isRemote = (a: any) => a?.deployment?.cloud?.provider === 'remote'

beforeEach(() => {
  for (const k of Object.keys(agents)) delete agents[k]
  agents[ID] = remote()
  agents.local = { id: 'local', name: 'bob', ...jarvis, deployment: { type: 'local' } }
})

describe('the speaking-side router', () => {
  const make = (o: Record<string, unknown> = {}) => {
    const sent: any[] = []
    const localSides = { handleReady: vi.fn(async () => true), keepWarm: vi.fn(async () => {}), ensure: vi.fn() }
    const r = routeSpeakingSides({ local: () => localSides, isRemote, cerebellumOf, turn: async (_a: unknown, b: unknown) => { sent.push(b); return true }, ensure: vi.fn(async () => ({})), log: () => {}, ...o })
    return { r, sent, localSides }
  }

  it('sends a remote agent\'s turn to its machine, without the function, with a fallback id that works once and only for it', async () => {
    const { r, sent, localSides } = make()
    const fallback = vi.fn()
    expect(await r.handleReady(agents[ID], { deviceKey: 'k1', deviceName: 'kitchen', text: 'hola', fallback })).toBe(true)
    expect(localSides.handleReady).not.toHaveBeenCalled()
    expect(sent[0]).toMatchObject({ deviceKey: 'k1', deviceName: 'kitchen', text: 'hola' })
    expect(sent[0].fallback).toBeUndefined()
    expect(runFallback('someone-else', sent[0].fallbackId)).toBe(false)
    expect(runFallback(ID, sent[0].fallbackId)).toBe(true)
    expect(runFallback(ID, sent[0].fallbackId)).toBe(false)
    expect(fallback).toHaveBeenCalledTimes(1)
  })

  it('a machine that declines or cannot be reached: false, so the host delivers the words its usual way', async () => {
    expect(await make({ turn: async () => false }).r.handleReady(agents[ID], { deviceKey: 'k', text: 't', fallback: () => {} })).toBe(false)
    expect(await make({ turn: async () => { throw new Error('ECONNREFUSED') } }).r.handleReady(agents[ID], { deviceKey: 'k', text: 't' })).toBe(false)
    // No cerebellum: never sent
    const { r, sent } = make()
    expect(await r.handleReady(remote({ type: 'simple' }), { deviceKey: 'k', text: 't' })).toBe(false)
    expect(sent).toEqual([])
  })

  it('a local agent goes to the module here; none loaded: false', async () => {
    const { r, localSides } = make()
    expect(await r.handleReady(agents.local, { deviceKey: 'k', text: 't' })).toBe(true)
    expect(localSides.handleReady).toHaveBeenCalled()
    const bare = routeSpeakingSides({ local: () => undefined, isRemote, cerebellumOf, turn: async () => true, ensure: async () => ({}) })
    expect(await bare.handleReady(agents.local, { deviceKey: 'k', text: 't' })).toBe(false)
  })

  it('keepWarm on the host skips remote agents; ensure goes to the machine', async () => {
    const ensure = vi.fn(async () => ({}))
    const { r, localSides } = make({ ensure })
    await r.keepWarm([agents[ID], agents.local])
    expect(localSides.keepWarm).toHaveBeenCalledWith([agents.local])
    r.ensure(agents[ID])
    await new Promise((res) => setTimeout(res, 0))
    expect(ensure).toHaveBeenCalledWith(agents[ID])
    expect(localSides.ensure).not.toHaveBeenCalled()
  })

  it('a kept fallback expires', () => {
    const id = keepFallback(ID, () => {}, 0)
    expect(runFallback(ID, id, 11 * 60_000)).toBe(false)
  })
})

function next(id: string, body: unknown, authorization?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (authorization) headers.set('Authorization', authorization)
  const req = new Request(`http://host/api/agents/${id}/parts`, { method: 'POST', headers, body: JSON.stringify(body) })
  return POST(req as any, { params: Promise.resolve({ id }) }).then(async r => ({ status: r.status, body: await r.json() }))
}

async function headless(id: string, body: unknown, authorization?: string) {
  const req: any = new PassThrough()
  req.method = 'POST'
  req.url = `/api/agents/${id}/parts`
  req.headers = { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }
  const res: any = {
    headersSent: false, status: 0, out: '',
    writeHead(code: number) { this.status = code; this.headersSent = true },
    setHeader() {},
    end(chunk?: string) { this.out += chunk ?? '' },
  }
  const done = createHeadlessRouter().handle(req, res)
  req.end(JSON.stringify(body))
  await done
  return { status: res.status, body: JSON.parse(res.out || 'null') }
}

describe.each([['Next route', next], ['headless router', headless]] as const)('POST /api/agents/:id/parts on the %s', (_label, call) => {
  it('gives a remote agent its record and its type\'s config, with its host bearer only', async () => {
    const r = await call(ID, { op: 'agent' }, BEARER)
    expect(r.status).toBe(200)
    expect(r.body.value.agent.id).toBe(ID)
    expect((await call(ID, { op: 'agent' })).status).toBe(401)
    expect((await call(ID, { op: 'agent' }, 'Bearer nope')).status).toBe(401)
  })

  it('refuses a local agent and an unknown op', async () => {
    expect((await call('local', { op: 'agent' }, BEARER)).status).toBe(400)
    expect((await call(ID, { op: 'wake' }, BEARER)).status).toBe(400)
  })
})

describe('remotePartsCall', () => {
  it('runs the host\'s own function as the agent of the path, whatever id the body names', async () => {
    const seen: unknown[][] = []
    const deps = { say: async (...a: unknown[]) => { seen.push(['say', ...a]); return { played: true } }, device: { look: async (...a: unknown[]) => { seen.push(['look', ...a]); return { mime: 'image/jpeg', data: 'AA==' } } } }
    expect((await remotePartsCall(ID, BEARER, { op: 'say', args: ['other-agent', 'call:other-agent:x', 'hi'] }, deps)).data).toEqual({ value: { played: true } })
    expect((await remotePartsCall(ID, BEARER, { op: 'look', args: ['other-agent', 'k1'] }, deps)).data).toEqual({ value: { mime: 'image/jpeg', data: 'AA==' } })
    expect(seen).toEqual([['say', ID, 'call:other-agent:x', 'hi'], ['look', ID, 'k1']])
  })

  it('a device that refuses is a 502 with its reason; a host still starting is a 503', async () => {
    const deps = { device: { show: async () => { throw new Error('the device refused it') } } }
    const r = await remotePartsCall(ID, BEARER, { op: 'show', args: [ID, 'k1', 'x'] }, deps)
    expect(r.status).toBe(502)
    expect((r.data as any)?.message ?? (r as any).error).toBeDefined()
    expect((await remotePartsCall(ID, BEARER, { op: 'say', args: [ID, 'k', 't'] }, undefined)).status).toBe(503)
  })

  it('the fallback op runs the kept fallback once, for its own agent', async () => {
    const fn = vi.fn()
    const id = keepFallback(ID, fn)
    expect((await remotePartsCall(ID, BEARER, { op: 'fallback', args: [id] }, {} as any)).data).toEqual({ value: true })
    expect((await remotePartsCall(ID, BEARER, { op: 'fallback', args: [id] }, {} as any)).data).toEqual({ value: false })
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
