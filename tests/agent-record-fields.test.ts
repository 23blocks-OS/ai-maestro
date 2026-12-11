/** The server alone writes an agent's AMP record (`metadata.amp`): a request's copy is ignored, the rest of it is saved. */
import { it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import { PassThrough } from 'stream'

const home = vi.hoisted(() => {
  const h = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'record-fields-'))
  process.env.HOME = h
  return h as string
})
const { osMock, hostsMock } = vi.hoisted(() => ({
  osMock: async (o: any) => { const r = await o(); const homedir = () => process.env.HOME; return { ...r, homedir, default: { ...r, homedir } } },
  hostsMock: async (o: any) => {
    const self = { id: 'h', name: 'h', url: 'http://localhost:1' }
    return { ...(await o()), getSelfHostId: () => 'h', getSelfHost: () => self, isSelf: (i: string) => i === 'h', getOrganization: () => 'acme', getHosts: () => [], getPeerHosts: () => [] }
  },
}))
vi.mock('os', osMock)
vi.mock('node:os', osMock)
vi.mock('@/lib/hosts-config', hostsMock)
vi.mock('@/lib/hosts-config-server.mjs', hostsMock)
vi.stubGlobal('fetch', async () => { throw new Error('no network in tests') })

import { NextRequest } from 'next/server'
import { registerAgent, updateAgentSelf, rotateKeypair } from '@/services/amp-service'
import { createRemoteAgent } from '@/services/agents-core-service'
import { createHeadlessRouter } from '@/services/headless-router'
import { getAgent, loadAgents } from '@/lib/agent-registry'
import { POST as nextCreate } from '@/app/api/agents/route'
import { PATCH as nextPatch } from '@/app/api/agents/[id]/route'
import { PATCH as nextPatchMeta, DELETE as nextDeleteMeta } from '@/app/api/agents/[id]/metadata/route'

const pem = () => crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
const sent = { address: 'other@acme.example', tenant: 'x', fingerprint: 'x', did: 'x', registeredVia: 'x', extra: 'x' }
const meta = { amp: sent, note: 'kept' }

async function register(name: string, extra: Record<string, unknown> = {}) {
  const r = await registerAgent({ tenant: 'acme', name, public_key: pem(), key_algorithm: 'Ed25519', ...extra } as any, null)
  expect(r.status).toBeLessThan(300)
  return r.data as any
}
async function headless(method: string, url: string, body?: unknown) {
  const req: any = new PassThrough()
  Object.assign(req, { method, url, headers: { 'content-type': 'application/json' } })
  const res: any = { out: '', writeHead(c: number) { this.status = c; this.headersSent = true }, end(c?: any) { this.out += c ?? '' } }
  const done = createHeadlessRouter().handle(req, res)
  req.end(body === undefined ? '' : JSON.stringify(body))
  await done
  return res.status as number
}
const json = (method: string, body: unknown) => new NextRequest('http://localhost/x', { method, body: JSON.stringify(body) })
const params = (id: string) => ({ params: Promise.resolve({ id }) })

let alice: any, before: any, auth: string
const stored = () => getAgent(alice.agent_id)!.metadata as any

beforeAll(async () => {
  expect((await import('os')).homedir()).toBe(home)
  expect(loadAgents()).toEqual([])
  alice = await register('alice', { delivery: { prefer_websocket: true } })
  auth = `Bearer ${alice.api_key}`
})
beforeEach(() => { before = structuredClone(stored().amp) })
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(home, { recursive: true, force: true }) })

it('registration writes the record', () => {
  expect(before).toMatchObject({ address: alice.address, tenant: 'acme', registeredVia: 'amp-v1-api', delivery: { prefer_websocket: true } })
  expect(before.fingerprint).toBe(alice.fingerprint)
})

it('registration ignores a record in the request', async () => {
  const r = await register('reg', { metadata: meta })
  const m = getAgent(r.agent_id)!.metadata as any
  expect(m.amp).toMatchObject({ address: r.address, tenant: 'acme', fingerprint: r.fingerprint, registeredVia: 'amp-v1-api' })
  expect(m.amp).not.toHaveProperty('extra')
  expect(m.note).toBe('kept')
})

const updates: [string, (m: any) => Promise<number>][] = [
  ['PATCH /api/v1/agents/me', async (m) => (await updateAgentSelf(auth, { metadata: m })).status],
  ['PATCH /api/agents/{id}', async (m) => (await nextPatch(json('PATCH', { metadata: m }), params(alice.agent_id))).status],
  ['PATCH /api/agents/{id} (headless)', (m) => headless('PATCH', `/api/agents/${alice.agent_id}`, { metadata: m })],
  ['PATCH /api/agents/{id}/metadata', async (m) => (await nextPatchMeta(json('PATCH', m), params(alice.agent_id))).status],
  ['PATCH /api/agents/{id}/metadata (headless)', (m) => headless('PATCH', `/api/agents/${alice.agent_id}/metadata`, m)],
]
it.each(updates)('%s keeps the stored record and saves the rest', async (name, send) => {
  for (const amp of [sent, {}, null]) {
    expect(await send({ amp, note: name })).toBe(200)
    expect(stored().amp).toEqual(before)
    expect(stored().note).toBe(name)
  }
})

it('PATCH /api/agents/{id} keeps the addresses and the registration', async () => {
  const pick = () => { const { tools, ampRegistered, ampIdentity } = getAgent(alice.agent_id) as any; return structuredClone({ tools, ampRegistered, ampIdentity }) }
  const was = pick()
  expect(was.ampRegistered).toBe(true)
  const body = { tools: { amp: { enabled: true, addresses: [{ address: 'other@acme.example' }] } }, ampRegistered: false, ampIdentity: { ampAddress: 'x' } }
  expect((await nextPatch(json('PATCH', body), params(alice.agent_id))).status).toBe(200)
  expect(await headless('PATCH', `/api/agents/${alice.agent_id}`, body)).toBe(200)
  expect(pick()).toEqual(was)
})

it('a PATCH without metadata keeps all of it', async () => {
  const all = structuredClone(stored())
  expect((await nextPatch(json('PATCH', { label: 'Alice' }), params(alice.agent_id))).status).toBe(200)
  expect(stored()).toEqual(all)
  expect(getAgent(alice.agent_id)!.label).toBe('Alice')
})

it('delivery still updates, also next to a record in the request', async () => {
  expect((await updateAgentSelf(auth, { delivery: { webhook_url: 'https://acme.example/hook' }, metadata: meta })).status).toBe(200)
  expect(stored().amp).toEqual({ ...before, delivery: { prefer_websocket: true, webhook_url: 'https://acme.example/hook' } })
})

it('DELETE metadata keeps the record', async () => {
  expect((await nextDeleteMeta(json('DELETE', {}), params(alice.agent_id))).status).toBe(200)
  expect(await headless('DELETE', `/api/agents/${alice.agent_id}/metadata`)).toBe(200)
  expect(stored().amp).toEqual(before)
})

it('creating an agent ignores a record in the request', async () => {
  expect((await nextCreate(json('POST', { name: 'made', program: 'claude', metadata: meta }) as any)).status).toBe(201)
  expect(await headless('POST', '/api/agents', { name: 'made-headless', program: 'claude', metadata: meta })).toBe(201)
  for (const name of ['made', 'made-headless']) {
    expect(loadAgents().find((a) => a.name === name)!.metadata).toEqual({ note: 'kept' })
  }
})

it('creating a remote agent writes its own record only', async () => {
  const vault = { setSecret: async () => {}, deleteSecret: async () => {} }
  const r = await createRemoteAgent({
    name: 'far', program: 'claude', metadata: meta,
    deployment: { cloud: { provider: 'remote', apiUrl: 'https://far.acme.example', ampPublicKey: pem() } },
  } as any, undefined, vault)
  expect(r.status).toBe(201)
  const m = getAgent((r.data as any).agent.id)!.metadata as any
  expect(m.note).toBe('kept')
  expect(m.amp).toMatchObject({ address: (r.data as any).amp.address, tenant: 'acme' })
  expect(m.amp).not.toHaveProperty('extra')
})

it('key rotation still writes the fingerprint', async () => {
  const r = await rotateKeypair(null, auth)
  expect(r.status).toBe(200)
  expect(stored().amp).toEqual({ ...before, fingerprint: (r.data as any).fingerprint })
  expect(stored().amp.fingerprint).not.toBe(before.fingerprint)
})
