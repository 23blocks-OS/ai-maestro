import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import dns from 'node:dns'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { generateKeyPair } from '@/lib/amp-keys'
import { signingString } from '@/lib/amp-trust'
import {
  verifyProviderRequest, senderBelongsToProvider, isPlausibleProviderName, publicHexFromPem,
  PROVIDER_SIGNATURE_WINDOW_SECONDS, clearProviderCache, fetchWellKnown, providerCacheSizes,
} from '@/lib/amp-federation-auth'
import { deliverFederated } from '@/services/amp-service'

const sign = (priv: string, text: string) => crypto.sign(null, Buffer.from(text), priv).toString('base64')
const NOW = 1_800_000_000_000

beforeEach(() => clearProviderCache())

describe('federation: provider authentication', () => {
  it('accepts a request the provider signed, and refuses everything else', async () => {
    const prov = await generateKeyPair()
    const fetchDoc = async () => ({ public_key: prov.publicPem })
    const body = '{"a":1}'
    const ts = String(NOW / 1000)
    const good = sign(prov.privatePem, `${ts}.${body}`)
    const base = { provider: 'crabmail.ai', timestamp: ts, rawBody: body, nowMs: NOW, fetchDoc }

    expect((await verifyProviderRequest({ ...base, signature: good })).ok).toBe(true)
    // body changed after signing
    expect((await verifyProviderRequest({ ...base, signature: good, rawBody: '{"a":2}' })).ok).toBe(false)
    // someone else's key
    const other = await generateKeyPair()
    expect((await verifyProviderRequest({ ...base, signature: sign(other.privatePem, `${ts}.${body}`) })).ok).toBe(false)
    // missing headers
    const missing = await verifyProviderRequest({ ...base, signature: null })
    expect(missing).toMatchObject({ ok: false, status: 401 })
    // provider publishes no key
    expect((await verifyProviderRequest({ ...base, signature: good, fetchDoc: async () => ({}) })).ok).toBe(false)
    expect((await verifyProviderRequest({ ...base, signature: good, fetchDoc: async () => null })).ok).toBe(false)
  })

  it('refuses a replayed (stale) request', async () => {
    const prov = await generateKeyPair()
    const ts = String(NOW / 1000 - PROVIDER_SIGNATURE_WINDOW_SECONDS - 5)
    const r = await verifyProviderRequest({
      provider: 'crabmail.ai', timestamp: ts, rawBody: 'x', nowMs: NOW,
      signature: sign(prov.privatePem, `${ts}.x`), fetchDoc: async () => ({ public_key: prov.publicPem }),
    })
    expect(r).toMatchObject({ ok: false, status: 400, error: 'timestamp_expired' })
  })

  it('only accepts DNS names as a provider (no addresses, no bare labels)', () => {
    expect(isPlausibleProviderName('crabmail.ai')).toBe(true)
    expect(isPlausibleProviderName('agents.corp.io')).toBe(true)
    expect(isPlausibleProviderName('127.0.0.1')).toBe(false)
    expect(isPlausibleProviderName('localhost')).toBe(false)
    expect(isPlausibleProviderName('a b.com')).toBe(false)
    expect(isPlausibleProviderName('evil.com/../x')).toBe(false)
  })

  it('a sender belongs to the provider that hosts its address', () => {
    expect(senderBelongsToProvider('alice@acme.crabmail.ai', 'crabmail.ai')).toBe(true)
    expect(senderBelongsToProvider('alice@crabmail.ai', 'crabmail.ai')).toBe(true)
    expect(senderBelongsToProvider('alice@acme.crabmail.ai', 'evilcrabmail.ai')).toBe(false)
    expect(senderBelongsToProvider('alice@acme.other.com', 'crabmail.ai')).toBe(false)
  })

  it('extracts the raw key from a PEM', async () => {
    const k = await generateKeyPair()
    expect(publicHexFromPem(k.publicPem)).toBe(k.publicHex)
    expect(publicHexFromPem('garbage')).toBeNull()
    // Crabmail publishes the bare 32-byte key as 64 hex characters
    expect(publicHexFromPem(k.publicHex)).toBe(k.publicHex)
    expect(publicHexFromPem(k.publicHex.toUpperCase())).toBe(k.publicHex)
    expect(publicHexFromPem('ab'.repeat(31))).toBeNull()
    // base64 of the DER (SPKI) form
    const der = crypto.createPublicKey(k.publicPem).export({ type: 'spki', format: 'der' }).toString('base64')
    expect(publicHexFromPem(der)).toBe(k.publicHex)
    // base64 of the raw 32 bytes (AMP 15.3.2), RFC 8032 test 1 key
    expect(publicHexFromPem('11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=')).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a')
    expect(publicHexFromPem(Buffer.from(k.publicHex, 'hex').toString('base64'))).toBe(k.publicHex)
    // 31 or 33 bytes are not a raw key; a non-Ed25519 key stays rejected
    expect(publicHexFromPem(Buffer.alloc(31, 1).toString('base64'))).toBeNull()
    expect(publicHexFromPem(Buffer.alloc(33, 1).toString('base64'))).toBeNull()
    const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey
    expect(publicHexFromPem(ec.export({ type: 'spki', format: 'pem' }) as string)).toBeNull()
    expect(publicHexFromPem(ec.export({ type: 'spki', format: 'der' }).toString('base64'))).toBeNull()
  })
})

describe('federation: POST /api/v1/federation/deliver', () => {
  let ledger: string
  beforeEach(() => {
    ledger = fs.mkdtempSync(path.join(os.tmpdir(), 'fed-keys-'))
    process.env.AIMAESTRO_KNOWN_KEYS_DIR = ledger
  })
  afterEach(() => {
    delete process.env.AIMAESTRO_KNOWN_KEYS_DIR
    fs.rmSync(ledger, { recursive: true, force: true })
  })

  async function build(opts: { tamper?: boolean; unsigned?: boolean; from?: string; provider?: string } = {}) {
    const prov = await generateKeyPair()
    const sender = await generateKeyPair()
    const provider = opts.provider || 'crabmail.ai'
    const envelope: any = {
      version: 'amp/0.1', id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      from: opts.from || 'alice@acme.crabmail.ai', to: 'nobody-here@acme.aimaestro.local',
      subject: 'hello', priority: 'normal', timestamp: new Date().toISOString(),
    }
    const payload = { type: 'notification', message: 'hi' }
    if (!opts.unsigned) {
      envelope.signature = sign(sender.privatePem, signingString({ ...envelope, in_reply_to: '', payload }))
    }
    if (opts.tamper) payload.message = 'changed after signing'
    const body = { envelope, payload, sender_public_key: sender.publicPem }
    const rawBody = JSON.stringify(body)
    const ts = String(Math.floor(Date.now() / 1000))
    const auth = {
      signature: sign(prov.privatePem, `${ts}.${rawBody}`), timestamp: ts, rawBody,
      fetchDoc: async () => ({ public_key: prov.publicPem }),
    }
    return { provider, body, auth }
  }

  it('without provider signature headers: 401', async () => {
    const { provider, body } = await build()
    const r = await deliverFederated(provider, body)
    expect(r.status).toBe(401)
  })

  it('with a forged provider signature: 403 signature_invalid', async () => {
    const { provider, body, auth } = await build()
    const bad = await generateKeyPair()
    const r = await deliverFederated(provider, body, { ...auth, fetchDoc: async () => ({ public_key: bad.publicPem }) })
    expect(r.status).toBe(403)
    expect(r.data.error).toBe('signature_invalid')
  })

  it('a provider key lookup that cannot complete: 503 provider_key_unavailable with Retry-After', async () => {
    const { provider, body, auth } = await build()
    const r = await deliverFederated(provider, body, { ...auth, fetchDoc: async () => 'unavailable' as const })
    expect(r.status).toBe(503)
    expect(r.data).toMatchObject({ error: 'provider_key_unavailable', retry_after: 60 })
    expect(r.headers).toMatchObject({ 'Retry-After': '60' })
  })

  it('a sender from a different domain than the provider: 403', async () => {
    const { provider, body, auth } = await build({ from: 'alice@acme.other.com' })
    const r = await deliverFederated(provider, body, auth)
    expect(r.status).toBe(403)
    expect(r.data.error).toBe('provider_mismatch')
  })

  it('an unsigned message: 403', async () => {
    const { provider, body, auth } = await build({ unsigned: true })
    const r = await deliverFederated(provider, body, auth)
    expect(r.status).toBe(403)
    expect(r.data.error).toBe('signature_invalid')
  })

  it('a message changed after signing: 403', async () => {
    const { provider, body, auth } = await build({ tamper: true })
    const r = await deliverFederated(provider, body, auth)
    expect(r.status).toBe(403)
    expect(r.data.error).toBe('signature_invalid')
  })

  it('a valid message passes verification (and then fails on the unknown recipient)', async () => {
    const { provider, body, auth } = await build()
    const r = await deliverFederated(provider, body, auth)
    expect(r.status).toBe(404)
    expect(r.data.error).toBe('recipient_not_found')
  })

  it('the same sender with a different key is a conflict: 409', async () => {
    const a = await build()
    expect((await deliverFederated(a.provider, a.body, a.auth)).status).toBe(404)
    const b = await build() // same address, new key pair
    const r = await deliverFederated(b.provider, b.body, b.auth)
    expect(r.status).toBe(409)
    expect(r.data.error).toBe('key_conflict')
  })
})

import { discoveryUrls, documentFor } from '@/lib/amp-federation-auth'

describe('federation: where a provider is discovered', () => {
  it('uses only the domain itself, never api.<domain> (06 Caches and Trust item 2)', () => {
    expect(discoveryUrls('crabmail.ai')).toEqual(['https://crabmail.ai/.well-known/agent-messaging.json'])
  })
  it('accepts a document only when it names the provider asked for and carries a key', () => {
    expect(documentFor('crabmail.ai', { provider: 'crabmail.ai', public_key: 'PEM' })).toMatchObject({ public_key: 'PEM' })
    expect(documentFor('crabmail.ai', { provider: 'other.example', public_key: 'PEM' })).toBeNull()
    expect(documentFor('crabmail.ai', { provider: 'crabmail.ai' })).toBeNull()
    expect(documentFor('crabmail.ai', '<html>')).toBeNull()
  })
})

describe('federation: provider key trust (06 Caches and Trust)', () => {
  const PROVIDER = 'acme.example'
  const fp = (hex: string) => 'SHA256:' + crypto.createHash('sha256').update(Buffer.from(hex, 'hex')).digest('base64')
  const txt = (...pubkeys: string[]) => pubkeys.map(p => [`v=AMP1; endpoint=https://${PROVIDER}/v1; `, `pubkey=${p}`])
  const dnsError = (code: string) => Object.assign(new Error(code), { code })
  afterEach(() => vi.restoreAllMocks())

  async function signedBy() {
    const prov = await generateKeyPair()
    const ts = String(NOW / 1000)
    const rawBody = '{"a":1}'
    const base = { provider: PROVIDER, timestamp: ts, rawBody, nowMs: NOW, signature: sign(prov.privatePem, `${ts}.${rawBody}`) }
    return { prov, base }
  }

  it('TXT agrees with the well-known key: verifies', async () => {
    const { prov, base } = await signedBy()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(prov.publicHex)))
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: true })
  })

  it('TXT names another key: a disagreement, 503 after the one fresh retry', async () => {
    const { prov, base } = await signedBy()
    const other = await generateKeyPair()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(other.publicHex)))
    const fetchDoc = vi.fn(async (_p: string, _fresh?: boolean) => ({ public_key: prov.publicPem }))
    const r = await verifyProviderRequest({ ...base, fetchDoc })
    expect(r).toMatchObject({ ok: false, status: 503, error: 'provider_key_unavailable', retryAfter: 60 })
    expect(fetchDoc.mock.calls.map(c => c[1])).toEqual([false, true])
  })

  it('no TXT records (NXDOMAIN): the well-known key alone verifies', async () => {
    const { prov, base } = await signedBy()
    vi.spyOn(dns.promises, 'resolveTxt').mockRejectedValue(dnsError('ENOTFOUND'))
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicHex }) })).toMatchObject({ ok: true })
  })

  it('a DNS failure (timeout, SERVFAIL) is not an absence: 503', async () => {
    const { prov, base } = await signedBy()
    for (const code of ['ETIMEOUT', 'ESERVFAIL']) {
      clearProviderCache()
      vi.spyOn(dns.promises, 'resolveTxt').mockRejectedValue(dnsError(code))
      expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) }))
        .toMatchObject({ ok: false, status: 503, error: 'provider_key_unavailable' })
    }
  })

  it('no well-known document, or a malformed TXT pubkey: 403 signature_invalid', async () => {
    const { prov, base } = await signedBy()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(prov.publicHex)))
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => null })).toMatchObject({ ok: false, status: 403, error: 'signature_invalid' })
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(prov.publicHex).slice(0, -2)))
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: false, status: 403 })
  })

  it('v=AMP1 records without a pubkey are ignored; none with one = no TXT records (protocol#58)', async () => {
    clearProviderCache()
    const { prov, base } = await signedBy()
    const other = await generateKeyPair()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue([[`v=AMP1; endpoint=https://${PROVIDER}/v1`]])
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: true })
    // a pubkey-less record beside one with a pubkey: only the pubkey decides
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue([[`v=AMP1; endpoint=https://${PROVIDER}/v1`], ...txt(fp(prov.publicHex))])
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: true })
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue([[`v=AMP1; endpoint=https://${PROVIDER}/v1`], ...txt(fp(other.publicHex))])
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: false, status: 503 })
  })

  it('a present but empty or malformed pubkey stays 403', async () => {
    const { prov, base } = await signedBy()
    for (const value of ['', 'not-a-fingerprint']) {
      clearProviderCache()
      vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(value))
      expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: false, status: 403, error: 'signature_invalid' })
    }
  })

  it('a well-known document with no key while TXT names one: 503 after the one fresh re-fetch', async () => {
    clearProviderCache()
    const { prov, base } = await signedBy()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(prov.publicHex)))
    const fetchDoc = vi.fn(async (_p: string, _fresh?: boolean) => ({ public_keys: [] as string[] }))
    expect(await verifyProviderRequest({ ...base, fetchDoc })).toMatchObject({ ok: false, status: 503, error: 'provider_key_unavailable' })
    expect(fetchDoc.mock.calls.map(c => c[1])).toEqual([false, true])
  })

  it('only v=AMP1 exactly: a v=AMP10 record is not an AMP1 record', async () => {
    clearProviderCache()
    const { prov, base } = await signedBy()
    const other = await generateKeyPair()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue([[`v=AMP10; endpoint=https://${PROVIDER}/v1; pubkey=${fp(other.publicHex)}`]])
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => ({ public_key: prov.publicPem }) })).toMatchObject({ ok: true })
  })

  it('a bad signature: one fresh re-fetch, then 403; a second one within the minute: 503', async () => {
    const { base } = await signedBy()
    const other = await generateKeyPair()
    const fetchDoc = vi.fn(async (_p: string, _fresh?: boolean) => ({ public_key: other.publicPem }))
    expect(await verifyProviderRequest({ ...base, fetchDoc })).toMatchObject({ ok: false, status: 403, error: 'signature_invalid' })
    expect(fetchDoc.mock.calls.map(c => c[1])).toEqual([false, true])
    expect(await verifyProviderRequest({ ...base, fetchDoc })).toMatchObject({ ok: false, status: 503, error: 'provider_key_unavailable' })
  })

  it('the fresh re-fetch picks up a rotated key', async () => {
    const { prov, base } = await signedBy()
    const old = await generateKeyPair()
    const fetchDoc = vi.fn(async (_p: string, fresh?: boolean) => ({ public_key: (fresh ? prov : old).publicPem }))
    expect(await verifyProviderRequest({ ...base, fetchDoc })).toMatchObject({ ok: true, fingerprintHex: prov.publicHex })
  })

  it('public_keys during a rotation: any agreed key verifies, PEM or hex', async () => {
    const { prov, base } = await signedBy()
    const next = await generateKeyPair()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(next.publicHex), fp(prov.publicHex)))
    const doc = { public_key: next.publicPem, public_keys: [next.publicPem, prov.publicPem] }
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => doc })).toMatchObject({ ok: true, fingerprintHex: prov.publicHex, keys: [next.publicHex, prov.publicHex] })
    // a key the TXT records do not list is a disagreement, not a refusal
    clearProviderCache()
    vi.spyOn(dns.promises, 'resolveTxt').mockResolvedValue(txt(fp(next.publicHex)))
    expect(await verifyProviderRequest({ ...base, fetchDoc: async () => doc })).toMatchObject({ status: 503 })
  })

  it('the default fetcher: PEM well-known document, 404 = no key, 5xx = unavailable, never api.<domain>', async () => {
    const { prov, base } = await signedBy()
    vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as any)
    const urls: string[] = []
    const answer = (status: number, body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      urls.push(String(url))
      return new Response(JSON.stringify(body), { status })
    })
    answer(200, { provider: PROVIDER, public_key: prov.publicPem })
    expect(await verifyProviderRequest(base)).toMatchObject({ ok: true })
    clearProviderCache()
    answer(404, {})
    expect(await verifyProviderRequest(base)).toMatchObject({ ok: false, status: 403, error: 'signature_invalid' })
    clearProviderCache()
    for (const status of [503, 429, 403]) {
      clearProviderCache()
      answer(status, {})
      expect(await fetchWellKnown(PROVIDER)).toBe('unavailable')
      expect(await verifyProviderRequest(base)).toMatchObject({ ok: false, status: 503, error: 'provider_key_unavailable' })
    }
    expect(urls.every(u => u === `https://${PROVIDER}/.well-known/agent-messaging.json`)).toBe(true)
  })

  it('the document cache stays at 10k providers: expired entries go first, then the oldest', async () => {
    const lookup = vi.spyOn(dns.promises, 'lookup').mockRejectedValue(dnsError('ENOTFOUND'))
    const now = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    for (let i = 0; i <= 10_000; i++) await fetchWellKnown(`p${i}.example`)
    // nothing has expired, so the oldest entry made room
    expect(providerCacheSizes().documents).toBe(10_000)
    const calls = lookup.mock.calls.length
    await fetchWellKnown('p10000.example')
    expect(lookup.mock.calls.length).toBe(calls) // still cached
    await fetchWellKnown('p0.example')
    expect(lookup.mock.calls.length).toBe(calls + 1) // evicted, looked up again
    expect(providerCacheSizes().documents).toBe(10_000)
    now.mockReturnValue(NOW + 61_000) // every "no document" answer (60 s) has expired
    await fetchWellKnown('late.example')
    expect(providerCacheSizes().documents).toBe(1)
  })
})

describe('isPrivateAddress: IPv4-mapped addresses', () => {
  it('reads the IPv4 address in ::ffff:, in either spelling; any other ::ffff: form stays private', async () => {
    const { isPrivateAddress } = await import('@/lib/amp-federation-auth')
    expect(isPrivateAddress('::ffff:10.0.0.1')).toBe(true)
    expect(isPrivateAddress('::ffff:a00:1')).toBe(true)
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true)
    expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false)
    expect(isPrivateAddress('::ffff:808:808')).toBe(false)
    expect(isPrivateAddress('::ffff:0:a9fe:a9fe')).toBe(true)
  })
})
