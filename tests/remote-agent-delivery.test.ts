/**
 * AMP delivery to a remote agent (docs/design/remote-agent-delivery.md, option A).
 *
 * A remote agent runs in another machine and reads its own inbox there. A message routed to it on this host goes to
 * the relay queue, the answer is 'queued' (never 'delivered'), and the agent pulls it with its own AMP key
 * (GET /api/v1/messages/pending) and acknowledges it. deliver() refuses a remote agent outright, as a guard.
 */
import { describe, it, expect, vi, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The relay, the API keys and the inbox writer fix their folders from HOME when they load
const home = vi.hoisted(() => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-agent-delivery-'))
  process.env.HOME = dir
  // Small caps so the tests reach them
  process.env.AMP_RELAY_MAX_MESSAGES = '3'
  process.env.AMP_RELAY_MAX_BYTES = '200000'
  return dir as string
})
const agents = vi.hoisted(() => ({
  remote: {
    id: 'remote-uuid', name: 'rita', sessions: [], humanManager: 'juan',
    deployment: { type: 'cloud', cloud: { provider: 'remote', websocketUrl: '', apiUrl: 'http://10.0.0.5:23000' } },
  },
  fresh: {
    id: 'fresh-uuid', name: 'fia', sessions: [],
    deployment: { type: 'cloud', cloud: { provider: 'remote', websocketUrl: '', apiUrl: 'http://10.0.0.6:23000' } },
  },
  local: { id: 'local-uuid', name: 'lou', sessions: [], deployment: { type: 'local' } },
}))
vi.mock('@/lib/wake-chain', () => ({
  runWakeChain: async () => ({ notified: true, confirmed: true, confirmedBy: 'test', attempts: [] }),
  describeWakeResult: () => 'test',
}))
vi.mock('@/lib/wake-state', () => ({ recordWake: () => {} }))
vi.mock('@/lib/wake-queue', () => ({ enqueueWake: () => {} }))
vi.mock('@/lib/amp-websocket', () => ({ isAgentConnectedViaWS: () => false, deliverViaWebSocket: () => false }))
vi.mock('@/lib/hosts-config-server.mjs', () => ({
  getSelfHostId: () => 'mac', getSelfHost: () => ({ id: 'mac', url: 'http://localhost:23000' }),
  getHostById: () => undefined, isSelf: (id: string) => id === 'mac', getOrganization: () => 'acme',
}))
vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getAgent: (id: string) => Object.values(agents).find(a => a.id === id) || null,
}))
vi.mock('@/lib/amp-keys', async (orig) => ({ ...(await orig<Record<string, unknown>>()), loadKeyPair: () => null }))

import { createApiKey } from '@/lib/amp-auth'
import { deliver } from '@/lib/message-delivery'
import { deliverRouted, listPendingMessages, acknowledgePendingMessage, batchAcknowledgeMessages } from '@/services/amp-service'

const inboxOf = (id: string) => path.join(home, '.agent-messaging', 'agents', id, 'messages', 'inbox')
const filesUnder = (dir: string): string[] => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { recursive: true } as any)
  .map(String).filter(f => f.endsWith('.json'))

let n = 0
function routed(agent: { id: string; name: string }, extra: Record<string, any> = {}) {
  const envelope: any = {
    version: 'amp/0.1', id: `msg_${Date.now()}_${++n}`, from: 'ana@acme.aimaestro.local', to: `${agent.name}@acme.aimaestro.local`,
    subject: 'hello', priority: 'normal', timestamp: new Date().toISOString(), signature: '', ...(extra.envelope || {}),
  }
  const payload = extra.payload || { type: 'notification', message: 'hi' }
  return deliverRouted({
    envelope, body: { to: envelope.to, subject: 'hello', payload } as any, senderName: 'ana',
    forwardedFrom: null, isMeshForwarded: false, fromThisHost: true, personSender: null,
    verification: { state: 'unsigned', trust: 'untrusted' } as any, recipientName: agent.name, resolvedHostId: 'mac', resolvedAgentId: agent.id,
    ...(extra.routed || {}),
  })
}
const relayDir = (id: string) => path.join(home, '.agent-messaging', 'relay', id)
const entryOf = (agentId: string, id: string) => JSON.parse(fs.readFileSync(path.join(relayDir(agentId), `${id}.json`), 'utf8'))

describe('a message to a remote agent is queued, never delivered', () => {
  const remoteKey = createApiKey('remote-uuid', 'acme', 'rita@acme.aimaestro.local')
  const otherKey = createApiKey('local-uuid', 'acme', 'lou@acme.aimaestro.local')
  const auth = (k: string) => `Bearer ${k}`

  beforeEach(() => { fs.rmSync(path.join(home, '.agent-messaging'), { recursive: true, force: true }) })
  afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

  it('the route answers queued and writes nothing to the host inbox', async () => {
    expect(os.homedir()).toBe(home)
    const r = await routed(agents.remote)
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ status: 'queued', method: 'relay' })
    expect((r.data as any).status).not.toBe('delivered')
    expect(filesUnder(inboxOf('remote-uuid'))).toEqual([])
  })

  it('the agent pulls it with its own key, acknowledges it, and a second pull returns nothing', async () => {
    const r = await routed(agents.remote)
    const id = (r.data as any).id
    const first = listPendingMessages(auth(remoteKey))
    expect(first.status).toBe(200)
    expect((first.data as any).messages.map((m: any) => m.id)).toEqual([id])
    expect((first.data as any).messages[0].envelope.to).toBe('rita@acme.aimaestro.local')
    expect(acknowledgePendingMessage(auth(remoteKey), id).status).toBe(200)
    expect((listPendingMessages(auth(remoteKey)).data as any).messages).toEqual([])
  })

  it('the batch acknowledgement removes the pulled messages', async () => {
    const a = (await routed(agents.remote)).data as any
    const b = (await routed(agents.remote)).data as any
    expect((batchAcknowledgeMessages(auth(remoteKey), [a.id, b.id]).data as any).acknowledged).toBe(2)
    expect((listPendingMessages(auth(remoteKey)).data as any).count).toBe(0)
  })

  it('a wrong key gets nothing and cannot acknowledge', async () => {
    const id = ((await routed(agents.remote)).data as any).id
    expect(listPendingMessages(auth('amp_live_sk_' + 'f'.repeat(64))).status).toBe(401)
    expect(listPendingMessages(null).status).toBe(401)
    // Another agent's valid key sees only its own queue
    expect((listPendingMessages(auth(otherKey)).data as any).messages).toEqual([])
    expect(acknowledgePendingMessage(auth(otherKey), id).status).toBe(404)
    // and cannot reach the remote agent's queue by a path in the id
    expect(acknowledgePendingMessage(auth(otherKey), `../remote-uuid/${id}`).status).toBe(404)
    expect((listPendingMessages(auth(remoteKey)).data as any).messages.map((m: any) => m.id)).toEqual([id])
  })

  it('deliver() refuses a remote agent, so no path can report delivered', async () => {
    const r = await deliver({
      envelope: { version: 'amp/0.1', id: 'msg_guard_1', from: 'ana@acme.aimaestro.local', to: 'rita@acme.aimaestro.local', subject: 's', priority: 'normal', timestamp: new Date().toISOString(), signature: '' } as any,
      payload: { type: 'notification', message: 'hi' } as any,
      recipientAgentName: 'rita', recipientAgentId: 'remote-uuid', senderName: 'ana', subject: 's', priority: 'normal', messageType: 'notification',
    } as any)
    expect(r.delivered).toBe(false)
    expect(r.error).toMatch(/remote agent/)
    expect(filesUnder(inboxOf('remote-uuid'))).toEqual([])
  })

  it('the entry keeps the trust deliver() would give: verification, operator, the checked key', async () => {
    const verified = { state: 'verified', trust: 'verified', method: 'mesh-forwarded', payload_sha256: 'h', checked_at: 't' }
    const mesh = await routed(agents.remote, { routed: { isMeshForwarded: true, fromThisHost: false, forwardedFrom: 'mini', checkKeyHex: 'cd'.repeat(32), verification: { ...verified } } })
    const m = entryOf('remote-uuid', (mesh.data as any).id)
    expect(m.sender_public_key).toBe('cd'.repeat(32))
    expect(m.verification).toMatchObject({ state: 'verified', trust: 'verified' })
    expect(m.operator).toBe(false)
    // The recipient's manager: operator authority is kept, with the person's device key
    const person = await routed(agents.remote, { routed: { personSender: 'juan', personKeyHex: 'ef'.repeat(32), checkKeyHex: 'ef'.repeat(32), verification: { ...verified, method: 'route', sender_kind: 'person', person_id: 'juan' } } })
    const p = entryOf('remote-uuid', (person.data as any).id)
    expect(p.operator).toBe(true)
    expect(p.verification).toMatchObject({ operator: true, sender_kind: 'person' })
    expect(p.sender_public_key).toBe('ef'.repeat(32))
    // Anyone else's person message is data, not an instruction, and carries no key (deliver() gets none)
    const other = await routed(agents.remote, { routed: { personSender: 'zoe', personKeyHex: 'ab'.repeat(32), checkKeyHex: 'ab'.repeat(32), verification: { ...verified, sender_kind: 'person', person_id: 'zoe' } } })
    const o = entryOf('remote-uuid', (other.data as any).id)
    expect(o.operator).toBe(false)
    expect(o.sender_public_key).toBe('')
  })

  it('an unsigned mesh forward stores no key: having a key never means more than deliver() gives', async () => {
    const r = await routed(agents.remote, { routed: { isMeshForwarded: true, fromThisHost: false, forwardedFrom: 'mini', checkKeyHex: 'cd'.repeat(32), verification: { state: 'unsigned', trust: 'untrusted' } } })
    expect(entryOf('remote-uuid', (r.data as any).id).sender_public_key).toBe('')
  })

  it('a full queue is 503 recipient_queue_full on the existing relay paths too (recipient on an unknown host)', async () => {
    const ghost = { id: 'ghost-uuid', name: 'gus' }
    const viaGhost = () => routed(ghost, { routed: { resolvedHostId: 'gone-host' } })
    for (let i = 0; i < 3; i++) expect((await viaGhost()).data).toMatchObject({ status: 'queued', method: 'relay' })
    const full = await viaGhost()
    expect(full.status).toBe(503)
    expect(full.data).toMatchObject({ error: 'recipient_queue_full', message: expect.stringMatching(/relay queue is full/), details: { limit: 'messages', max: 3 } })
  })

  it('expires_at: the entry is capped at the TTL, the envelope keeps what the sender wrote', async () => {
    const week = Date.now() + 7 * 24 * 60 * 60 * 1000
    for (const asked of ['not-a-date', '9999-12-31T00:00:00Z']) {
      const r = await routed(agents.remote, { envelope: { expires_at: asked } })
      expect(r.status).toBe(200)
      const e = entryOf('remote-uuid', (r.data as any).id)
      expect(e.envelope.expires_at).toBe(asked)
      expect(Math.abs(new Date(e.expires_at).getTime() - week)).toBeLessThan(60_000)
    }
    const soon = new Date(Date.now() + 3_600_000).toISOString()
    const r = await routed(agents.remote, { envelope: { expires_at: soon } })
    expect(entryOf('remote-uuid', (r.data as any).id).expires_at).toBe(soon)
  })

  it('a full queue refuses with recipient_queue_full (count and size), and stores nothing', async () => {
    for (let i = 0; i < 3; i++) expect((await routed(agents.remote)).status).toBe(200)
    const full = await routed(agents.remote)
    expect(full.status).toBe(503)
    expect((full.data as any).error).toBe('recipient_queue_full')
    expect(fs.readdirSync(relayDir('remote-uuid')).length).toBe(3)
    fs.rmSync(relayDir('remote-uuid'), { recursive: true, force: true })
    const big = await routed(agents.remote, { payload: { type: 'notification', message: 'x'.repeat(250_000) } })
    expect(big.status).toBe(503)
    expect((big.data as any).details).toMatchObject({ limit: 'bytes' })
  })

  it('expired entries are cleaned on queue, not only on pull', async () => {
    const dir = relayDir('fresh-uuid')
    fs.mkdirSync(dir, { recursive: true })
    for (let i = 0; i < 3; i++) {
      fs.writeFileSync(path.join(dir, `msg_old_${i}.json`), JSON.stringify({ id: `msg_old_${i}`, expires_at: '2000-01-01T00:00:00Z' }))
    }
    const r = await routed(agents.fresh)
    expect(r.status).toBe(200)
    expect(fs.readdirSync(dir)).toEqual([`${(r.data as any).id}.json`])
  })

  it('a local agent is unchanged: delivered to its host inbox, nothing queued', async () => {
    const r = await routed(agents.local)
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ status: 'delivered', method: 'local' })
    expect(filesUnder(inboxOf('local-uuid')).length).toBe(1)
    expect((listPendingMessages(auth(otherKey)).data as any).messages).toEqual([])
  })
})
