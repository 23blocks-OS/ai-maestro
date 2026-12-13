/**
 * AMP 14 across the mesh: resolution of an agent that lives on another host of this mesh is answered by that host,
 * so a sender here gets its encryption keys; a forwarded request is answered for local agents only, never fanned out.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import fs from 'node:fs'

const { home, meshLookup, hostMock } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'e2ee-mesh-'))
  process.env.HOME = home
  const peer = { id: 'peer-host', name: 'peer-host', url: 'http://peer-host:23000', enabled: true }
  const hostMock = async (original: () => Promise<unknown>) => ({
    ...(await original() as object),
    getOrganization: () => 'testorg',
    getSelfHostId: () => 'test-host',
    getSelfHost: () => ({ id: 'test-host', name: 'test-host', url: 'http://test-host:23000' }),
    getPeerHosts: () => [peer],
    getHostById: (id: string) => (id === 'peer-host' ? peer : null),
    isSelf: (id: string) => id === 'test-host',
  })
  return { home, meshLookup: vi.fn(), hostMock }
})

vi.mock('@/lib/hosts-config-server.mjs', hostMock)
vi.mock('@/lib/hosts-config', hostMock)
vi.mock('@/lib/agent-registry', async (original) => ({ ...(await original() as object), checkMeshAgentExists: meshLookup }))

import { registerAgent, resolveAgentAddressInMesh, routeMessage } from '@/services/amp-service'
import * as E2E from '@/lib/amp-e2e/e2e.mjs'
import crypto from 'node:crypto'
import { generateKeyPair } from '@/lib/amp-keys'

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  meshLookup.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(home, { recursive: true, force: true }) })

describe('resolution across the mesh', () => {
  it('an agent here resolving an agent of another host gets that host\'s answer, internal as it says', async () => {
    const keys = await generateKeyPair()
    const reg = await registerAgent({ tenant: 'testorg', name: 'asker', public_key: keys.publicPem, key_algorithm: 'Ed25519' } as any, null)
    const bearer = `Bearer ${(reg.data as any).api_key}`
    meshLookup.mockResolvedValue({ exists: true, host: 'peer-host', checkedHosts: [], failedHosts: [] })
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ address: 'bob@testorg.aimaestro.local', public_key: 'PEM', encryption_keys: [{ fingerprint: 'SHA256:x' }], capabilities: ['e2ee:v1'], internal: true }), { status: 200 }))
    const r = await resolveAgentAddressInMesh(bearer, 'bob@testorg.aimaestro.local')
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ address: 'bob@testorg.aimaestro.local', capabilities: ['e2ee:v1'], internal: true })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://peer-host:23000/api/v1/agents/resolve/bob%40testorg.aimaestro.local')
    expect(init.headers['X-Forwarded-From']).toBe('test-host')
    // `internal` only when the host that serves the address says so
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ address: 'bob@other.example', public_key: 'PEM' }), { status: 200 }))
    expect((await resolveAgentAddressInMesh(bearer, 'bob@other.example')).data).not.toHaveProperty('internal')
    // A peer that cannot answer leaves the local 404
    fetchMock.mockResolvedValue(new Response('{}', { status: 401 }))
    expect((await resolveAgentAddressInMesh(bearer, 'bob@testorg.aimaestro.local')).status).toBe(404)
  })

  it('a request another host forwards is answered for local agents only, never fanned out again', async () => {
    meshLookup.mockResolvedValue({ exists: true, host: 'peer-host', checkedHosts: [], failedHosts: [] })
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ address: 'bob@testorg.aimaestro.local', public_key: 'PEM', encryption_keys: [{ fingerprint: 'SHA256:x' }], capabilities: ['e2ee:v1'] }), { status: 200 }))
    // The caller here is a host request (no agent key): it is answered for local agents only
    const viaHost = await resolveAgentAddressInMesh(null, 'bob@testorg.aimaestro.local', 'peer-host', true)
    expect(viaHost.status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('refuses a forwarded request from a host it does not know, or one that did not pass the gate', async () => {
    expect((await resolveAgentAddressInMesh(null, 'bob@testorg.aimaestro.local', 'stranger', true)).status).toBe(401)
    expect((await resolveAgentAddressInMesh(null, 'bob@testorg.aimaestro.local', 'peer-host', false)).status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('route across the mesh (review findings)', () => {
  const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')
  async function agent(name: string, policy?: Record<string, string>) {
    const keys = await generateKeyPair()
    const idPriv = crypto.createPrivateKey(keys.privatePem)
    const enc = E2E.generateEncryptionKey()
    const b = E2E.createKeyBinding({ identityPrivateKey: idPriv, encryptionPublicKey: enc.publicKey, createdAt: iso(new Date()), expiresAt: iso(new Date(Date.now() + 30 * 86_400_000)) })
    const reg = await registerAgent({ tenant: 'testorg', name, public_key: keys.publicPem, key_algorithm: 'Ed25519', encryption_keys: [b], ...(policy ? { encryption_policy: policy } : {}) } as any, null)
    return { bearer: `Bearer ${(reg.data as any).api_key}`, address: (reg.data as any).address as string, idPriv }
  }

  it('a sender merely named _provider gets no exemption from a recipient that requires encryption', async () => {
    const strict = await agent('strict', { mode: 'required', scope: 'always' })
    meshLookup.mockResolvedValue({ exists: true, host: 'test-host', checkedHosts: [], failedHosts: [] })
    const r = await routeMessage({ from: '_provider@peer-host.aimaestro.local', to: strict.address, subject: 'notice', payload: { type: 'system', message: 'forged' } } as any, null, 'peer-host', null, null, null, undefined, true)
    expect(r.status).toBe(403)
    expect((r.data as any).error).toBe('encryption_required')
  })

  it('a refusal from the host that holds the recipient reaches the sender, never "queued"', async () => {
    const sender = await agent('sender')
    meshLookup.mockResolvedValue({ exists: true, host: 'peer-host', agent: { id: 'remote-bob' }, checkedHosts: [], failedHosts: [] })
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'encryption_key_invalid', message: 'stale key' }), { status: 422 }))
    const sealed = await E2E.seal({ from: sender.address, to: 'bob@testorg.aimaestro.local', subject: 's', priority: 'normal', payload: { type: 'request', message: 'm' }, identityPrivateKey: sender.idPriv, recipients: [{ publicKey: E2E.generateEncryptionKey().publicKey }] })
    const r = await routeMessage({ to: 'bob@testorg.aimaestro.local', subject: 'encrypted', payload: sealed.payload, signature: sealed.envelope.signature } as any, sender.bearer, null, null, null, null)
    expect(r.status).toBe(422)
    expect((r.data as any).error).toBe('encryption_key_invalid')
  })
})

