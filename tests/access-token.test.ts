/** F058: the opt-in access token (lib/access-token.mjs). With no token set nothing changes; with one, every request and upgrade carries it. */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  createAccessGate, readToken, sameToken, bearerOf, cookieOf, isOpenPath, wantsPage, cookieHeader, clearCookieHeader, accessPage, parseForm,
  safeNext, hostAuthHeaders, loopbackMode, ampMode, FAILS_BEFORE_DELAY, FAIL_DELAY_MS, COOKIE, LOGOUT_PATH,
} from '@/lib/access-token.mjs'

const TOKEN = 'tk_' + 'a'.repeat(40)
type Req = { url?: string; method?: string; headers?: Record<string, string>; socket?: { remoteAddress?: string; encrypted?: boolean } }
const req = (o: Req = {}): Req => ({ url: '/api/agents', method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.9' }, ...o })
const gate = (token = TOKEN, env: Record<string, string> = {}, now = () => 1_000_000) =>
  createAccessGate({ getToken: () => token, env, log: () => {}, now })

describe('readToken', () => {
  it('reads the file first, then the environment, trimmed; nothing means off', () => {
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
  it('compares without leaking on empty or non-string values', () => {
    expect(sameToken(TOKEN, TOKEN)).toBe(true)
    expect(sameToken(TOKEN, TOKEN + 'x')).toBe(false)
    expect(sameToken('', '')).toBe(false)
    expect(sameToken(undefined as unknown as string, TOKEN)).toBe(false)
  })
  it('reads a Bearer and the cookie', () => {
    expect(bearerOf({ authorization: `Bearer ${TOKEN}` })).toBe(TOKEN)
    expect(bearerOf({ authorization: `bearer  ${TOKEN}` })).toBe(TOKEN)
    expect(bearerOf({ authorization: 'Basic abc' })).toBeNull()
    expect(cookieOf({ cookie: `theme=dark; ${COOKIE}=${encodeURIComponent(TOKEN)}; x=1` })).toBe(TOKEN)
    expect(cookieOf({ cookie: 'theme=dark' })).toBeNull()
    expect(cookieOf({})).toBeNull()
  })
  it('parses the access form', () => {
    expect(parseForm(`token=${encodeURIComponent(TOKEN)}&next=%2Fmatrix`)).toEqual({ token: TOKEN, next: '/matrix' })
    expect(parseForm('a=1+2')).toEqual({ a: '1 2' })
  })
})

describe('the gate when no token is set', () => {
  it('allows everything, as before', () => {
    const g = gate('')
    expect(g.enabled).toBe(false)
    expect(g.check(req())).toEqual({ allow: true, why: 'off' })
    expect(g.check(req({ url: '/term?name=x' }), { upgrade: true })).toEqual({ allow: true, why: 'off' })
  })
})

describe('the gate with a token', () => {
  it('refuses a request without a credential and accepts a Bearer or the cookie', () => {
    const g = gate()
    expect(g.enabled).toBe(true)
    expect(g.check(req())).toMatchObject({ allow: false, why: 'missing' })
    expect(g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
    expect(g.check(req({ headers: { cookie: `${COOKIE}=${TOKEN}` } }))).toMatchObject({ allow: true, why: 'cookie' })
    expect(g.check(req({ headers: { authorization: 'Bearer nope' } }))).toMatchObject({ allow: false, why: 'wrong' })
    expect(g.check(req({ headers: { cookie: `${COOKIE}=nope` } }))).toMatchObject({ allow: false, why: 'wrong' })
  })

  it('covers a WebSocket upgrade the same way', () => {
    const g = gate()
    expect(g.check(req({ url: '/term?name=a' }), { upgrade: true })).toMatchObject({ allow: false, why: 'missing' })
    expect(g.check(req({ url: '/term?name=a', headers: { cookie: `${COOKIE}=${TOKEN}` } }), { upgrade: true })).toMatchObject({ allow: true, why: 'cookie' })
    expect(g.check(req({ url: '/mesh?from=b', headers: { authorization: `Bearer ${TOKEN}` } }), { upgrade: true })).toMatchObject({ allow: true, why: 'bearer' })
  })

  it('lets loopback through without a Forwarded header, and not through a proxy on the same machine', () => {
    const g = gate()
    expect(g.check(req({ socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(g.check(req({ socket: { remoteAddress: '::ffff:127.0.0.1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(g.check(req({ socket: { remoteAddress: '::1' } }))).toMatchObject({ allow: true, why: 'loopback' })
    expect(g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '203.0.113.5' } }))).toMatchObject({ allow: false, why: 'missing' })
    expect(g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { forwarded: 'for=203.0.113.5' } }))).toMatchObject({ allow: false, why: 'missing' })
  })

  it('AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require closes the loopback allowance', () => {
    const g = gate(TOKEN, { AIMAESTRO_ACCESS_TOKEN_LOOPBACK: 'require' })
    expect(g.loopback).toBe('require')
    expect(g.check(req({ socket: { remoteAddress: '127.0.0.1' } }))).toMatchObject({ allow: false, why: 'missing' })
    expect(g.check(req({ socket: { remoteAddress: '127.0.0.1' }, headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
  })

  it('leaves signed AMP federation, the well-known document, health and the access page open by default', () => {
    const g = gate()
    for (const url of ['/api/v1/health', '/api/v1/route', '/api/v1/messages', '/.well-known/agent-messaging.json', '/access', '/access?next=%2F', LOGOUT_PATH]) {
      expect(g.check(req({ url }))).toMatchObject({ allow: true, why: 'open-path' })
    }
    expect(g.check(req({ url: '/api/v1health' }))).toMatchObject({ allow: false })
    expect(g.check(req({ url: '/api/agents' }))).toMatchObject({ allow: false })
  })

  it('AIMAESTRO_ACCESS_TOKEN_AMP=require closes federation too', () => {
    const g = gate(TOKEN, { AIMAESTRO_ACCESS_TOKEN_AMP: 'require' })
    expect(g.amp).toBe('require')
    expect(g.check(req({ url: '/api/v1/route', method: 'POST' }))).toMatchObject({ allow: false, why: 'missing' })
    expect(g.check(req({ url: '/access' }))).toMatchObject({ allow: true, why: 'open-path' })
  })

  it('slows down an address after repeated wrong tokens, and forgets them after the window', () => {
    let t = 1_000_000
    const g = gate(TOKEN, {}, () => t)
    const bad = req({ headers: { authorization: 'Bearer nope' } })
    for (let i = 0; i < FAILS_BEFORE_DELAY; i++) expect(g.check(bad)).toMatchObject({ allow: false, why: 'wrong' })
    const slowed = g.check(bad)
    expect(slowed).toMatchObject({ allow: false, why: 'too-many' })
    expect(slowed.delay).toBeGreaterThan(0)
    expect(slowed.delay).toBeLessThanOrEqual(FAIL_DELAY_MS)
    // the right token passes even while the address is slowed (behind a load balancer the address is everyone's)
    expect(g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))).toMatchObject({ allow: true, why: 'bearer' })
    // another address is not affected
    expect(g.check(req({ socket: { remoteAddress: '10.0.0.10' }, headers: { authorization: 'Bearer nope' } }))).toMatchObject({ allow: false, why: 'wrong' })
    t += FAIL_DELAY_MS + 1
    expect(g.check(bad)).toMatchObject({ allow: false, why: 'wrong' })
    t += 61_000
    expect(g.check(bad)).toMatchObject({ allow: false, why: 'wrong' }) // the old failures are outside the window
    expect(g._failures().get('10.0.0.9').times.length).toBe(1)
  })

  it('does not count requests with no token, so bots behind a load balancer cannot lock the users out (PR 974 review)', () => {
    let t = 0
    const g = gate('SECRET', {}, () => t)
    const lb = '10.0.0.5'
    for (let i = 0; i < 5; i++) expect(g.check({ url: '/', headers: {}, socket: { remoteAddress: lb } })).toMatchObject({ allow: false, why: 'missing' })
    t += 100
    expect(g.check({ url: '/api/sessions', headers: { authorization: 'Bearer SECRET' }, socket: { remoteAddress: lb } })).toMatchObject({ allow: true, why: 'bearer' })
    expect(g._failures().size).toBe(0)
  })

  it('miss() counts a wrong token typed on the access page', () => {
    let t = 5_000
    const g = gate(TOKEN, {}, () => t)
    const r = req({ url: '/access', method: 'POST' })
    for (let i = 0; i < FAILS_BEFORE_DELAY; i++) expect(g.miss(r)).toEqual({ delay: 0 })
    expect(g.miss(r).delay).toBeGreaterThan(0)
    t += FAIL_DELAY_MS + 1
    expect(g.miss(r)).toEqual({ delay: 0 })
  })

  it('accepts() is the access page check and a rotation is read within the cache window', () => {
    let token = TOKEN
    let t = 0
    const g = createAccessGate({ getToken: () => token, env: {}, log: () => {}, now: () => t })
    expect(g.accepts(TOKEN)).toBe(true)
    expect(g.accepts('nope')).toBe(false)
    token = 'rotated'
    expect(g.accepts('rotated')).toBe(false) // cached
    t += 11_000
    expect(g.accepts('rotated')).toBe(true)
    expect(g.accepts(TOKEN)).toBe(false)
  })

  it('warns once when a token travels over plain HTTP from another machine', () => {
    const logs: string[] = []
    const g = createAccessGate({ getToken: () => TOKEN, env: {}, log: (m: string) => logs.push(m) })
    g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))
    g.check(req({ headers: { authorization: `Bearer ${TOKEN}` } }))
    expect(logs.length).toBe(1)
    expect(logs[0]).toContain('plain HTTP')
    const logs2: string[] = []
    const g2 = createAccessGate({ getToken: () => TOKEN, env: {}, log: (m: string) => logs2.push(m) })
    g2.check(req({ headers: { authorization: `Bearer ${TOKEN}`, 'x-forwarded-proto': 'https' } }))
    g2.check(req({ headers: { authorization: `Bearer ${TOKEN}` }, socket: { remoteAddress: '10.0.0.9', encrypted: true } }))
    expect(logs2).toEqual([])
  })
})

describe('the browser side', () => {
  it('tells a page load from a fetch', () => {
    expect(wantsPage({ accept: 'text/html,application/xhtml+xml' })).toBe(true)
    expect(wantsPage({ 'sec-fetch-mode': 'navigate' })).toBe(true)
    expect(wantsPage({ accept: 'application/json' })).toBe(false)
    expect(wantsPage({ accept: 'text/html' }, 'POST')).toBe(false)
    expect(wantsPage({})).toBe(false)
  })
  it('sets an HttpOnly cookie, Secure over HTTPS, and never puts an outside URL in next', () => {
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
  it('safeNext keeps a path of this origin and nothing else (open redirect, header injection; PR 974 review)', () => {
    expect(safeNext('/matrix?x=1&y=2')).toBe('/matrix?x=1&y=2')
    expect(safeNext('/')).toBe('/')
    for (const bad of ['', undefined, 'https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '/x\r\nSet-Cookie: a=b', '/a\\b', 'matrix', '/\x7f']) {
      expect(safeNext(bad)).toBe('/')
    }
  })
})

describe('peers', () => {
  it('sends a configured host token as a Bearer, and nothing otherwise', () => {
    expect(hostAuthHeaders({ token: ' abc ' })).toEqual({ Authorization: 'Bearer abc' })
    expect(hostAuthHeaders({})).toEqual({})
    expect(hostAuthHeaders(null)).toEqual({})
    expect(hostAuthHeaders({ token: 42 })).toEqual({})
  })
  it('reads the modes from the environment', () => {
    expect(loopbackMode({})).toBe('allow')
    expect(loopbackMode({ AIMAESTRO_ACCESS_TOKEN_LOOPBACK: 'REQUIRE' })).toBe('require')
    expect(ampMode({})).toBe('open')
    expect(ampMode({ AIMAESTRO_ACCESS_TOKEN_AMP: 'require' })).toBe('require')
    expect(isOpenPath('/api/v1/route', { amp: 'require' })).toBe(false)
  })
})
