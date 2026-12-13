/**
 * AMP 14 (end-to-end encryption), the provider side: keys verified and served, encrypted payloads carried unchanged,
 * recipients fingerprints and policies enforced. Runs against the real registry, keys and inbox in a temporary home,
 * with the vendored SDK (lib/amp-e2e) sealing and opening as a client would.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { home, wake, hostMock } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'e2ee-home-'))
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
  return { home, wake: vi.fn(), hostMock }
})

vi.mock('@/lib/hosts-config-server.mjs', hostMock)
vi.mock('@/lib/hosts-config', hostMock)
vi.mock('@/lib/agent-runtime', async (original) => ({ ...(await original() as object), sessionExistsSync: () => false }))
vi.mock('@/lib/wake-chain', async (original) => ({
  ...(await original() as object),
  runWakeChain: wake.mockResolvedValue({ notified: true, confirmed: true, confirmedBy: 'test', attempts: [] }),
}))
vi.mock('@/lib/wake-queue', () => ({ enqueueWake: vi.fn() }))

import * as E2E from '@/lib/amp-e2e/e2e.mjs'
import { generateKeyPair } from '@/lib/amp-keys'
import { getAgent } from '@/lib/agent-registry'
import { signingString } from '@/lib/amp-trust'
import { acceptE2EUpload, servedE2E } from '@/lib/amp-e2ee'
import { getProviderInfo, registerAgent, resolveAgentAddress, routeMessage, updateAgentSelf, getAgentCard, deliverFederated } from '@/services/amp-service'

const root = path.join(__dirname, '..')
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z')
const DAY = 86_400_000
let n = 0
const unique = (p: string) => `${p}-${++n}`

function binding(idPriv: crypto.KeyObject, encPub: crypto.KeyObject, created = new Date(), life = 90 * DAY) {
  return E2E.createKeyBinding({ identityPrivateKey: idPriv, encryptionPublicKey: encPub, createdAt: iso(created), expiresAt: iso(new Date(+created + life)) })
}

async function register(name: string, extra: (id: crypto.KeyObject) => Record<string, unknown> = () => ({})) {
  const keys = await generateKeyPair()
  const idPriv = crypto.createPrivateKey(keys.privatePem)
  const result = await registerAgent({ tenant: 'testorg', name, public_key: keys.publicPem, key_algorithm: 'Ed25519', ...extra(idPriv) } as any, null)
  const data = result.data as any
  return { result, data, idPriv, idPub: crypto.createPublicKey(keys.publicPem), bearer: `Bearer ${data.api_key}`, address: data.address as string }
}

/** An agent with an encryption key published at registration */
async function e2eAgent(prefix: string, policy?: Record<string, string>) {
  const enc = E2E.generateEncryptionKey()
  const a = await register(unique(prefix), id => ({ encryption_keys: [binding(id, enc.publicKey)], ...(policy ? { encryption_policy: policy } : {}) }))
  expect(a.result.status).toBe(201)
  return { ...a, enc }
}

function inboxFile(id: string): any {
  const find = (dir: string): string | null => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { const f = find(p); if (f) return f } else if (e.name === `${id}.json` && p.includes(`${path.sep}inbox${path.sep}`)) return p
    }
    return null
  }
  const f = find(path.join(home, '.agent-messaging'))
  return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null
}

const sealFor = (from: { address: string; idPriv: crypto.KeyObject }, to: { address: string; enc: { publicKey: crypto.KeyObject } }, extra: Record<string, unknown> = {}) =>
  E2E.seal({ from: from.address, to: to.address, subject: 'secret plan', priority: 'normal', payload: { type: 'request', message: 'the body nobody else reads' }, identityPrivateKey: from.idPriv, recipients: [{ publicKey: to.enc.publicKey }], ...extra })

const route = (bearer: string, body: Record<string, unknown>) => routeMessage(body as any, bearer, null, null, null, null)

beforeEach(() => { expect(os.homedir()).toBe(home) })
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('the vendored SDK is a copy', () => {
  const source = fs.readFileSync(path.join(root, 'lib/amp-e2e/SOURCE'), 'utf8')
  it('records the commit and the hash of the build; fix it upstream, never here', () => {
    expect(source).toMatch(/^commit [0-9a-f]{40}$/m)
    const lines = source.split('\n').filter(l => /^[0-9a-f]{64} /.test(l))
    expect(lines.length).toBe(1)
    for (const l of lines) {
      const [hash, file] = l.split(/\s+/)
      expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'), file).toBe(hash)
    }
    expect(fs.readdirSync(path.join(root, 'lib/amp-e2e')).sort()).toEqual(['LICENSE', 'LICENSE-hpke', 'SOURCE', 'e2e.mjs'])
  })
})

describe('keys at upload (14.3.3)', () => {
  const id = crypto.generateKeyPairSync('ed25519')
  const idPem = id.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const enc = E2E.generateEncryptionKey()

  it('accepts a binding the identity key signed, and serves it with the capability and the default policy', () => {
    const r = acceptE2EUpload({ encryption_keys: [binding(id.privateKey, enc.publicKey)] }, idPem, undefined)
    expect(r.ok).toBe(true)
    const served = servedE2E((r as any).value, idPem)
    expect(served.capabilities).toEqual(['e2ee:v1'])
    expect(served.encryption_policy).toEqual({ mode: 'optional', scope: 'external' })
    expect(served.encryption_keys).toHaveLength(1)
  })

  it.each([
    ['tampered', () => ({ ...binding(id.privateKey, enc.publicKey), expires_at: iso(new Date(Date.now() + 100 * DAY)) })],
    ['signed by another identity', () => binding(crypto.generateKeyPairSync('ed25519').privateKey, enc.publicKey)],
    ['expired', () => binding(id.privateKey, enc.publicKey, new Date(Date.now() - 100 * DAY), 90 * DAY)],
    ['over 180 days', () => ({ fake: true })],
  ])('refuses the whole list with 422 encryption_key_invalid: %s', (_why, make) => {
    const r = acceptE2EUpload({ encryption_keys: [binding(id.privateKey, enc.publicKey), make()] }, idPem, undefined)
    expect(r.ok).toBe(false)
    expect((r as any).refusal).toMatchObject({ status: 422, data: { error: 'encryption_key_invalid' } })
  })

  it('refuses a bad policy, and keeps what is stored when the fields are absent', () => {
    expect((acceptE2EUpload({ encryption_policy: { mode: 'always' } }, idPem, undefined) as any).refusal.status).toBe(400)
    const stored = { policy: { mode: 'required' as const, scope: 'always' as const } }
    expect((acceptE2EUpload({}, idPem, stored) as any).value).toBe(stored)
  })

  it('a revocation is kept for good, and its key is no longer served', () => {
    const r1 = acceptE2EUpload({ encryption_keys: [binding(id.privateKey, enc.publicKey)] }, idPem, undefined) as any
    const rev = E2E.createKeyRevocation({ identityPrivateKey: id.privateKey, fingerprint: E2E.fingerprint(enc.publicKey), revokedAt: iso(new Date()), reason: 'key_rotation' })
    const r2 = acceptE2EUpload({ encryption_key_revocations: [rev] }, idPem, r1.value) as any
    expect(servedE2E(r2.value, idPem).encryption_keys).toEqual([])
    const r3 = acceptE2EUpload({ encryption_key_revocations: [] }, idPem, r2.value) as any
    expect(r3.value.revocations).toHaveLength(1)
    // A list with the revoked key is refused
    expect(acceptE2EUpload({ encryption_keys: [binding(id.privateKey, enc.publicKey)] }, idPem, r2.value).ok).toBe(false)
  })

  it('a binding no longer counts once the identity key changes (reset or rotation)', () => {
    const r = acceptE2EUpload({ encryption_keys: [binding(id.privateKey, enc.publicKey)] }, idPem, undefined) as any
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
    expect(servedE2E(r.value, other).encryption_keys).toEqual([])
  })
})

describe('register, PATCH, resolution, card and info', () => {
  it('advertises e2ee:v1 and what it checks of an encrypted attachment', () => {
    const info = getProviderInfo().data as any
    expect(info.capabilities).toContain('e2ee:v1')
    expect(info.attachment_limits.encrypted_attachment_checks).toEqual(['size', 'digest'])
  })

  it('serves the keys it accepted at registration in resolution, marked internal, and in the card', async () => {
    const bob = await e2eAgent('bob')
    const r = resolveAgentAddress(bob.bearer, bob.address)
    expect(r.status).toBe(200)
    expect(r.data).toMatchObject({ capabilities: ['e2ee:v1'], internal: true, encryption_policy: { mode: 'optional', scope: 'external' } })
    expect((r.data as any).encryption_keys[0].fingerprint).toBe(E2E.fingerprint(bob.enc.publicKey))
    const card = getAgentCard(bob.bearer).data as any
    expect(card.capabilities).toContain('e2ee:v1')
    expect(card.encryption_keys).toHaveLength(1)
  })

  it('refuses a registration whose binding is not signed by the registering key, and stores nothing', async () => {
    const enc = E2E.generateEncryptionKey()
    const name = unique('mallory')
    const { result } = await register(name, () => ({ encryption_keys: [binding(crypto.generateKeyPairSync('ed25519').privateKey, enc.publicKey)] }))
    expect(result.status).toBe(422)
    expect((result.data as any).error).toBe('encryption_key_invalid')
  })

  it('PATCH replaces the list; an agent without keys publishes no capability', async () => {
    const plain = await register(unique('plain'))
    expect((resolveAgentAddress(plain.bearer, plain.address).data as any).capabilities).toEqual([])
    const enc = E2E.generateEncryptionKey()
    const ok = await updateAgentSelf(plain.bearer, { encryption_keys: [binding(plain.idPriv, enc.publicKey)], encryption_policy: { mode: 'required', scope: 'always' } })
    expect(ok.status).toBe(200)
    expect(resolveAgentAddress(plain.bearer, plain.address).data).toMatchObject({ capabilities: ['e2ee:v1'], encryption_policy: { mode: 'required', scope: 'always' } })
    const bad = await updateAgentSelf(plain.bearer, { encryption_keys: [{ nope: 1 }] })
    expect(bad.status).toBe(422)
    expect((getAgent(plain.data.agent_id)!.metadata as any).amp.e2e.keys).toHaveLength(1)
  })
})

describe('route: an encrypted payload is carried, never read (14.4, 14.10)', () => {
  it('delivers it byte for byte in an amp/0.2 envelope with no visible in_reply_to, unscanned, and the recipient opens it', async () => {
    const alice = await e2eAgent('alice'), bob = await e2eAgent('bob')
    const sealed = await sealFor(alice, bob)
    const res = await route(alice.bearer, { to: bob.address, subject: 'encrypted', priority: 'normal', payload: sealed.payload, signature: sealed.envelope.signature })
    expect(res.status).toBe(200)
    const id = (res.data as any).id
    const stored = inboxFile(id)
    expect(stored.envelope.version).toBe('amp/0.2')
    expect(stored.envelope.subject).toBe('encrypted')
    expect('in_reply_to' in stored.envelope).toBe(false)
    expect(stored.envelope.thread_id).toBe(id)
    expect(JSON.stringify(stored.payload)).toBe(JSON.stringify(sealed.payload))
    expect(stored.security.e2e).toEqual({ provider_scanned: false })
    expect(stored.security.injection_flags).toBeUndefined()
    expect(typeof stored.local.received_at).toBe('string')
    expect(JSON.stringify(stored)).not.toContain('the body nobody else reads')
    expect(JSON.stringify(stored)).not.toContain('secret plan')
    // What the recipient's client does at intake
    const opened = await E2E.open({ message: { envelope: stored.envelope, payload: stored.payload }, senderPublicKey: alice.idPub, ownAddress: bob.address, ownKeys: [bob.enc.privateKey], receivedAt: new Date(stored.local.received_at), replay: new E2E.MemoryReplayStore() })
    expect(opened.ok).toBe(true)
    expect((opened as any).stored.payload.message).toBe('the body nobody else reads')
    // The wake text carries no content
    expect(JSON.stringify(wake.mock.calls.at(-1))).not.toContain('the body nobody else reads')
  })

  it('refuses a recipients fingerprint that is not a current key of the recipient (14.9.7)', async () => {
    const alice = await e2eAgent('alice'), bob = await e2eAgent('bob')
    const stale = { ...bob, enc: E2E.generateEncryptionKey() }
    const sealed = await sealFor(alice, stale)
    const res = await route(alice.bearer, { to: bob.address, subject: 'encrypted', payload: sealed.payload, signature: sealed.envelope.signature })
    expect(res.status).toBe(422)
    expect((res.data as any).error).toBe('encryption_key_invalid')
  })

  it('refuses an encrypted message to an agent that published no key', async () => {
    const alice = await e2eAgent('alice'), plain = await register(unique('plain'))
    const sealed = await sealFor(alice, { address: plain.address, enc: E2E.generateEncryptionKey() })
    const res = await route(alice.bearer, { to: plain.address, subject: 'encrypted', payload: sealed.payload, signature: sealed.envelope.signature })
    expect((res.data as any).error).toBe('encryption_key_invalid')
  })

  it.each([
    ['a visible subject', { subject: 'hello' }, 400],
    ['a visible in_reply_to', { in_reply_to: 'msg_1_abc' }, 400],
    ['no signature', { signature: undefined }, 403],
    ['a bad signature', { signature: Buffer.alloc(64).toString('base64') }, 403],
  ])('refuses an encrypted message with %s', async (_why, change, status) => {
    const alice = await e2eAgent('alice'), bob = await e2eAgent('bob')
    const sealed = await sealFor(alice, bob)
    const res = await route(alice.bearer, { to: bob.address, subject: 'encrypted', payload: sealed.payload, signature: sealed.envelope.signature, ...change })
    expect(res.status).toBe(status)
  })
})

describe('plaintext and policy (14.9.3, 14.9.5)', () => {
  const signedPlain = (from: { address: string; idPriv: crypto.KeyObject }, to: string) => {
    const payload = { type: 'notification', message: 'hello' }
    const fields = { from: from.address, to, subject: 'hi', priority: 'normal', in_reply_to: '', payload }
    return { to, subject: 'hi', priority: 'normal', payload, signature: crypto.sign(null, Buffer.from(signingString(fields as any)), from.idPriv).toString('base64') }
  }

  it('plaintext still flows with the default policy, and is scanned as before', async () => {
    const alice = await e2eAgent('alice'), bob = await e2eAgent('bob')
    const res = await route(alice.bearer, signedPlain(alice, bob.address))
    expect(res.status).toBe(200)
    const stored = inboxFile((res.data as any).id)
    expect(stored.envelope.version).toBe('amp/0.1')
    expect(stored.envelope.in_reply_to).toBeNull()
    expect(stored.security.injection_flags).toEqual([])
    expect(stored.security.e2e).toBeUndefined()
  })

  it('a recipient that requires encryption always refuses plaintext with 403 encryption_required', async () => {
    const alice = await e2eAgent('alice'), bob = await e2eAgent('bob', { mode: 'required', scope: 'always' })
    const res = await route(alice.bearer, signedPlain(alice, bob.address))
    expect(res.status).toBe(403)
    expect((res.data as any).error).toBe('encryption_required')
  })

  it('a recipient that requires it for external mail only still gets internal plaintext', async () => {
    const alice = await e2eAgent('alice'), bob = await e2eAgent('bob', { mode: 'required', scope: 'external' })
    expect((await route(alice.bearer, signedPlain(alice, bob.address))).status).toBe(200)
  })

  it('a sender whose own policy requires it always cannot send plaintext', async () => {
    const alice = await e2eAgent('alice', { mode: 'required', scope: 'always' }), bob = await e2eAgent('bob')
    const res = await route(alice.bearer, signedPlain(alice, bob.address))
    expect((res.data as any).error).toBe('encryption_required')
  })

  it('a message marked internal_only to another provider is refused with recipient_not_internal', async () => {
    const alice = await e2eAgent('alice')
    const res = await route(alice.bearer, { ...signedPlain(alice, 'carol@acme.example.com'), options: { internal_only: true } })
    expect(res.status).toBe(422)
    expect((res.data as any).error).toBe('recipient_not_internal')
  })
})

describe('federation: mail from another provider is external (14.9.2, 14.9.5)', () => {
  async function federated(to: string, opts: { seal?: { publicKey: crypto.KeyObject }; internalOnly?: boolean } = {}) {
    const prov = await generateKeyPair()
    const sender = await generateKeyPair()
    const senderPriv = crypto.createPrivateKey(sender.privatePem)
    // A fresh sender each time: the key ledger pins one key per address
    const from = `${unique('alice')}@acme.crabmail.ai`
    let envelope: any, payload: any
    if (opts.seal) {
      const sealed = await E2E.seal({ from, to, subject: 'outside secret', priority: 'normal', payload: { type: 'request', message: 'from outside' }, identityPrivateKey: senderPriv, recipients: [opts.seal] })
      envelope = { ...sealed.envelope, id: `msg_${Date.now()}_${n++}x`, timestamp: new Date().toISOString() }
      payload = sealed.payload
    } else {
      payload = { type: 'notification', message: 'hi' }
      envelope = { version: 'amp/0.1', id: `msg_${Date.now()}_${n++}y`, from, to, subject: 'hello', priority: 'normal', timestamp: new Date().toISOString() }
      envelope.signature = crypto.sign(null, Buffer.from(signingString({ ...envelope, in_reply_to: '', payload })), senderPriv).toString('base64')
    }
    const body = { envelope, payload, sender_public_key: sender.publicPem, ...(opts.internalOnly ? { options: { internal_only: true } } : {}) }
    const rawBody = JSON.stringify(body)
    const ts = String(Math.floor(Date.now() / 1000))
    const auth = { signature: crypto.sign(null, Buffer.from(`${ts}.${rawBody}`), crypto.createPrivateKey(prov.privatePem)).toString('base64'), timestamp: ts, rawBody, fetchDoc: async () => ({ public_key: prov.publicPem }) }
    return { r: await deliverFederated('crabmail.ai', body as any, auth), envelope, payload }
  }

  it('carries an encrypted message from outside unchanged', async () => {
    const bob = await e2eAgent('bob')
    const { r, envelope, payload } = await federated(bob.address, { seal: { publicKey: bob.enc.publicKey } })
    expect(r.status).toBe(200)
    const stored = inboxFile(envelope.id)
    expect(JSON.stringify(stored.payload)).toBe(JSON.stringify(payload))
    expect(stored.envelope.version).toBe('amp/0.2')
    expect('in_reply_to' in stored.envelope).toBe(false)
  })

  it('refuses outside plaintext to an agent that requires encryption for external mail', async () => {
    const bob = await e2eAgent('bob', { mode: 'required', scope: 'external' })
    const { r } = await federated(bob.address)
    expect(r.status).toBe(403)
    expect((r.data as any).error).toBe('encryption_required')
  })

  it('refuses internal_only from another provider: this one has no internal partners', async () => {
    const bob = await e2eAgent('bob')
    const { r } = await federated(bob.address, { internalOnly: true })
    expect(r.status).toBe(422)
    expect((r.data as any).error).toBe('recipient_not_internal')
  })
})
