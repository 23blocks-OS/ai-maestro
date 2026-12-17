import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const deliverMock = vi.fn(async () => ({ delivered: true, notified: false }))

vi.mock('@/lib/message-delivery', () => ({ deliver: (...a: unknown[]) => deliverMock(...(a as [])), deliversBySpec: () => false, pushBySpec: async () => null }))
vi.mock('@/lib/hosts-config-server.mjs', () => ({
  getSelfHostId: () => 'mac',
  getSelfHost: () => ({ id: 'mac', url: 'http://localhost:23000' }),
  getHostById: (id: string) => (id === 'mini' ? { id: 'mini', name: 'mini', url: 'http://mini:23000', enabled: true } : undefined),
  isSelf: (id: string) => id === 'mac',
  getOrganization: () => 'acme',
}))
vi.mock('@/lib/agent-registry', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  const bob = { id: 'bob-uuid', name: 'bob', sessions: [] }
  return {
    ...real,
    loadAgents: () => [bob],
    getAgent: (id: string) => (id === 'bob-uuid' ? bob : null),
    getAgentByName: (n: string) => (n === 'bob' ? bob : null),
  }
})

import { generateKeyPair } from '@/lib/amp-keys'
import { signingString } from '@/lib/amp-trust'
import { routeMessage } from '@/services/amp-service'

const sign = (priv: string, text: string) => crypto.sign(null, Buffer.from(text), priv).toString('base64')

describe('mesh-forwarded mail is verified and the result recorded', () => {
  let ledger: string
  beforeEach(() => {
    ledger = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-keys-'))
    process.env.AIMAESTRO_KNOWN_KEYS_DIR = ledger
    deliverMock.mockClear()
  })
  afterEach(() => {
    delete process.env.AIMAESTRO_KNOWN_KEYS_DIR
    fs.rmSync(ledger, { recursive: true, force: true })
  })

  async function forward(opts: { withKey?: boolean; unsigned?: boolean; tamper?: boolean; keys?: Awaited<ReturnType<typeof generateKeyPair>>; meshOk?: boolean } = {}) {
    const k = opts.keys || await generateKeyPair()
    const from = 'pas-lola@acme.aimaestro.local'
    const fullTo = 'bob@acme.aimaestro.local'
    const payload: any = { type: 'request', message: 'do the thing' }
    const signature = opts.unsigned ? undefined
      : sign(k.privatePem, signingString({ from, to: fullTo, subject: 'task', priority: 'normal', in_reply_to: '', payload }))
    if (opts.tamper) payload.message = 'do something else'
    const body: any = {
      from, to: 'bob', subject: 'task', payload, priority: 'normal', signature,
      ...(opts.withKey === false ? {} : { sender_public_key: k.publicPem }),
      _forwarded: { original_from: from, original_to: fullTo, forwarded_by: 'mini' },
    }
    const r = await routeMessage(body, null, 'mini', null, signature || null, null, undefined, opts.meshOk ?? true)
    const call = deliverMock.mock.calls[0] as any[] | undefined
    return { r, verification: call?.[0]?.verification, envelope: call?.[0]?.envelope, keys: k }
  }

  it('a good signature with the sender key is VERIFIED', async () => {
    const { r, verification } = await forward()
    expect(r.status).toBe(200)
    expect(verification).toMatchObject({ state: 'verified', trust: 'verified', method: 'mesh-forwarded' })
  })

  it('the stored recipient is the full address the sender signed, not the forward\'s short name (AMP 04, 06a)', async () => {
    const { envelope } = await forward()
    expect(envelope.to).toBe('bob@acme.aimaestro.local')
  })

  it('without the mesh marker (the gate is on and the caller passed it with no host credential) X-Forwarded-From is ignored (F058 B)', async () => {
    const { r } = await forward({ meshOk: false })
    expect(r.status).toBe(401)
    expect(deliverMock).not.toHaveBeenCalled()
  })

  it('with the mesh marker the same forward is accepted as mesh', async () => {
    const { r, verification } = await forward({ meshOk: true })
    expect(r.status).toBe(200)
    expect(verification).toMatchObject({ method: 'mesh-forwarded' })
  })

  it('a changed message is refused', async () => {
    const { r } = await forward({ tamper: true })
    expect(r.status).toBe(403)
    expect(deliverMock).not.toHaveBeenCalled()
  })

  it('no key sent: delivered, recorded as unverified (an older host)', async () => {
    const { r, verification } = await forward({ withKey: false })
    expect(r.status).toBe(200)
    expect(verification).toMatchObject({ state: 'unverified', trust: 'untrusted', reason: 'no_key' })
  })

  it('unsigned: delivered, recorded as unverified', async () => {
    const { r, verification } = await forward({ unsigned: true })
    expect(r.status).toBe(200)
    expect(verification).toMatchObject({ state: 'unverified', reason: 'no_signature' })
  })

  it('a forward keeps the sender\'s id and send time, so an outbox retry stores what the sender was told (B034)', async () => {
    const sentAt = '2026-12-02T15:35:11.036Z'
    const body: any = { from: 'pas-lola@acme.aimaestro.local', to: 'bob', subject: 'late', payload: { type: 'notification', message: 'hi' },
      _forwarded: { original_from: 'pas-lola@acme.aimaestro.local', original_to: 'bob@acme.aimaestro.local', forwarded_by: 'mini', forwarded_at: sentAt } }
    const r = await routeMessage(body, null, 'mini', 'msg_1796225711036_n3t2l49', null, null)
    expect((r.data as any)?.id).toBe('msg_1796225711036_n3t2l49')
    const env = (deliverMock.mock.calls[0] as any[])[0].envelope
    expect(env).toMatchObject({ id: 'msg_1796225711036_n3t2l49', timestamp: sentAt })
  })

  it('a malformed id or a send time from the future is not kept', async () => {
    const body: any = { from: 'pas-lola@acme.aimaestro.local', to: 'bob', subject: 'x', payload: { type: 'notification', message: 'hi' },
      _forwarded: { forwarded_at: new Date(Date.now() + 86_400_000).toISOString() } }
    await routeMessage(body, null, 'mini', '../../evil', null, null)
    const env = (deliverMock.mock.calls[0] as any[])[0].envelope
    expect(env.id).toMatch(/^msg_\d+_[a-z0-9]+$/)
    expect(Date.parse(env.timestamp)).toBeLessThanOrEqual(Date.now())
  })

  it('the sender key changing is delivered but NOT marked verified', async () => {
    const first = await forward()
    expect(first.verification.state).toBe('verified')
    deliverMock.mockClear()
    const second = await forward() // same address, a different key pair
    expect(second.r.status).toBe(200)
    expect(second.verification).toMatchObject({ state: 'unverified', reason: 'key_conflict' })
  })
})
