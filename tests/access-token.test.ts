/** F058: the opt-in access token (lib/access-token.mjs). With no token set nothing changes; with one, every request and upgrade carries it. */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  createAccessGate, readToken, sameToken, bearerOf, cookieOf, isOpenPath, plainPath, wantsPage, cookieHeader, clearCookieHeader, accessPage, parseForm,
  safeNext, hostAuthHeaders, tokenSafeUrl, urlTransport, tokenTransportSafe, isTailscaleAddress, loopbackMode, ampMode, FAILS_BEFORE_DELAY, FAIL_DELAY_MS, COOKIE, LOGOUT_PATH, SUBJECT_HEADER, VERIFIER_TIMEOUT_MS, MESH_OK_WHY, MESH_OK_HEADER, HEALTH_FULL_HEADER, AMP_REFUSALS_PER_MINUTE, stripInternalHeaders, setInternalHeader,
} from '@/lib/access-token.mjs'

const TOKEN = 'tk_' + 'a'.repeat(40)
type Req = { url?: string; method?: string; headers?: Record<string, string>; socket?: { remoteAddress?: string; encrypted?: boolean } }
const req = (o: Req = {}): Req => ({ url: '/api/agents', method: 'GET', headers: {}, socket: { remoteAddress: '100.70.0.9' }, ...o })
const gate = (token = TOKEN, env: Record<string, string> = {}, now = () => 1_000_000) =>
  createAccessGate({ getToken: () => token, env, log: () => {}, now })

describe('readToken', () => {
  it('reads the file first, then the environment, trimmed; nothing means off', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-token-'))
    const file = path.join(dir, 'access-token')
    expect(readToken({ env: {}, file })).toBe('')
    expect(readToken({ env: { AIMAESTRO_ACCESS_TOKEN: ' env-token ' }, file })).toBe('env-token')
    fs.writeFileSync(file, 'file-token\n', { mode: 0o600 })
    expect(readToken({ env: { AIMAESTRO_ACCESS_TOKEN: 'env-token' }, file })).toBe('file-token')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('sameToken and header readers', () => {
  it('compares without leaking on empty or non-string values', async () => {
    expect(sameToken(TOKEN, TOKEN)).toBe(true)
    expect(sameToken(TOKEN, TOKEN + 'x')).toBe(false)
    expect(sameToken('', '')).toBe(false)
    expect(sameToken(undefined as unknown as string, TOKEN)).toBe(false)
  })
  it('reads a Bearer and the cookie', async () => {
    expect(bearerOf({ authorization: `Bearer ${TOKEN}` })).toBe(TOKEN)
    expect(bearerOf({ authorization: `bearer  ${TOKEN}` })).toBe(TOKEN)
    expect(bearerOf({ authorization: 'Basic abc' })).toBeNull()
    expect(cookieOf({ cookie: `theme=dark; ${COOKIE}=${encodeURIComponent(TOKEN)}; x=1` })).toBe(TOKEN)
    expect(cookieOf({ cookie: 'theme=dark' })).toBeNull()
    expect(cookieOf({})).toBeNull()
  })
  it('parses the access form', async () => {
    expect(parseForm(`token=${encodeURIComponent(TOKEN)}&next=%2Fmatrix`)).toEqual({ token: TOKEN, next: '/matrix' })
    expect(parseForm('a=1+2')).toEqual({ a: '1 2' })
  })
})

describe('the gate when no token is set', () => {
  it('allows everything, as before', async () => {
    const g = gate('')
    expect(g.enabled).toBe(false)
    expect(await g.check(req())).toEqual({ allow: true, why: 'off' })
    expect(await g.check(req({ url: '/term?name=x' }), { upgrade: true })).toEqual({ allow: true, why: 'off' })
  })
})

describe('the gate with a token', () => {
  it('refuses a request without a credential and accepts a Bearer or the cookie', async () => {
    const g = gate()
    expect(g.enabled).toBe(true)
    expect(await g.check(req())).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
    expect(await g.check(req({ headers: { cookie: `${COOKIE}=${TOKEN}` } }))).toMatchObject({ allow: true, why: 'cookie' })
    expect(await g.check(req({ headers: { authorization: 'Bearer nope' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(await g.check(req({ headers: { cookie: `${COOKIE}=nope` } }))).toMatchObject({ allow: false, why: 'wrong' })
  })

  it('covers a WebSocket upgrade the same way', async () => {
    const g = gate()
    expect(await g.check(req({ url: '/term?name=a' }), { upgrade: true })).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ url: '/term?name=a', headers: { cookie: `${COOKIE}=${TOKEN}` } }), { upgrade: true })).toMatchObject({ allow: true, why: 'cookie' })
    expect(await g.check(req({ url: '/mesh?from=b', headers: { authorization: `Bearer ${TOKEN}` } }), { upgrade: true })).toMatchObject({ allow: true, why: 'bearer' })
  })

  it('lets loopback through without a Forwarded header, and not through a proxy on the same machine', async () => {
    const g = gate()
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(await g.check(req({ socket: { remoteAddress: '::ffff:127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(await g.check(req({ socket: { remoteAddress: '::1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.5' } }))).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { forwarded: 'for=203.0.113.5' } }))).toMatchObject({ allow: false, why: 'missing' })
  })

  it('AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require closes the loopback allowance', async () => {
    const g = gate(TOKEN, { AIMAESTRO_ACCESS_TOKEN_LOOPBACK: 'require' })
    expect(g.loopback).toBe('require')
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
  })

  it('leaves signed AMP federation, the well-known document, health and the access page open by default', async () => {
    const g = gate()
    for (const url of ['/api/v1/health', '/api/v1/route', '/api/v1/messages', '/.well-known/agent-messaging.json', '/access', '/access?next=%2F', LOGOUT_PATH]) {
      expect(await g.check(req({ url }))).toMatchObject({ allow: true, why: 'open-path' })
    }
    expect(await g.check(req({ url: '/api/v1health' }))).toMatchObject({ allow: false })
    expect(await g.check(req({ url: '/api/agents' }))).toMatchObject({ allow: false })
  })

  // Dot segments, encoded dots and slashes, backslashes and doubled slashes never count as an open path, whatever the
  // router would make of them (live check 2026-12-12: Next and the headless router answered 404, never the closed route)
  const TRICKS = ['/api/v1/../agents', '/api/v1/../config', '/api/v1/%2e%2e/agents', '/api/v1/%2E%2E/config', '/api/v1/.%2e/agents',
    '/api/v1/..%2Fagents', '/api/v1%2F..%2Fagents', '/api/v1/%2e%2e%2Fagents', '/api/v1//../agents', '//api/v1/../agents',
    '/api/v1/..\\agents', '/api/v1\\..\\agents', '/api/v1/..%5Cagents', '/api/v1/./../agents', '/api/v1/../../api/agents',
    '/.well-known/../api/agents', '/.well-known/%2e%2e/api/config', '/api/v1/.', '/api/v1/..']
  it('refuses dot segments and encoded paths under the open prefixes (no traversal past the gate)', async () => {
    const g = gate()
    for (const url of TRICKS) {
      expect(plainPath(url), url).toBe(false)
      expect(await g.check(req({ url })), url).toMatchObject({ allow: false, why: 'missing' })
    }
    // what a router serves as sent stays open: case is kept, dots inside a segment are fine
    for (const url of ['/api/v1/agents/resolve/a@b.example', '/api/v1/messages/msg_1.2', '/.well-known/agent-messaging.json']) {
      expect(plainPath(url), url).toBe(true)
      expect(await g.check(req({ url })), url).toMatchObject({ allow: true, why: 'open-path' })
    }
    for (const url of ['/API/V1/../agents', '/api/V1/messages']) expect(await g.check(req({ url })), url).toMatchObject({ allow: false })
  })

  it('AIMAESTRO_ACCESS_TOKEN_AMP=require closes federation too', async () => {
    const g = gate(TOKEN, { AIMAESTRO_ACCESS_TOKEN_AMP: 'require' })
    expect(g.amp).toBe('require')
    expect(await g.check(req({ url: '/api/v1/route', method: 'POST' }))).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ url: '/access' }))).toMatchObject({ allow: true, why: 'open-path' })
  })

  it('slows down an address after repeated wrong tokens, and forgets them after the window', async () => {
    let t = 1_000_000
    const g = gate(TOKEN, {}, () => t)
    const bad = req({ headers: { authorization: 'Bearer nope' } })
    for (let i = 0; i < FAILS_BEFORE_DELAY; i++) expect(await g.check(bad)).toMatchObject({ allow: false, why: 'wrong' })
    const slowed = await g.check(bad)
    expect(slowed).toMatchObject({ allow: false, why: 'too-many' })
    expect(slowed.delay).toBeGreaterThan(0)
    expect(slowed.delay).toBeLessThanOrEqual(FAIL_DELAY_MS)
    // the right token passes even while the address is slowed (behind a load balancer the address is everyone's)
    expect(await g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
    // another address is not affected
    expect(await g.check(req({ socket: { remoteAddress: '100.70.0.10' }, headers: { authorization: 'Bearer nope' } }))).toMatchObject({ allow: false, why: 'wrong' })
    t += FAIL_DELAY_MS + 1
    expect(await g.check(bad)).toMatchObject({ allow: false, why: 'wrong' })
    t += 61_000
    expect(await g.check(bad)).toMatchObject({ allow: false, why: 'wrong' }) // the old failures are outside the window
    expect(g._failures().get('100.70.0.9').times.length).toBe(1)
  })

  it('does not count requests with no token, so bots behind a load balancer cannot lock the users out (PR 974 review)', async () => {
    let t = 0
    const g = gate('SECRET', {}, () => t)
    const lb = '100.70.0.5'
    for (let i = 0; i < 5; i++) expect(await g.check({ url: '/', headers: {}, socket: { remoteAddress: lb } })).toMatchObject({ allow: false, why: 'missing' })
    t += 100
    expect(await g.check({ url: '/api/sessions', headers: { authorization: 'Bearer SECRET' }, socket: { remoteAddress: lb } })).toMatchObject({ allow: true, why: 'bearer' })
    expect(g._failures().size).toBe(0)
  })

  it('miss() counts a wrong token typed on the access page', async () => {
    let t = 5_000
    const g = gate(TOKEN, {}, () => t)
    const r = req({ url: '/access', method: 'POST' })
    for (let i = 0; i < FAILS_BEFORE_DELAY; i++) expect(g.miss(r)).toEqual({ delay: 0 })
    expect(g.miss(r).delay).toBeGreaterThan(0)
    t += FAIL_DELAY_MS + 1
    expect(g.miss(r)).toEqual({ delay: 0 })
  })

  it('accepts() is the access page check and a rotation is read within the cache window', async () => {
    let token = TOKEN
    let t = 0
    const g = createAccessGate({ getToken: () => token, env: {}, log: () => {}, now: () => t })
    expect(await g.accepts(TOKEN)).toBe(true)
    expect(await g.accepts('nope')).toBe(false)
    token = 'rotated'
    expect(await g.accepts('rotated')).toBe(false) // cached
    t += 11_000
    expect(await g.accepts('rotated')).toBe(true)
    expect(await g.accepts(TOKEN)).toBe(false)
  })

  it('refuses a token over plain HTTP from a LAN or the internet, right or wrong, uncounted, and logs once a minute', async () => {
    const logs: string[] = []
    let t = 1_000_000
    const g = createAccessGate({ getToken: () => TOKEN, env: {}, log: (m: string) => logs.push(m), now: () => t })
    const lan = { remoteAddress: '192.168.1.20' }
    expect(await g.check(req({ socket: lan, headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: false, why: 'insecure-transport' })
    expect(await g.check(req({ socket: lan, headers: { cookie: `${COOKIE}=${TOKEN}` } }), { upgrade: true })).toMatchObject({ allow: false, why: 'insecure-transport' })
    expect(await g.check(req({ socket: { remoteAddress: '203.0.113.7' }, headers: { authorization: 'Bearer nope' } }))).toMatchObject({ allow: false, why: 'insecure-transport' })
    expect(g._failures().size).toBe(0)
    expect(logs.length).toBe(1)
    expect(logs[0]).toContain('plain HTTP')
    expect(logs[0]).not.toContain(TOKEN)
    t += 61_000
    await g.check(req({ socket: lan, headers: { authorization: `Bearer ${TOKEN}` } }))
    expect(logs.length).toBe(2)
    // no credential on a LAN address: still 'missing' (the server shows the secure-address page, not the prompt)
    expect(await g.check(req({ socket: lan }))).toMatchObject({ allow: false, why: 'missing' })
    // a proxy on this machine that forwards plain HTTP: refused; one that says https: accepted
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.5', authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: false, why: 'insecure-transport' })
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.5', 'x-forwarded-proto': 'https', authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
    // HTTPS directly, a TLS proxy on another machine, and Tailscale over plain HTTP all pass
    expect(await g.check(req({ socket: { remoteAddress: '192.168.1.20', encrypted: true }, headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true })
    expect(await g.check(req({ socket: lan, headers: { 'x-forwarded-proto': 'https', authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true })
    expect(await g.check(req({ socket: { remoteAddress: '100.88.157.63' }, headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true })
    expect(await g.check(req({ socket: { remoteAddress: 'fd7a:115c:a1e0::1234' }, headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true })
  })

  it('one rule for addresses: https anywhere; plain http only to this machine or over Tailscale', () => {
    for (const u of ['https://ai.example.com', 'https://192.168.1.20:8443', 'http://localhost:23000', 'http://127.0.0.1:23000', 'http://[::1]:23000',
      'http://100.104.178.57:23000', 'http://100.64.0.1:23000', 'http://100.127.255.255:23000', 'http://[fd7a:115c:a1e0::5]:23000', 'http://my-mac.tail1234.ts.net:23000', 'ws://100.70.0.1:23000/mesh', 'wss://ai.example.com/mesh']) {
      expect(tokenSafeUrl(u), u).toBe(true)
    }
    for (const u of ['http://10.0.0.79:23000', 'http://192.168.1.20:23000', 'http://ai.example.com', 'http://100.128.0.1:23000', 'http://100.63.0.1:23000',
      'http://my-mac:23000', 'http://ts.net.example.com', 'ftp://100.70.0.1', 'ws://10.0.0.79:23000/mesh', 'not a url', '']) {
      expect(tokenSafeUrl(u), u).toBe(false)
    }
    expect(isTailscaleAddress('::ffff:100.70.0.1')).toBe(true)
    expect(tokenTransportSafe({ headers: {}, socket: { remoteAddress: '::ffff:192.168.1.20' } })).toBe(false)
    expect(tokenTransportSafe({ headers: {}, socket: { remoteAddress: '::1' } })).toBe(true)
  })
})

describe('the verifier module', () => {
  const verify = async (cred: string) => cred === 'member-1' ? { ok: true, subject: 'm1', role: 'owner' } : { ok: false, why: 'unknown' }
  it('turns the gate on without a shared token and answers for credentials it knows', async () => {
    const g = createAccessGate({ getToken: () => '', getVerifier: () => verify, env: {}, log: () => {} })
    expect(g.enabled).toBe(true)
    expect(await g.check(req())).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toEqual({ allow: true, why: 'verifier', subject: 'm1', role: 'owner' })
    expect(await g.check(req({ headers: { cookie: `${COOKIE}=member-1` } }))).toMatchObject({ allow: true, why: 'verifier', subject: 'm1' })
    expect(await g.check(req({ headers: { authorization: 'Bearer stranger' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(g._failures().get('100.70.0.9').times.length).toBe(1)
    expect(await g.check(req({ url: '/api/v1/health' }))).toMatchObject({ allow: true, why: 'open-path' })
    // the health body's counts are for a caller the gate accepts: checked with the open paths ignored
    expect(await g.check(req({ url: '/api/v1/health' }), { ignoreOpen: true })).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ url: '/api/v1/health', headers: { authorization: 'Bearer member-1' } }), { ignoreOpen: true })).toMatchObject({ allow: true, why: 'verifier' })
    // asking only whether a credential is good never counts a miss
    expect(await g.check(req({ url: '/api/v1/health', headers: { authorization: 'Bearer amp_live_sk_x' } }), { ignoreOpen: true, count: false })).toMatchObject({ allow: false, why: 'wrong' })
    expect(g._failures().get('100.70.0.9').times.length).toBe(1)
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(await g.accepts('member-1')).toBe(true)
    expect(await g.accepts('stranger')).toBe(false)
  })
  it('keeps the shared token working beside the verifier, and the verifier never sees it', async () => {
    const seen: string[] = []
    const g = createAccessGate({ getToken: () => TOKEN, getVerifier: () => async (c: string) => { seen.push(c); return verify(c) }, env: {}, log: () => {} })
    expect(await g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer', subject: null })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: true, why: 'verifier', subject: 'm1' })
    expect(seen).toEqual(['member-1'])
  })
  it('treats a throwing or silent verifier as a no, and logs it once a minute', async () => {
    const logs: string[] = []
    let t = 0
    const g = createAccessGate({ getToken: () => '', getVerifier: () => async () => { throw new Error('idp down') }, env: {}, log: (m: string) => logs.push(m), now: () => t })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(logs.filter(l => l.includes('idp down')).length).toBe(1)
    t += 61_000
    await g.check(req({ headers: { authorization: 'Bearer member-1' } }))
    expect(logs.filter(l => l.includes('idp down')).length).toBe(2)
    const g2 = createAccessGate({ getToken: () => '', getVerifier: () => async () => null, env: {}, log: () => {} })
    expect(await g2.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(SUBJECT_HEADER).toBe('x-aimaestro-access-subject')
  })
})

describe('the verifier module: what it may and may not do (crew requirements, 2026-12-08)', () => {
  const verify = async (cred: string) => cred === 'member-1' ? { ok: true, subject: 'm1', role: 'owner' } : { ok: false }
  it('opens only its own declared routes, and only while it is loaded', async () => {
    let loaded = true
    const g = createAccessGate({ getToken: () => TOKEN, getVerifier: () => (loaded ? verify : null), getOpenPaths: () => ['/signin', '/oauth/callback'], env: {}, log: () => {} })
    expect(await g.check(req({ url: '/signin' }))).toMatchObject({ allow: true, why: 'open-path' })
    expect(await g.check(req({ url: '/signin/start?x=1' }))).toMatchObject({ allow: true, why: 'open-path' })
    expect(await g.check(req({ url: '/oauth/callback?code=abc' }))).toMatchObject({ allow: true, why: 'open-path' })
    expect(await g.check(req({ url: '/signinx' }))).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ url: '/api/agents' }))).toMatchObject({ allow: false, why: 'missing' })
    loaded = false
    expect(await g.check(req({ url: '/signin' }))).toMatchObject({ allow: false, why: 'missing' })
    expect(isOpenPath('/x', { extra: ['nope', 42 as unknown as string] })).toBe(false)
  })
  it('cannot turn the shared token off: a request with no credential is still refused', async () => {
    const g = createAccessGate({ getToken: () => TOKEN, getVerifier: () => async () => ({ ok: true, subject: 'anyone' }), env: {}, log: () => {} })
    expect(await g.check(req())).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
  })
  it('fails closed when the verifier does not answer in time, and logs it without the credential', async () => {
    const logs: string[] = []
    const g = createAccessGate({ getToken: () => '', getVerifier: () => () => new Promise(() => {}), verifierTimeoutMs: 20, env: {}, log: (m: string) => logs.push(m) })
    expect(await g.check(req({ headers: { authorization: 'Bearer secret-credential' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(logs.length).toBe(1)
    expect(logs[0]).toContain('failed closed')
    expect(logs[0]).toContain('no answer in 0.02 s')
    expect(logs[0]).not.toContain('secret-credential')
    expect(VERIFIER_TIMEOUT_MS).toBe(5000)
  })
  it('is on from the first request when a verifier is declared on disk, and refuses module credentials until it loads', async () => {
    let loaded: null | ((c: string) => Promise<{ ok: boolean; subject?: string }>) = null
    const g = createAccessGate({ getToken: () => '', getVerifier: () => loaded, getVerifierExpected: () => true, getOpenPaths: () => ['/signin'], env: {}, log: () => {} })
    expect(g.enabled).toBe(true)
    expect(g.verifierUnavailable).toBe(true)
    expect(await g.check(req())).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: false, why: 'verifier-unavailable' })
    expect(g._failures().size).toBe(0)
    expect(await g.check(req({ url: '/signin' }))).toMatchObject({ allow: false, why: 'missing' }) // its sign-in page opens only once it serves it
    expect(await g.check(req({ socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(await g.check(req({ url: '/api/v1/health' }))).toMatchObject({ allow: true, why: 'open-path' })
    expect(await g.accepts('member-1')).toBe(false)
    loaded = async (c: string) => ({ ok: c === 'member-1', subject: 'm1' })
    expect(g.verifierUnavailable).toBe(false)
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: true, why: 'verifier', subject: 'm1' })
    expect(await g.check(req({ url: '/signin' }))).toMatchObject({ allow: true, why: 'open-path' })
  })
  it('a declared verifier beside a shared token: the token keeps working while the module is missing', async () => {
    const g = createAccessGate({ getToken: () => TOKEN, getVerifier: () => null, getVerifierExpected: () => true, env: {}, log: () => {} })
    expect(await g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: false, why: 'verifier-unavailable' })
    expect(await g.accepts(TOKEN)).toBe(true)
  })
  it('a slow verifier within the limit still answers', async () => {
    const g = createAccessGate({ getToken: () => '', getVerifier: () => (c: string) => new Promise(r => setTimeout(() => r({ ok: c === 'member-1', subject: 'm1' }), 5)), verifierTimeoutMs: 200, env: {}, log: () => {} })
    expect(await g.check(req({ headers: { authorization: 'Bearer member-1' } }))).toMatchObject({ allow: true, why: 'verifier', subject: 'm1' })
  })
})

describe('the browser side', () => {
  it('tells a page load from a fetch', async () => {
    expect(wantsPage({ accept: 'text/html,application/xhtml+xml' })).toBe(true)
    expect(wantsPage({ 'sec-fetch-mode': 'navigate' })).toBe(true)
    expect(wantsPage({ accept: 'application/json' })).toBe(false)
    expect(wantsPage({ accept: 'text/html' }, 'POST')).toBe(false)
    expect(wantsPage({})).toBe(false)
  })
  it('sets an HttpOnly cookie, Secure over HTTPS, and never puts an outside URL in next', async () => {
    expect(cookieHeader(TOKEN)).toBe(`${COOKIE}=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${180 * 24 * 3600}`)
    expect(cookieHeader(TOKEN, { secure: true })).toContain('; Secure')
    expect(accessPage({ next: '/matrix?x=1' })).toContain('value="/matrix?x=1"')
    expect(accessPage({ next: 'https://evil.example/' })).toContain('value="/"')
    expect(accessPage({ next: '//evil.example/' })).toContain('value="/"')
    expect(accessPage({ next: '/\\evil.example/' })).toContain('value="/"')
    expect(accessPage({ next: '/\t/evil.example' })).toContain('value="/"')
    expect(accessPage({ next: '/"><script>' })).not.toContain('<script>')
    expect(accessPage({ error: true })).toContain('not the one')
    expect(clearCookieHeader()).toContain('Max-Age=0')
  })
  it('safeNext keeps a path of this origin and nothing else (open redirect, header injection; PR 974 review)', async () => {
    expect(safeNext('/matrix?x=1&y=2')).toBe('/matrix?x=1&y=2')
    expect(safeNext('/')).toBe('/')
    for (const bad of ['', undefined, 'https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '/x\r\nSet-Cookie: a=b', '/a\\b', 'matrix', '/\x7f']) {
      expect(safeNext(bad)).toBe('/')
    }
  })
})

describe('peers', () => {
  it('sends a configured host token as a Bearer, and nothing otherwise', async () => {
    expect(hostAuthHeaders({ token: ' abc ' })).toEqual({ Authorization: 'Bearer abc' })
    expect(hostAuthHeaders({})).toEqual({})
    expect(hostAuthHeaders(null)).toEqual({})
    expect(hostAuthHeaders({ token: 42 })).toEqual({})
    // never over an address where it would travel in the clear
    expect(hostAuthHeaders({ token: 'abc', url: 'http://10.0.0.79:23000' })).toEqual({})
    expect(hostAuthHeaders({ token: 'abc', url: 'http://100.70.0.1:23000' })).toEqual({ Authorization: 'Bearer abc' })
    expect(hostAuthHeaders({ token: 'abc' }, 'http://192.168.1.2:23000')).toEqual({})
  })
  it('reads the modes from the environment', async () => {
    expect(loopbackMode({})).toBe('allow')
    expect(loopbackMode({ AIMAESTRO_ACCESS_TOKEN_LOOPBACK: 'REQUIRE' })).toBe('require')
    expect(ampMode({})).toBe('open')
    expect(ampMode({ AIMAESTRO_ACCESS_TOKEN_AMP: 'require' })).toBe('require')
    expect(isOpenPath('/api/v1/route', { amp: 'require' })).toBe(false)
  })

  it('urlTransport names how an address travels', () => {
    expect(urlTransport('https://maestro.example.com')).toBe('https')
    expect(urlTransport('http://localhost:23000')).toBe('loopback')
    expect(urlTransport('http://127.0.0.1:23000')).toBe('loopback')
    expect(urlTransport('http://100.80.1.2:23000')).toBe('tailscale')
    expect(urlTransport('http://box.tail1234.ts.net:23000')).toBe('tailscale')
    expect(urlTransport('http://192.168.1.20:23000')).toBe('http')
    expect(urlTransport('not a url')).toBe('http')
  })
})

describe('an agent on another machine checks in with its own token (B054)', () => {
  const own = async (id: string, bearer: string) => id === 'acme-1' && bearer === 'agent-secret'
  const at = (o: Req = {}) => req({ method: 'POST', url: '/api/agents/acme-1/heartbeat', headers: { authorization: 'Bearer agent-secret' }, ...o })
  const make = (opts: object = {}) => createAccessGate({ getToken: () => TOKEN, checkAgentBearer: own, env: {}, log: () => {}, now: () => 1_000_000, ...opts })

  it('passes, with no subject and no role, and never asks the verifier', async () => {
    expect(await make().check(at())).toEqual({ allow: true, why: 'agent-heartbeat', subject: null, role: null })
    const asked: string[] = []
    const g = make({ getToken: () => '', getVerifier: () => async (c: string) => { asked.push(c); return null } })
    expect((await g.check(at())).allow).toBe(true)
    expect(asked).toEqual([])
  })
  it('opens nothing else', async () => {
    for (const [name, o, opts] of [
      ['another agent', { url: '/api/agents/acme-2/heartbeat' }, {}],
      ['another route of it', { url: '/api/agents/acme-1' }, {}],
      ['a longer path', { url: '/api/agents/acme-1/heartbeat/x' }, {}],
      ['a path that climbs', { url: '/api/agents/acme-1/heartbeat/../wake' }, {}],
      ['an encoded path', { url: '/api/agents/acme-1%2fwake/heartbeat' }, {}],
      ['a GET', { method: 'GET' }, {}],
      ['a wrong token', { headers: { authorization: 'Bearer nope' } }, {}],
      ['the token in a cookie', { headers: { cookie: `${COOKIE}=agent-secret` } }, {}],
      ['a WebSocket', {}, { upgrade: true }],
    ] as Array<[string, Req, object]>) expect((await make().check(at(o), opts)).allow, name).toBe(false)
  })
  it('never over plain HTTP from a LAN', async () => {
    expect(await make().check(at({ socket: { remoteAddress: '192.168.1.9' } }))).toMatchObject({ allow: false, why: 'insecure-transport' })
  })
  it('60 check-ins do not slow the address down; a check that fails refuses', async () => {
    const g = make()
    for (let i = 0; i < 60; i++) expect((await g.check(at())).allow).toBe(true)
    expect((await make({ checkAgentBearer: async () => { throw new Error('vault') } }).check(at())).allow).toBe(false)
  })
  it('also opens its own secret request (POST), for that agent only', async () => {
    const ask = (o: Req = {}) => at({ url: '/api/agents/acme-1/secret-requests', ...o })
    expect(await make().check(ask())).toEqual({ allow: true, why: 'agent-secret-request', subject: null, role: null })
    for (const [name, o] of [
      ['another agent', { url: '/api/agents/acme-2/secret-requests' }],
      ['an answer to a request', { url: '/api/agents/acme-1/secret-requests/abcdef12' }],
      ['the list', { method: 'GET' }],
      ['no token', { headers: {} }],
      ['a wrong token', { headers: { authorization: 'Bearer nope' } }],
    ] as Array<[string, Req]>) expect((await make().check(ask(o))).allow, name).toBe(false)
  })
})

describe('AMP behind the gate (docs/design/F058-AMP-BEHIND-THE-GATE.md)', () => {
  const GOOD = 'amp_live_sk_' + 'g'.repeat(64)
  const PENDING = 'amp_live_sk_' + 'p'.repeat(64)
  const ampGate = (env: Record<string, string> = { AIMAESTRO_ACCESS_TOKEN_AMP: 'require' }, approval = false) =>
    createAccessGate({ getToken: () => TOKEN, env, log: () => {}, now: () => 1_000_000,
      checkAmpKey: (k: string) => k === GOOD, getApprovalRequired: async () => approval })
  const bearer = (key: string, url = '/api/v1/route', method = 'POST') => req({ url, method, headers: { authorization: `Bearer ${key}` } })

  it('accepts an approved AMP key on /api/v1/* under require, with no subject and no role', async () => {
    expect(await ampGate().check(bearer(GOOD))).toEqual({ allow: true, why: 'amp-key', subject: null, role: null })
    expect(await ampGate().check(bearer(GOOD, '/api/v1/messages/pending', 'GET'))).toMatchObject({ allow: true, why: 'amp-key' })
  })

  it("an agent's own token opens its own tasks, chat, devices and calls, and nothing of another agent", async () => {
    const g = createAccessGate({ getToken: () => TOKEN, env: {}, log: () => {}, checkAgentBearer: async (id: string, b: string) => id === 'a1' && b === 'tok-a1' })
    const ask = async (method: string, url: string, agent: string | undefined = 'a1', token = 'tok-a1') =>
      (await g.check(req({ url, method, headers: { authorization: `Bearer ${token}`, ...(agent && { 'x-aimaestro-agent': agent }) } })))
    for (const [m, u] of [['GET', '/api/agents/a1/board'], ['POST', '/api/agents/a1/tasks'], ['PATCH', '/api/agents/a1/tasks/t1'], ['POST', '/api/agents/a1/tasks/t1/comments'],
      ['POST', '/api/agents/a1/chat/reactions'], ['GET', '/api/agents/a1/chat?limit=5'], ['POST', '/api/agents/a1/devices/d1/invoke'], ['GET', '/api/people'], ['POST', '/api/calls'], ['POST', '/api/calls/c1/events']])
      expect(await ask(m, u), `${m} ${u}`).toMatchObject({ allow: true, why: 'agent-own', role: null })
    for (const [m, u] of [['GET', '/api/agents/a2/board'], ['GET', '/api/agents'], ['GET', '/api/agents/a1'], ['DELETE', '/api/agents/a1'], ['POST', '/api/agents/a1/chat'], ['GET', '/api/calls'],
      ['POST', '/api/people'], ['GET', '/api/agents/a1/devices/networks'], ['GET', '/api/agents/a1/%62oard'], ['GET', '/api/agents/a1/tasks/../../a2/board'], ['GET', '/api/sessions']])
      expect((await ask(m, u)).allow, `${m} ${u}`).toBe(false)
    expect((await ask('GET', '/api/people', 'a2')).allow).toBe(false)
    expect((await ask('GET', '/api/people', '')).allow).toBe(false)
    expect((await ask('GET', '/api/people', 'a1', 'wrong')).allow).toBe(false)
  })

  it('a valid signed attachment link opens that attachment, GET and PUT, and nothing else', async () => {
    const asked: string[] = []
    const linkGate = (amp = 'require') => createAccessGate({ getToken: () => TOKEN, env: { AIMAESTRO_ACCESS_TOKEN_AMP: amp }, log: () => {},
      checkAttachmentLink: async (id: string, token: string) => { asked.push(id); if (token === 'boom') throw new Error('x'); return id === 'att_1' && token === '9.a+b' } })
    const ask = (url: string, method = 'PUT', opts = {}) => linkGate().check(req({ url, method }), opts)
    const good = '/api/v1/attachments/att_1/content?token=9.a%2Bb'
    for (const m of ['PUT', 'GET']) expect(await ask(good, m)).toEqual({ allow: true, why: 'attachment-link', subject: null, role: null })
    for (const [url, m, opts] of [
      ['/api/v1/attachments/att_1/content', 'PUT'], ['/api/v1/attachments/att_1/content?token=', 'PUT'],
      ['/api/v1/attachments/att_1/content?token=9.bad', 'PUT'], ['/api/v1/attachments/att_1/content?token=boom', 'PUT'],
      ['/api/v1/attachments/att_2/content?token=9.a%2Bb', 'PUT'], // another attachment
      [good, 'POST'], [good, 'DELETE'], [good, 'PUT', { upgrade: true }],
      ['/api/v1/attachments/att_1/confirm?token=9.a%2Bb', 'POST'], ['/api/v1/attachments/att_1?token=9.a%2Bb', 'GET'],
      ['/api/v1/attachments/att_1/content/../../../agents?token=9.a%2Bb', 'GET'], ['/api/agents?token=9.a%2Bb', 'GET'],
    ] as Array<[string, string, object?]>) expect((await ask(url, m, opts)).allow, `${m} ${url}`).toBe(false)
    expect(new Set(asked)).toEqual(new Set(['att_1', 'att_2']))
  })

  it('refuses a pending or unknown key and never counts an AMP-shaped Bearer', async () => {
    const g = ampGate()
    for (let i = 0; i < FAILS_BEFORE_DELAY * 2; i++) expect(await g.check(bearer(PENDING))).toEqual({ allow: false, why: 'wrong' })
    expect(g._failures().size).toBe(0)
    expect(await g.check(bearer(GOOD))).toMatchObject({ allow: true, why: 'amp-key' })
  })

  it('does not accept an AMP key off /api/v1 (a non-AMP path or the well-known prefix)', async () => {
    const g = ampGate()
    for (const url of ['/api/v1/../agents', '/api/v1/%2e%2e/config', '/api/v1//../agents']) expect(await g.check(bearer(GOOD, url, 'GET')), url).toMatchObject({ allow: false })
    expect(await g.check(bearer(GOOD, '/api/agents', 'GET'))).toMatchObject({ allow: false, why: 'wrong' })
    expect(await g.check(bearer(GOOD, '/.well-known/other', 'GET'))).toMatchObject({ allow: false })
    expect(await g.check(bearer(GOOD, '/api/v1x', 'GET'))).toMatchObject({ allow: false })
  })

  it('register passes with no credential only while approvalRequired is on; federation/deliver passes', async () => {
    const reg = req({ url: '/api/v1/register', method: 'POST' })
    expect(await ampGate(undefined, false).check(reg)).toMatchObject({ allow: false, why: 'missing' })
    expect(await ampGate(undefined, true).check(reg)).toMatchObject({ allow: true, why: 'open-path' })
    expect(await ampGate(undefined, true).check(req({ url: '/api/v1/register', method: 'GET' }))).toMatchObject({ allow: false })
    expect(await ampGate().check(req({ url: '/api/v1/federation/deliver', method: 'POST' }))).toMatchObject({ allow: true, why: 'open-path' })
    expect(await ampGate().check(req({ url: '/api/v1/federation/deliver/x', method: 'POST' }))).toMatchObject({ allow: false })
  })

  it('health, info and the well-known document need no credential under require (AMP 08-api), GET only', async () => {
    const g = ampGate()
    for (const url of ['/api/v1/health', '/api/v1/info', '/.well-known/agent-messaging.json']) {
      expect(await g.check(req({ url }))).toMatchObject({ allow: true, why: 'open-path' })
      expect(await g.check(req({ url, method: 'POST' }))).toMatchObject({ allow: false })
    }
    expect(await g.check(req({ url: '/api/v1/agents' }))).toMatchObject({ allow: false, why: 'missing' })
  })

  it('under amp open an AMP key adds nothing (the path is open anyway) and is not counted when asked behind the open path', async () => {
    const g = ampGate({})
    expect(await g.check(bearer(GOOD))).toMatchObject({ allow: true, why: 'open-path' })
    expect(await g.check(bearer(GOOD), { ignoreOpen: true })).toEqual({ allow: false, why: 'wrong' })
    expect(g._failures().size).toBe(0)
  })

  it('the mesh marker reasons: the shared token, a verifier credential or loopback, never an AMP key', async () => {
    expect([...MESH_OK_WHY].sort()).toEqual(['bearer', 'cookie', 'loopback', 'verifier'])
    const g = ampGate({})
    // what server.mjs asks on the open /api/v1/route: the caller's credential alone
    expect((await g.check(req({ url: '/api/v1/route', method: 'POST' }), { ignoreOpen: true, count: false })).allow).toBe(false)
    expect(await g.check(req({ url: '/api/v1/route', method: 'POST', socket: { remoteAddress: '127.0.0.1' } }), { ignoreOpen: true, count: false })).toMatchObject({ why: 'loopback' })
    expect(await g.check(bearer(TOKEN), { ignoreOpen: true, count: false })).toMatchObject({ allow: true, why: 'bearer' })
  })

  it('a pending key never becomes a 503 while a declared verifier is not loaded: checkAmpKey alone decides', async () => {
    const g = createAccessGate({ getToken: () => TOKEN, env: { AIMAESTRO_ACCESS_TOKEN_AMP: 'require' }, log: () => {}, now: () => 1_000_000,
      getVerifierExpected: () => true, checkAmpKey: (k: string) => k === GOOD })
    expect(await g.check(bearer(PENDING))).toEqual({ allow: false, why: 'wrong' })
    expect(await g.check(bearer(GOOD))).toMatchObject({ allow: true, why: 'amp-key' })
  })

  it('caps refused AMP-shaped Bearers per minute for the whole process (429), never a valid key, and resets each minute', async () => {
    let t = 60_000 * 1000
    const g = createAccessGate({ getToken: () => TOKEN, env: { AIMAESTRO_ACCESS_TOKEN_AMP: 'require' }, log: () => {}, now: () => t,
      checkAmpKey: (k: string) => k === GOOD })
    const from = (n: number) => ({ ...bearer(PENDING), socket: { remoteAddress: `100.70.0.${n % 250}` } })
    for (let i = 0; i < AMP_REFUSALS_PER_MINUTE; i++) expect(await g.check(from(i))).toEqual({ allow: false, why: 'wrong' })
    expect(await g.check(from(7))).toMatchObject({ allow: false, why: 'too-many' })
    expect(await g.check(bearer(GOOD))).toMatchObject({ allow: true, why: 'amp-key' })
    expect(await g.check(from(7), { ignoreOpen: true, count: false })).toEqual({ allow: false, why: 'wrong' })
    expect(g._failures().size).toBe(0)
    t += 60_000
    expect(await g.check(from(7))).toEqual({ allow: false, why: 'wrong' })
  })

  it('approving a registration needs an accepted credential: an AMP key or nothing is refused, the token or loopback pass', async () => {
    const g = ampGate(undefined, true)
    const url = '/api/registrations/abc/approve'
    expect(await g.check(req({ url, method: 'POST' }))).toMatchObject({ allow: false, why: 'missing' })
    expect(await g.check(bearer(GOOD, url))).toMatchObject({ allow: false })
    expect(await g.check(bearer(TOKEN, url))).toMatchObject({ allow: true, why: 'bearer' })
    expect(await g.check(req({ url, method: 'POST', socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
  })

  it('gate off: unchanged, everything passes', async () => {
    const g = createAccessGate({ getToken: () => '', env: { AIMAESTRO_ACCESS_TOKEN_AMP: 'require' }, log: () => {}, checkAmpKey: () => false })
    expect(await g.check(bearer(PENDING))).toEqual({ allow: true, why: 'off' })
    expect(await g.check(req({ url: '/api/v1/register', method: 'POST' }))).toEqual({ allow: true, why: 'off' })
  })
})

describe('held messages (/api/v1/quarantine)', () => {
  const gate = () => createAccessGate({ getToken: () => 'secret', env: {}, checkAmpKey: (k) => k === 'amp_live_sk_good', log: () => {} })
  const call = (url: string, o: Req = {}) => gate().check(req({ url, ...o }))

  it('needs a credential in the open mode too, however the path is written', async () => {
    for (const url of ['/api/v1/quarantine', '/api/v1/quarantine?localOnly=1', '/api/v1/quarantine/', '/api/v1/quarantine/qtn_1_ab/approve', '/api/v1/%71uarantine', '/api/v1/quarantin%65/qtn_1_ab', '/api/v1/%zz']) {
      expect(await call(url), url).toMatchObject({ allow: false, why: 'missing' })
    }
  })
  it('takes the shared token, a valid AMP key and loopback, and no other key', async () => {
    const url = '/api/v1/quarantine/qtn_1_ab'
    expect(await call(url, { headers: { authorization: 'Bearer secret' } })).toMatchObject({ allow: true, why: 'bearer' })
    expect(await call(url, { headers: { authorization: 'Bearer amp_live_sk_good' } })).toMatchObject({ allow: true, why: 'amp-key' })
    expect(await call(url, { headers: { authorization: 'Bearer amp_live_sk_bad' } })).toMatchObject({ allow: false, why: 'wrong' })
    expect(await call(url, { socket: { remoteAddress: '127.0.0.1' } })).toMatchObject({ allow: true, why: 'loopback' })
  })
  it('leaves the other message routes open', async () => {
    for (const url of ['/api/v1/route', '/api/v1/messages/pending', '/api/v1/quarantined']) expect(await call(url)).toMatchObject({ allow: true, why: 'open-path' })
  })
})

describe('internal headers the server sets for the routes', () => {
  const sent = () => ({
    headers: { [MESH_OK_HEADER]: '1', [HEALTH_FULL_HEADER]: '1', [SUBJECT_HEADER]: '{"subject":"x"}', host: 'h' } as Record<string, string>,
    rawHeaders: ['Host', 'h', 'X-AImaestro-Mesh-OK', '1', 'X-AImaestro-Health-Full', '1', 'X-AImaestro-Access-Subject', '{}'],
  })

  it('a client-sent mesh marker is stripped before the gate', () => {
    const r = sent()
    stripInternalHeaders(r)
    expect(r.headers[MESH_OK_HEADER]).toBeUndefined()
    expect(r.rawHeaders.map((h) => h.toLowerCase())).not.toContain(MESH_OK_HEADER)
  })

  it('a client-sent health-full header and subject header are stripped too', () => {
    const r = sent()
    stripInternalHeaders(r)
    expect(r.headers).toEqual({ host: 'h' })
    expect(r.rawHeaders).toEqual(['Host', 'h'])
  })

  it('server.mjs strips them first on every request and upgrade, before the gate, and sets them only through setInternalHeader', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8')
    const http = src.slice(src.indexOf('const server = createServer(async (req, res) => {'))
    expect(http.indexOf('stripInternalHeaders(req)')).toBeGreaterThan(-1)
    expect(http.indexOf('stripInternalHeaders(req)')).toBeLessThan(http.indexOf('accessGate.check(req)'))
    const upgrade = src.slice(src.indexOf("server.on('upgrade'"))
    expect(upgrade.indexOf('stripInternalHeaders(request)')).toBeGreaterThan(-1)
    expect(upgrade.indexOf('stripInternalHeaders(request)')).toBeLessThan(upgrade.indexOf('accessGate.check(request'))
    expect(src).not.toMatch(/req(uest)?\.headers\[(MESH_OK_HEADER|HEALTH_FULL_HEADER|SUBJECT_HEADER)\]\s*=/)
  })

  it('X-Forwarded-From is dropped (headers and rawHeaders) when the marker is not set, so no route makes an anonymous caller a peer host', () => {
    const r = { headers: { host: 'h', 'x-forwarded-from': 'peer-1' } as Record<string, string>, rawHeaders: ['Host', 'h', 'X-Forwarded-From', 'peer-1'] }
    stripInternalHeaders(r, ['x-forwarded-from'])
    expect(r.headers).toEqual({ host: 'h' })
    expect(r.rawHeaders).toEqual(['Host', 'h'])
    const src = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8')
    expect(src).toMatch(/if \(behind\.allow && MESH_OK_WHY\.has\(behind\.why\)\) setInternalHeader\(req, MESH_OK_HEADER, '1'\)\n\s*\/\/[^\n]*\n\s*else stripInternalHeaders\(req, \['x-forwarded-from'\]\)/)
    expect(src).toContain("pathOnly === '/api/v1/route' || req.headers['x-forwarded-from']")
  })

  it('setInternalHeader writes headers and rawHeaders', () => {
    const r = { headers: {} as Record<string, string>, rawHeaders: [] as string[] }
    setInternalHeader(r, MESH_OK_HEADER, '1')
    expect(r.headers[MESH_OK_HEADER]).toBe('1')
    expect(r.rawHeaders).toEqual([MESH_OK_HEADER, '1'])
  })
})
