/**
 * AMP 05 deliver_local for an assistant that pulls from the relay (docs/SPEC-DELIVER-LOCAL.md): an assistant
 * registered through the AMP API with no folder and no session here gets its WebSocket, then its webhook, then the
 * relay queue, on every path (route, federation, dashboard send and forward). Every other agent keeps the file inbox:
 * an amp-init agent with a folder and no session (hibernated), one with a session, and one with no folder at all.
 * Real registry, API keys, relay and inbox in a temporary home.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { home, hostMock, ws } = vi.hoisted(() => {
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'deliver-local-'))
  process.env.HOME = home
  process.env.AIMAESTRO_KNOWN_KEYS_DIR = nodePath.join(home, 'known-keys')
  const hostMock = async (original: () => Promise<unknown>) => ({
    ...(await original() as object),
    getOrganization: () => 'testorg',
    getSelfHostId: () => 'test-host',
    getSelfHost: () => ({ id: 'test-host', name: 'test-host', url: 'http://test-host:23000' }),
    getPeerHosts: () => [],
    isSelf: (id: string) => id === 'test-host',
  })
  return { home, hostMock, ws: { connected: new Set<string>(), sent: [] as Array<{ to: string; payload: any }> } }
})
vi.mock('@/lib/hosts-config-server.mjs', hostMock)
vi.mock('@/lib/hosts-config', hostMock)
vi.mock('@/lib/agent-runtime', async (original) => ({ ...(await original() as object), sessionExistsSync: () => false }))
vi.mock('@/lib/wake-chain', async (original) => ({
  ...(await original() as object),
  runWakeChain: vi.fn().mockResolvedValue({ notified: true, confirmed: true, confirmedBy: 'test', attempts: [] }),
}))
vi.mock('@/lib/wake-queue', () => ({ enqueueWake: vi.fn() }))
vi.mock('@/lib/amp-websocket', async (original) => ({
  ...(await original() as object),
  isAgentConnectedViaWS: (address: string) => ws.connected.has(address),
  deliverViaWebSocket: (address: string, _e: unknown, payload: unknown) => {
    if (!ws.connected.has(address)) return false
    ws.sent.push({ to: address, payload })
    return true
  },
}))

import { generateKeyPair } from '@/lib/amp-keys'
import { signingString } from '@/lib/amp-trust'
import { createAgent, getAgent, updateAgent } from '@/lib/agent-registry'
import { deliversBySpec } from '@/lib/message-delivery'
import { sendFromUI, forwardFromUI } from '@/lib/message-send'
import { registerAgent, routeMessage, deliverFederated, deliverRouted, listPendingMessages, acknowledgePendingMessage } from '@/services/amp-service'

type Member = { id: string; bearer: string; address: string; name: string }

const inboxFiles = (id: string) => {
  const dir = path.join(home, '.agent-messaging', 'agents', id, 'messages', 'inbox')
  return fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true } as any).map(String).filter(f => f.endsWith('.json')) : []
}
const relayIds = (id: string) => {
  const dir = path.join(home, '.agent-messaging', 'relay', id)
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, '')) : []
}

async function register(name: string, extra: Record<string, unknown> = {}): Promise<Member> {
  const keys = await generateKeyPair()
  const r = await registerAgent({ tenant: 'testorg', name, public_key: keys.publicPem, key_algorithm: 'Ed25519', ...extra } as any, null)
  expect(r.status).toBe(201)
  const d = r.data as any
  return { id: d.agent_id, bearer: `Bearer ${d.api_key}`, address: d.address, name }
}

const route = (from: Member, to: Member, subject = 'route') =>
  routeMessage({ to: to.address, subject, payload: { type: 'notification', message: 'please send this email' } } as any, from.bearer, null, null, null, null)

async function federated(to: Member) {
  const sign = (priv: string, text: string) => crypto.sign(null, Buffer.from(text), priv).toString('base64')
  const prov = await generateKeyPair()
  const sender = await generateKeyPair()
  const envelope: any = {
    version: 'amp/0.1', id: `msg_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`, from: `out-${crypto.randomUUID().slice(0, 8)}@acme.crabmail.ai`, to: to.address,
    subject: 'fed', priority: 'normal', timestamp: new Date().toISOString(),
  }
  const payload = { type: 'notification', message: 'hi' }
  envelope.signature = sign(sender.privatePem, signingString({ ...envelope, in_reply_to: '', payload }))
  const body = { envelope, payload, sender_public_key: sender.publicPem }
  const rawBody = JSON.stringify(body)
  const ts = String(Math.floor(Date.now() / 1000))
  const r = await deliverFederated('crabmail.ai', body as any, {
    signature: sign(prov.privatePem, `${ts}.${rawBody}`), timestamp: ts, rawBody, fetchDoc: async () => ({ public_key: prov.publicPem }),
  })
  return { r, id: envelope.id as string }
}

let ana: Member, gw: Member, lou: Member, sam: Member, nof: Member
const fetchMock = vi.fn()

beforeAll(async () => {
  expect(os.homedir()).toBe(home)
  ana = await register('ana', { metadata: { working_directory: '/workspace/ana' } })
  updateAgent(ana.id, { sessions: [{ index: 0, status: 'online' }] } as any)
  // The front desk: an assistant on another machine, registered through the AMP API, pulling with its own key
  gw = await register('frontdesk', { kind: 'assistant' })
  // amp-init agents: registered through the same API, but local. lou is hibernated (folder, no session)
  lou = await register('lou', { metadata: { working_directory: '/workspace/lou' } })
  sam = await register('sam', { metadata: { working_directory: '/workspace/sam' } })
  updateAgent(sam.id, { sessions: [{ index: 0, status: 'online' }] } as any)
  // amp-init from $HOME (a broad folder is left out): no folder, no session, still reads its inbox files
  nof = await register('nof')
})
beforeEach(() => {
  ws.connected.clear(); ws.sent.length = 0
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  updateAgent(gw.id, { metadata: { ...getAgent(gw.id)!.metadata, amp: { ...getAgent(gw.id)!.metadata!.amp, delivery: undefined } } } as any)
})
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(home, { recursive: true, force: true }) })

describe('the predicate', () => {
  it('picks the API-registered assistant with no folder or session, and no other agent', () => {
    for (const m of [gw, lou, sam, nof, ana]) expect(getAgent(m.id)!.metadata?.amp?.registeredVia).toBe('amp-v1-api')
    expect(deliversBySpec(getAgent(gw.id))).toBe(true)
    expect(deliversBySpec(getAgent(lou.id))).toBe(false)
    expect(deliversBySpec(getAgent(sam.id))).toBe(false)
    expect(deliversBySpec(getAgent(nof.id))).toBe(false)
    expect(deliversBySpec(null)).toBe(false)
  })

  it('an assistant that later gets a folder or a session is back on the file inbox', () => {
    const a = getAgent(gw.id)!
    expect(deliversBySpec({ ...a, workingDirectory: '/workspace/gw' })).toBe(false)
    expect(deliversBySpec({ ...a, sessions: [{ index: 0, status: 'offline' }] })).toBe(false)
    expect(deliversBySpec({ ...a, registrationStatus: 'pending' })).toBe(false)
  })
})

describe('the front desk gets AMP 05 deliver_local: relay queue when nothing is connected', () => {
  it('route: queued, pullable with its own key, no inbox file', async () => {
    const r = await route(ana, gw)
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ status: 'queued', method: 'relay' })
    const pending = (listPendingMessages(gw.bearer).data as any).messages.map((m: any) => m.id)
    expect(pending).toContain((r.data as any).id)
    expect(inboxFiles(gw.id)).toEqual([])
  })

  it('federation: queued with the verified record, no inbox file', async () => {
    const { r, id } = await federated(gw)
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ status: 'queued', method: 'relay' })
    const entry = (listPendingMessages(gw.bearer).data as any).messages.find((m: any) => m.id === id)
    expect(entry.verification).toMatchObject({ state: 'verified' })
    expect(inboxFiles(gw.id)).toEqual([])
  })

  it('dashboard send and forward: queued, and the outcome says so', async () => {
    const sent = await sendFromUI({ from: ana.name, to: gw.name, subject: 'ui', content: { type: 'notification', message: 'm' } } as any)
    expect(sent.queued).toBe(true)
    expect(relayIds(gw.id)).toContain(sent.message.id.replace(/-/g, '_'))
    const fwd = await forwardFromUI({ originalMessageId: sent.message.id, fromAgent: ana.name, toAgent: gw.name, providedOriginalMessage: sent.message })
    expect(fwd.queued).toBe(true)
    expect(relayIds(gw.id)).toContain(fwd.message.id.replace(/-/g, '_'))
    expect(inboxFiles(gw.id)).toEqual([])
  })
})

describe('WebSocket first, then webhook, then the queue', () => {
  it('a connected WebSocket takes it: delivered by websocket, nothing queued', async () => {
    ws.connected.add(gw.address)
    const before = relayIds(gw.id).length
    const r = await route(ana, gw, 'ws')
    expect(r.data).toMatchObject({ status: 'delivered', method: 'websocket' })
    expect(ws.sent).toHaveLength(1)
    // what it is shown carries content security, as deliver() gives it
    expect(ws.sent[0].payload.message).toBeTypeOf('string')
    expect(relayIds(gw.id).length).toBe(before)
    expect(inboxFiles(gw.id)).toEqual([])
    const sent = await sendFromUI({ from: ana.name, to: gw.name, subject: 'ui-ws', content: { type: 'notification', message: 'plain words' } } as any)
    expect(sent.queued).toBeFalsy()
    expect(ws.sent).toHaveLength(2)
    // A local agent's dashboard send is verified, as deliver() gets it: shown as written, not wrapped as untrusted
    expect(ws.sent[1].payload.message).toBe('plain words')
    const fwd = await forwardFromUI({ originalMessageId: sent.message.id, fromAgent: ana.name, toAgent: gw.name, providedOriginalMessage: sent.message })
    expect(fwd.queued).toBeFalsy()
    expect(ws.sent).toHaveLength(3)
  })

  it('a webhook that redirects is not followed: queued', async () => {
    updateAgent(gw.id, { metadata: { ...getAgent(gw.id)!.metadata, amp: { ...getAgent(gw.id)!.metadata!.amp, delivery: { webhook_url: 'https://hooks.example.com/amp' } } } } as any)
    fetchMock.mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/' } }))
    const r = await route(ana, gw, 'hook-redirect')
    expect(r.data).toMatchObject({ status: 'queued', method: 'relay' })
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' })
  })

  it('the same id again (a mesh retry) is not queued or pushed twice, even after the ack', async () => {
    const envelope: any = { version: 'amp/0.1', id: `msg_${Date.now()}_retry`, from: ana.address, to: gw.address, subject: 'retry', priority: 'normal', timestamp: new Date().toISOString(), signature: '' }
    const again = () => deliverRouted({
      envelope, body: { to: gw.address, subject: 'retry', payload: { type: 'notification', message: 'hi' } } as any, senderName: 'ana',
      forwardedFrom: 'mini', isMeshForwarded: true, fromThisHost: false, personSender: null,
      verification: { state: 'unsigned', trust: 'untrusted' } as any, recipientName: gw.name, resolvedHostId: 'test-host', resolvedAgentId: gw.id,
    } as any)
    expect((await again()).data).toMatchObject({ status: 'queued', method: 'relay' })
    expect(acknowledgePendingMessage(gw.bearer, envelope.id).status).toBe(200)
    ws.connected.add(gw.address)
    expect((await again()).data).toMatchObject({ status: 'queued', method: 'relay' })
    expect(ws.sent).toHaveLength(0)
    expect(relayIds(gw.id)).not.toContain(envelope.id)
  })

  it('a registered webhook that answers 2xx takes it: delivered by webhook, nothing queued', async () => {
    updateAgent(gw.id, { metadata: { ...getAgent(gw.id)!.metadata, amp: { ...getAgent(gw.id)!.metadata!.amp, delivery: { webhook_url: 'https://hooks.example.com/amp' } } } } as any)
    fetchMock.mockResolvedValue(new Response('ok', { status: 200 }))
    const before = relayIds(gw.id).length
    const r = await route(ana, gw, 'hook')
    expect(r.data).toMatchObject({ status: 'delivered', method: 'webhook' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('https://hooks.example.com/amp')
    expect(relayIds(gw.id).length).toBe(before)
  })

  it('a webhook that fails: queued on the relay, one attempt only', async () => {
    updateAgent(gw.id, { metadata: { ...getAgent(gw.id)!.metadata, amp: { ...getAgent(gw.id)!.metadata!.amp, delivery: { webhook_url: 'https://hooks.example.com/amp' } } } } as any)
    fetchMock.mockResolvedValue(new Response('no', { status: 503 }))
    const r = await route(ana, gw, 'hook-down')
    expect(r.data).toMatchObject({ status: 'queued', method: 'relay' })
    expect(relayIds(gw.id)).toContain((r.data as any).id)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('every other agent keeps the file inbox (negative controls)', () => {
  it('an agent made in the dashboard (no AMP registration, no folder): route and dashboard send write its inbox', async () => {
    const d = createAgent({ id: crypto.randomUUID(), name: 'dash', program: 'claude', taskDescription: 't' } as any)
    expect(deliversBySpec(getAgent(d.id))).toBe(false)
    const sent = await sendFromUI({ from: ana.name, to: 'dash', subject: 'ui', content: { type: 'notification', message: 'm' } } as any)
    expect(sent.queued).toBeFalsy()
    expect(inboxFiles(d.id).length).toBe(1)
    expect(relayIds(d.id)).toEqual([])
  })

  for (const [label, who] of [['an amp-init agent with a folder and no session (hibernated)', () => lou], ['an agent with a session', () => sam], ['an amp-init agent with no folder', () => nof]] as const) {
    it(`${label}: route, federation and dashboard send write its inbox, never the queue`, async () => {
      const m = who()
      const r = await route(ana, m)
      expect(r.data).toMatchObject({ status: 'delivered', method: 'local' })
      const { r: f } = await federated(m)
      expect(f.data).toMatchObject({ status: 'delivered', method: 'local' })
      const sent = await sendFromUI({ from: ana.name, to: m.name, subject: 'ui', content: { type: 'notification', message: 'm' } } as any)
      expect(sent.queued).toBeFalsy()
      expect(inboxFiles(m.id).length).toBe(3)
      expect(relayIds(m.id)).toEqual([])
    })
  }
})

describe('a pending registration receives nothing new', () => {
  it('route 403, federation 404, dashboard send refused; nothing queued and no inbox file', async () => {
    const p = await register('pendy', { kind: 'assistant' })
    updateAgent(p.id, { registrationStatus: 'pending' } as any)
    expect((await route(ana, p)).status).toBe(403)
    expect((await federated(p)).r.status).toBe(404)
    await expect(sendFromUI({ from: ana.name, to: p.name, subject: 'ui', content: { type: 'notification', message: 'm' } } as any)).rejects.toThrow()
    expect(relayIds(p.id)).toEqual([])
    expect(inboxFiles(p.id)).toEqual([])
  })
})
