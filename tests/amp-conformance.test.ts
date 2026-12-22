import { it, vi, describe, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The protocol's own federation tests (agentmessaging/protocol tests/conformance), unchanged, against AI Maestro:
// real registry, keys, relay queue and replay memory in a temporary home. They use node:test; here each test() is a
// vitest it(). Only the peer's key lookup (no such domain exists) and DNS are answered by the test.
vi.mock('node:test', () => {
  const run = (name: string, fn: (t: { after: (f: () => unknown) => void }) => unknown) => it(name, async () => {
    const after: (() => unknown)[] = []
    try { await fn({ after: f => after.push(f) }) } finally { for (const f of after.reverse()) await f() }
  })
  return { default: Object.assign(run, { skip: (name: string) => it.skip(name, () => {}) }) }
})
const { home, hostMock } = vi.hoisted(() => {
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'amp-conformance-'))
  process.env.HOME = home
  process.env.AMP_RELAY_MAX_MESSAGES = '30'
  const hostMock = async (original: () => Promise<unknown>) => ({
    ...(await original() as object),
    getOrganization: () => 'testorg',
    getSelfHostId: () => 'test-host',
    getSelfHost: () => ({ id: 'test-host', name: 'test-host', url: 'http://test-host:23000' }),
    getPeerHosts: () => [],
    isSelf: (id: string) => id === 'test-host',
  })
  return { home, hostMock }
})
vi.mock('@/lib/hosts-config-server.mjs', hostMock)
vi.mock('@/lib/hosts-config', hostMock)
vi.mock('@/lib/agent-runtime', async (original) => ({ ...(await original() as object), sessionExistsSync: () => false }))
vi.mock('@/lib/wake-queue', () => ({ enqueueWake: vi.fn() }))

import dns from 'node:dns'
import { generateKeyPair } from '@/lib/amp-keys'
import { queueMessage } from '@/lib/amp-relay'
import { deleteAgent } from '@/lib/agent-registry'
import { registerAgent, deliverFederated, listPendingMessages } from '@/services/amp-service'
import { POST as postRoute } from '@/app/api/v1/route/route'
import { federationDeliverConformance } from './fixtures/amp-protocol/federation-deliver.mjs'
import { routeConformance } from './fixtures/amp-protocol/route.mjs'

if (os.homedir() !== home) throw new Error('not in the temporary home')
beforeEach(() => { vi.spyOn(dns.promises, 'resolveTxt').mockRejectedValue(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })) })
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

type Peer = { lookup: () => 'unavailable' | { keys: { pem: string }[] } }
async function makeProvider({ peer }: { peer?: Peer } = {}) {
  fs.rmSync(path.join(home, '.aimaestro'), { recursive: true, force: true })
  fs.rmSync(path.join(home, '.agent-messaging'), { recursive: true, force: true })
  const agents = new Map<string, { id: string; bearer: string }>()
  const pending = (address: string) => (listPendingMessages(agents.get(address)!.bearer, 100).data as any).messages as any[]
  return {
    async register(name: string, pem: string) {
      const r = await registerAgent({ tenant: 'testorg', name, public_key: pem, key_algorithm: 'Ed25519', kind: 'assistant' } as any, null)
      const d = r.data as any
      if (r.status !== 201) throw new Error(`register ${name}: ${JSON.stringify(d)}`)
      agents.set(d.address, { id: d.agent_id, bearer: `Bearer ${d.api_key}` })
      return { address: d.address as string, apiKey: d.api_key as string }
    },
    async addAgent(name: string) {
      return (await this.register(name, (await generateKeyPair()).publicPem)).address
    },
    async route({ headers, body }: { headers: Record<string, string>; body: string }) {
      const r = await postRoute(new Request('http://test-host/api/v1/route', {
        method: 'POST', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) }, body,
      }) as any)
      return { status: r.status, body: await r.json(), headers: Object.fromEntries(r.headers) }
    },
    read: async (address: string) => pending(address).map(m => ({ envelope: m.envelope, payload: m.payload, trust: m.verification?.trust })),
    async deliver({ headers, body }: { headers: Record<string, string>; body: string }) {
      const found = peer!.lookup()
      const r = await deliverFederated(headers['X-AMP-Provider'], JSON.parse(body), {
        signature: headers['X-AMP-Signature'], timestamp: headers['X-AMP-Timestamp'], rawBody: body,
        fetchDoc: async () => (found === 'unavailable' ? found : { public_key: found.keys[0].pem }),
      })
      return { status: r.status, body: r.data as any, headers: Object.fromEntries(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) }
    },
    inbox: async (address: string) => pending(address).map(m => m.id),
    trust: async (address: string, id: string) => pending(address).find(m => m.id === id)?.verification?.trust,
    remove: async (address: string) => { deleteAgent(agents.get(address)!.id) },
    fillQueue: async (address: string) => {
      for (let i = 0; i < 30; i++) {
        const id = `msg_1_full${i}`
        queueMessage(agents.get(address)!.id, { version: 'amp/0.1', id, from: 'x@y.z.example', to: address, subject: 's', priority: 'normal', timestamp: new Date().toISOString(), signature: '' } as any, { type: 'notification', message: 'm' } as any, '')
      }
    },
  }
}

describe('protocol conformance: AI Maestro receiving mail from another provider', () => {
  // AI Maestro has no paused or suspended agents
  federationDeliverConformance(makeProvider as any, { can: ['remove', 'fillQueue', 'trust'] } as any)
})

describe('protocol conformance: AI Maestro taking a message from its own agent', () => {
  routeConformance(makeProvider as any, { can: ['remove', 'fillQueue'] } as any)
})
