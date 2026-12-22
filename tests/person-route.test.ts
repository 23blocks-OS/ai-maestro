import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DeviceKey } from '@/lib/person-signing'

const deliverMock = vi.fn(async () => ({ delivered: true, notified: false }))
const keyMock = vi.fn<(keyId: string, via?: string | null) => Promise<DeviceKey | null>>()
const homeMock = vi.fn(async (_id: string) => null as { id: string; url: string } | null)
const saveMock = vi.fn()
const pushMock = vi.fn(async (_m: unknown) => {})
const fetchMock = vi.fn(async (_url: string, _init?: unknown) => new Response(JSON.stringify({ id: 'remote-id' }), { status: 200 }))
const bob = vi.hoisted(() => ({ id: 'bob-uuid', name: 'bob', sessions: [] as unknown[], humanManager: undefined as string | undefined }))
const people = vi.hoisted(() => new Set<string>())
// F042: this host's rules; empty (today's behaviour) unless a test sets them
const policyRules = vi.hoisted(() => [] as { from: string; to: string; allow: boolean; note?: string }[])
// F089: the outbox never writes under the real HOME here, and the directory starts empty (never the real file)
const enqueueMock = vi.hoisted(() => vi.fn())
vi.mock('@/lib/mesh-outbox', () => ({ enqueue: (i: unknown) => enqueueMock(i) }))
;(globalThis as any).__aimDirectory = {}
vi.mock('@/lib/policy', async (orig) => {
  const real = await orig<typeof import('@/lib/policy')>()
  return { ...real, loadPolicy: () => { const policy = real.compileV1(policyRules); return { file: 'policy.json', rules: policy.rules, policy } } }
})

vi.mock('@/lib/message-delivery', () => ({ deliver: (...a: unknown[]) => deliverMock(...(a as [])), deliversBySpec: () => false, pushBySpec: async () => null }))
vi.mock('@/lib/person-keys', () => ({ personKeyFor: (...a: [string, string?]) => keyMock(...a), personHostFor: (id: string) => homeMock(id) }))
vi.mock('@/lib/person-mailbox', () => ({ saveMessage: (...a: unknown[]) => saveMock(...a) }))
vi.mock('@/lib/push-expo', () => ({ pushMessage: (m: unknown) => pushMock(m) }))
const eventMock = vi.hoisted(() => vi.fn())
const addrWarn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/address-warnings', () => ({ recordAddressWarning: addrWarn }))
vi.mock('@/lib/webhook-service', async (orig) => ({ ...(await orig<Record<string, unknown>>()), emitPersonMessage: (m: unknown) => eventMock(m) }))
vi.mock('@/lib/people-registry', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getPerson: (id: string) => (people.has(id) ? { id, displayName: 'Ana' } : null) }))
vi.mock('@/lib/hosts-config-server.mjs', () => ({
  getSelfHostId: () => 'mac',
  getSelfHost: () => ({ id: 'mac', url: 'http://localhost:23000' }),
  // The hosts list includes this host itself, as hosts.json does
  getHostById: (id: string) => (id === 'mini' || id === 'mac' ? { id, name: id, url: `http://${id}:23000`, enabled: true } : undefined),
  isSelf: (id: string) => id === 'mac',
  getOrganization: () => 'acme',
}))
vi.mock('@/lib/agent-registry', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  return { ...real, checkMeshAgentExists: async (n: string) => (n === 'carol' ? { exists: true, host: 'mini', agent: { id: 'carol-uuid' } } : { exists: false }), loadAgents: () => [bob], getAgent: (id: string) => (id === 'bob-uuid' ? bob : null), getAgentByName: (n: string) => (n === 'bob' ? bob : null) }
})

import { signingString } from '@/lib/amp-trust'
import { routeMessage } from '@/services/amp-service'

// A person's message is checked with their device key, by every host, whoever forwarded it
const PERSON = '3f2a9c1e-0000-4000-8000-000000000001'
const FROM = `p-${PERSON}@acme.aimaestro.local`
const TO = 'bob@acme.aimaestro.local'
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
const RAW = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')
const active: DeviceKey = { keyId: 'k_phone', personId: PERSON, publicKey: RAW, status: 'active' }

function send(opts: { nonce?: string; tamper?: boolean; sentAt?: string; via?: string } = {}) {
  const payload: any = { type: 'request', message: 'Deploy staging', context: { sent_at: opts.sentAt ?? new Date().toISOString(), nonce: opts.nonce ?? crypto.randomBytes(16).toString('hex') } }
  const signature = crypto.sign(null, Buffer.from(signingString({ from: FROM, to: TO, subject: 'deploy', priority: 'normal', in_reply_to: '', payload })), privateKey).toString('base64')
  if (opts.tamper) payload.message = 'Deploy production'
  const body: any = { from: FROM, to: 'bob', subject: 'deploy', payload, priority: 'normal', signature, key_id: 'k_phone', sender_kind: 'person', _forwarded: { original_from: FROM, original_to: TO, forwarded_by: 'mini' } }
  return routeMessage(body, null, opts.via ?? 'mini', null, signature, null)
}

// An agent on the mesh host 'mini' writes to a person, signing with its own key
const agentKeys = crypto.generateKeyPairSync('ed25519')
function agentToPerson(person: string, sign = true) {
  const to = `p-${person}@acme.aimaestro.local`
  const payload = { type: 'response', message: 'Staging is deployed', context: null }
  const signature = sign ? crypto.sign(null, Buffer.from(signingString({ from: 'lola@acme.aimaestro.local', to, subject: 'Re: deploy', priority: 'normal', in_reply_to: '', payload })), agentKeys.privateKey).toString('base64') : undefined
  const body: any = { from: 'lola@acme.aimaestro.local', to: `p-${person}`, subject: 'Re: deploy', payload, priority: 'normal', signature,
    sender_public_key: agentKeys.publicKey.export({ format: 'pem', type: 'spki' }).toString(), _forwarded: { original_from: 'lola@acme.aimaestro.local', original_to: to, forwarded_by: 'mini' } }
  return routeMessage(body, null, 'mini', null, signature ?? null, null)
}

describe('a person\'s message through routeMessage', () => {
  let ledger: string
  beforeEach(() => {
    ledger = fs.mkdtempSync(path.join(os.tmpdir(), 'person-route-'))
    process.env.AIMAESTRO_KNOWN_KEYS_DIR = ledger
    deliverMock.mockClear()
    keyMock.mockReset().mockResolvedValue(active)
    homeMock.mockReset().mockResolvedValue(null)
    saveMock.mockClear(); pushMock.mockClear(); eventMock.mockClear(); people.clear()
    bob.humanManager = PERSON
    vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear()
  })
  afterEach(() => {
    delete process.env.AIMAESTRO_KNOWN_KEYS_DIR
    fs.rmSync(ledger, { recursive: true, force: true })
    vi.unstubAllGlobals()
  })

  it('is delivered verified, with the device key, looked up via the forwarding host', async () => {
    const r = await send()
    expect(r.status).toBe(200)
    expect(keyMock).toHaveBeenCalledWith('k_phone', 'mini')
    const call = (deliverMock.mock.calls[0] as any[])[0]
    expect(call.senderPublicKeyHex).toBe(Buffer.from(RAW, 'base64').toString('hex'))
    expect(call.verification).toMatchObject({ state: 'verified', sender_kind: 'person', person_id: PERSON, operator: true })
  })

  it('carries operator authority only to agents the person manages', async () => {
    bob.humanManager = 'someone-else'
    expect((await send()).status).toBe(200)
    const call = (deliverMock.mock.calls[0] as any[])[0]
    expect(call.senderPublicKeyHex).toBeUndefined()
    expect(call.verification).toMatchObject({ state: 'verified', sender_kind: 'person', operator: false })
  })

  it('is refused when replayed, changed, stale, or under a key that is not active or not theirs', async () => {
    const nonce = crypto.randomBytes(16).toString('hex')
    expect((await send({ nonce })).status).toBe(200)
    expect((await send({ nonce })).data).toMatchObject({ error: 'person_replay' })
    expect((await send({ tamper: true })).data).toMatchObject({ error: 'person_bad_signature' })
    expect((await send({ sentAt: new Date(Date.now() - 10 * 60_000).toISOString() })).data).toMatchObject({ error: 'person_stale' })
    keyMock.mockResolvedValue({ ...active, status: 'pending' })
    expect((await send()).data).toMatchObject({ error: 'person_pending' })
    keyMock.mockResolvedValue({ ...active, personId: 'someone-else' })
    expect((await send()).data).toMatchObject({ error: 'person_wrong_person' })
    keyMock.mockResolvedValue(null)
    expect((await send()).data).toMatchObject({ error: 'person_no_key' })
    expect(deliverMock).toHaveBeenCalledTimes(1)
  })
})

describe('a message to a person', () => {
  const ANA = '3f2a9c1e-0000-4000-8000-0000000000aa'
  let ledger: string
  beforeEach(() => {
    ledger = fs.mkdtempSync(path.join(os.tmpdir(), 'person-route-'))
    process.env.AIMAESTRO_KNOWN_KEYS_DIR = ledger
    deliverMock.mockClear(); saveMock.mockClear(); pushMock.mockClear(); people.clear()
    homeMock.mockReset().mockResolvedValue(null)
    keyMock.mockReset().mockResolvedValue(active)
    vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear()
  })
  afterEach(() => { delete process.env.AIMAESTRO_KNOWN_KEYS_DIR; fs.rmSync(ledger, { recursive: true, force: true }); vi.unstubAllGlobals() })

  it('lands in their mailbox here, verified, and pushes the message id to their phone', async () => {
    people.add(ANA)
    const r = await agentToPerson(ANA)
    expect(r.status).toBe(200)
    const [personId, m] = saveMock.mock.calls[0] as [string, any]
    expect(personId).toBe(ANA)
    expect(m).toMatchObject({ box: 'inbox', from: 'lola@acme.aimaestro.local', to: expect.stringMatching(`^p-${ANA}@`), sender_kind: 'agent', verified: true, status: 'unread' })
    expect(pushMock).toHaveBeenCalledWith(expect.objectContaining({ personId: ANA, messageId: m.id, agentAddress: 'lola@acme.aimaestro.local' }))
    // The webhook hears who and which message, nothing of what it says (F153)
    expect(eventMock.mock.calls).toEqual([[{ personId: ANA, messageId: m.id, from: 'lola@acme.aimaestro.local' }]])
    expect(deliverMock).not.toHaveBeenCalled()
  })

  it('is kept unverified when the agent did not sign it', async () => {
    people.add(ANA)
    await agentToPerson(ANA, false)
    expect((saveMock.mock.calls[0] as any[])[1]).toMatchObject({ verified: false })
  })

  it('stops at a forwarded host that does not hold the person, so mail never loops', async () => {
    homeMock.mockResolvedValue({ id: 'mini', url: 'http://mini:23000' })
    expect((await agentToPerson(ANA)).status).toBe(404)
    expect(homeMock).not.toHaveBeenCalled()
    expect(saveMock).not.toHaveBeenCalled()
  })

  it('when no host answers, the directory names the home; a home that is down gets it queued, not refused (B034)', async () => {
    const { syncLocal } = await import('@/lib/mesh-directory')
    const dir = (globalThis as any).__aimDirectory = {}
    syncLocal(dir, [{ type: 'person', id: ANA, values: { name: 'Ana', addresses: [`p-${ANA}@acme.aimaestro.local`] } }], 'mini')
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    enqueueMock.mockClear()
    const toAna = { from: FROM, to: `p-${ANA}@acme.aimaestro.local`, subject: 'hi', priority: 'normal' as const, payload: { type: 'request', message: 'hi', context: { sent_at: new Date().toISOString(), nonce: crypto.randomBytes(16).toString('hex') } } }
    const signature = crypto.sign(null, Buffer.from(signingString({ ...toAna, in_reply_to: '' })), privateKey).toString('base64')
    const r = await routeMessage({ ...toAna, signature, key_id: 'k_phone', sender_kind: 'person' } as any, null, 'mac', null, signature, null)
    ;(globalThis as any).__aimDirectory = {}
    expect(r).toMatchObject({ status: 200, data: { status: 'queued', method: 'mesh' } })
    expect((fetchMock.mock.calls[0] as any[])[0]).toBe('http://mini:23000/api/v1/route')
    expect(enqueueMock).toHaveBeenCalledWith(expect.objectContaining({ hostId: 'mini', recipient: `p-${ANA}` }))
  })

  it('from this host\'s own person traffic, goes to the peer that holds the person', async () => {
    homeMock.mockResolvedValue({ id: 'mini', url: 'http://mini:23000' })
    const toAna = { from: FROM, to: `p-${ANA}@acme.aimaestro.local`, subject: 'hi', priority: 'normal' as const, payload: { type: 'request', message: 'hi', context: { sent_at: new Date().toISOString(), nonce: crypto.randomBytes(16).toString('hex') } } }
    const signature = crypto.sign(null, Buffer.from(signingString({ ...toAna, in_reply_to: '' })), privateKey).toString('base64')
    const r2 = await routeMessage({ ...toAna, signature, key_id: 'k_phone', sender_kind: 'person' } as any, null, 'mac', null, signature, null)
    expect(r2).toMatchObject({ status: 200, data: { method: 'mesh', remote_host: 'mini' } })
    const [url, init] = fetchMock.mock.calls[0] as [string, any]
    expect(url).toBe('http://mini:23000/api/v1/route')
    expect(JSON.parse(init.body)).toMatchObject({ to: `p-${ANA}`, key_id: 'k_phone', _forwarded: { original_to: `p-${ANA}@acme.aimaestro.local` } })
  })
})

it('a person on this host reaches an agent on another host', async () => {
  vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear()
  keyMock.mockReset().mockResolvedValue(active)
  const fields = { from: FROM, to: 'carol@acme.aimaestro.local', subject: 'hi', priority: 'normal' as const, payload: { type: 'request', message: 'hi', context: { sent_at: new Date().toISOString(), nonce: crypto.randomBytes(16).toString('hex') } } }
  const signature = crypto.sign(null, Buffer.from(signingString({ ...fields, in_reply_to: '' })), privateKey).toString('base64')
  const r = await routeMessage({ ...fields, signature, key_id: 'k_phone', sender_kind: 'person' } as any, null, 'mac', null, signature, null)
  expect(r).toMatchObject({ status: 200, data: { method: 'mesh', remote_host: 'mini' } })
  expect(JSON.parse((fetchMock.mock.calls[0] as any[])[1].body)).toMatchObject({ to: 'carol', key_id: 'k_phone' })
  // B061: the receiving host delivers to the agent this host chose
  expect(JSON.parse((fetchMock.mock.calls[0] as any[])[1].body)._forwarded.agent_id).toBe('carol-uuid')
  vi.unstubAllGlobals()
})

describe('who may reach whom (F042) on the AMP route', () => {
  afterEach(() => { policyRules.length = 0; vi.unstubAllGlobals() })

  it('refuses a person\'s message to an agent with the rule\'s reason, and delivers nothing', async () => {
    keyMock.mockReset().mockResolvedValue(active)
    policyRules.push({ from: `person:${PERSON}`, to: 'agent:bob', allow: false, note: 'Bob takes work from his manager only' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    deliverMock.mockClear()
    const r = await send()
    warn.mockRestore()
    expect(r.status).toBe(403)
    expect(r.data).toMatchObject({ error: 'forbidden' })
    expect((r.data as any).message).toContain('Bob takes work from his manager only')
    expect(deliverMock).not.toHaveBeenCalled()
  })

  it('passes on the other host\'s refusal as final, never queued for a retry', async () => {
    keyMock.mockReset().mockResolvedValue(active)
    const refusal = { error: 'forbidden', message: 'person may not message agent:carol@mini: blocked by rule 1 on host mini' }
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(refusal), { status: 403 })))
    const fields = { from: FROM, to: 'carol@acme.aimaestro.local', subject: 'hi', priority: 'normal' as const, payload: { type: 'request', message: 'hi', context: { sent_at: new Date().toISOString(), nonce: crypto.randomBytes(16).toString('hex') } } }
    const signature = crypto.sign(null, Buffer.from(signingString({ ...fields, in_reply_to: '' })), privateKey).toString('base64')
    const r = await routeMessage({ ...fields, signature, key_id: 'k_phone', sender_kind: 'person' } as any, null, 'mac', null, signature, null)
    expect(r).toMatchObject({ status: 403, data: refusal })
  })
})

describe('B061: exact names; a shared name is refused; the receiving host never chooses again', () => {
  const entry = (id: string, name: string, home: string) => ({ type: 'agent', id, fields: { name: { value: name }, home: { value: home }, deleted: { value: false } } })
  afterEach(() => { ;(globalThis as any).__aimDirectory = {}; addrWarn.mockClear(); vi.unstubAllGlobals() })
  beforeEach(() => { bob.humanManager = PERSON; keyMock.mockReset().mockResolvedValue(active); vi.stubGlobal('fetch', fetchMock); fetchMock.mockClear(); deliverMock.mockClear() })
  // A signed person message, as this host sends it (fromHost 'mac'), or as host 'mini' forwards it
  const route = (to: string, via = 'mac', fwd: Record<string, unknown> = {}) => {
    const fields = { from: FROM, to, subject: 'hi', priority: 'normal' as const, payload: { type: 'request', message: 'hi', context: { sent_at: new Date().toISOString(), nonce: crypto.randomBytes(16).toString('hex') } } }
    const signature = crypto.sign(null, Buffer.from(signingString({ ...fields, in_reply_to: '' })), privateKey).toString('base64')
    const body: any = { ...fields, signature, key_id: 'k_phone', sender_kind: 'person' }
    if (via !== 'mac') body._forwarded = { original_from: FROM, original_to: to, forwarded_by: via, ...fwd }
    return routeMessage(body, null, via, null, signature, null)
  }

  it('a name agents on two computers have is refused, and the answer names each full address', async () => {
    ;(globalThis as any).__aimDirectory = { a: entry('bob-uuid', 'bob', 'mac'), b: entry('other', 'bob', 'mini') }
    const r = await route('bob@acme.aimaestro.local')
    expect(r.status).toBe(404)
    expect((r.data as any).message).toContain('bob@mac.aimaestro.local, bob@mini.aimaestro.local')
    expect(deliverMock).not.toHaveBeenCalled()
    expect((addrWarn.mock.calls[0] as any[])[0]).toMatchObject({ kind: 'shared-name', matched: ['bob@mac', 'bob@mini'] })
  })

  it('an address that names this computer reaches its agent, even when another computer has the name', async () => {
    ;(globalThis as any).__aimDirectory = { a: entry('bob-uuid', 'bob', 'mac'), b: entry('other', 'bob', 'mini') }
    const r = await route('bob@mac.aimaestro.local')
    expect(r.status).toBe(200)
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('/api/v1/route'))).toBe(false)
    expect(deliverMock).toHaveBeenCalledTimes(1)
  })

  it('from another host: the agent it chose, or a refusal; never a choice of its own', async () => {
    expect((await route('bob', 'mini', { agent_id: 'bob-uuid' })).status).toBe(200)
    deliverMock.mockClear()
    const r = await route('bob', 'mini', { agent_id: 'someone-else' })
    expect(r.status).toBe(404)
    expect(deliverMock).not.toHaveBeenCalled()
  })

  it('a name nobody has exactly is refused, and close names are suggested, never delivered to', async () => {
    ;(globalThis as any).__aimDirectory = { a: entry('crm-id', 'acme-api-crm', 'mini') }
    const r = await route('crm@acme.aimaestro.local')
    expect(r.status).toBe(404)
    expect((r.data as any).message).toContain('Did you mean: acme-api-crm?')
    expect(fetchMock.mock.calls.some(c => String(c[0]).includes('/api/v1/route'))).toBe(false)
  })

  it('a computer no host config names does not make a name shared (its entries stay after it retires)', async () => {
    ;(globalThis as any).__aimDirectory = { a: entry('bob-uuid', 'bob', 'mac'), b: entry('old', 'bob', 'retired-host') }
    const r = await route('bob@acme.aimaestro.local')
    expect(String((r.data as any).message || '')).not.toContain('More than one computer')
    expect(addrWarn).not.toHaveBeenCalled()
  })

  it('a pending agent here does not make the name shared: the agent elsewhere is not refused because of it', async () => {
    ;(globalThis as any).__aimDirectory = { a: entry('bob-uuid', 'bob', 'mac'), b: entry('other', 'bob', 'mini') }
    ;(bob as any).registrationStatus = 'pending'
    try {
      const r = await route('bob@acme.aimaestro.local')
      expect(String((r.data as any).message || '')).not.toContain('More than one computer')
    } finally { delete (bob as any).registrationStatus }
  })

  it('an older host that forwards the agent id as the recipient still reaches it', async () => {
    expect((await route('bob-uuid', 'mini')).status).toBe(200)
  })

  it('when the other host refuses the recipient, the sender says so: never "queued"', async () => {
    enqueueMock.mockClear()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'not_found', message: "Recipient 'carol' not found" }), { status: 404 })))
    const r = await route('carol@acme.aimaestro.local')
    expect(r.status).toBe(404)
    expect((r.data as any).error).toBe('recipient_not_found')
    expect(enqueueMock).not.toHaveBeenCalled()
  })

  it('a damaged directory file answers 404 for an unknown name, not 500', async () => {
    ;(globalThis as any).__aimDirectory = { broken: null, 'agent:x': { type: 'agent', id: 'x' } }
    expect((await route('nobody@acme.aimaestro.local')).status).toBe(404)
    expect((await route('bob', 'mini', { agent_id: 'bob-uuid' })).status).toBe(200)
  })
})
