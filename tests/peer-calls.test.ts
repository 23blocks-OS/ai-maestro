import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import http from 'http'
import type { AddressInfo } from 'net'
import { parsePeerPath, peerTokenHeaders, forwardToPeer, installPeerTokens } from '@/lib/peer-calls.mjs'
import { sameOriginFor, setTokenHosts } from '@/lib/https-agent-calls'

const listen = (h: http.RequestListener) => new Promise<http.Server>((ok) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => ok(s)) })
const urlOf = (s: http.Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`

describe('parsePeerPath', () => {
  it('gives the host and the path', () => {
    expect(parsePeerPath('/api/peer/acme-mini/api/messages?agent=a&x=1')).toEqual({ hostId: 'acme-mini', path: '/api/messages?agent=a&x=1' })
  })
  it('refuses anything that is not one /api path of one host', () => {
    for (const bad of ['/api/peer/acme', '/api/peer/acme/', '/api/peer/acme/access', '/api/peer/acme/api/../access', '/api/peer/acme/api/%2e%2e/access',
      '/api/peer/a/api/peer/b/api/x', '/api/peer/a/api//peer/b/api/x', '/api/peer/a%2fb/api/x', '/api/peer//evil.example/api/x', '/api/peer/a//evil.example/api/x']) expect(parsePeerPath(bad), bad).toBeNull()
  })
})

describe('peerTokenHeaders', () => {
  const hosts = [{ id: 'acme', url: 'http://100.64.0.2:23000', token: 't0k' }, { id: 'lan', url: 'http://192.168.1.5:23000', token: 't1k' }, { id: 'open', url: 'http://100.64.0.3:23000' }]
  it('only for a configured host with a token, by exact origin', () => {
    expect(peerTokenHeaders('http://100.64.0.2:23000/api/x', hosts)).toEqual({ Authorization: 'Bearer t0k' })
    for (const u of ['http://100.64.0.2:23001/', 'http://100.64.0.2:23000@evil.example/', 'http://100.64.0.2:23000.evil.example/', 'http://100.64.0.3:23000/', 'not a url']) expect(peerTokenHeaders(u, hosts), u).toEqual({})
  })
  it('never in the clear on a LAN', () => expect(peerTokenHeaders('http://192.168.1.5:23000/api/x', hosts)).toEqual({}))
})

describe('calls to a host with an access token', () => {
  let peer: http.Server, front: http.Server, seen: { url?: string; headers: http.IncomingHttpHeaders; body: string }
  let hosts: Array<{ id: string; url: string; token: string }> = []
  const realFetch = globalThis.fetch
  beforeAll(async () => {
    peer = await listen((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        seen = { url: req.url, headers: req.headers, body }
        res.writeHead(req.headers.authorization === 'Bearer t0k' ? 200 : 401, { 'Content-Type': 'text/html', 'Set-Cookie': 'a=b' })
        res.end('<p>page</p>')
      })
    })
    hosts = [{ id: 'acme', url: urlOf(peer), token: 't0k' }]
    front = await listen((req, res) => forwardToPeer(req, res, urlOf(peer), parsePeerPath(req.url)!.path, hosts))
  })
  afterAll(() => { peer.close(); front.close(); globalThis.fetch = realFetch })

  it('a forwarded request carries the peer\'s token and not this host\'s credentials', async () => {
    const res = await realFetch(`${urlOf(front)}/api/peer/acme/api/messages?agent=a`, { method: 'POST', body: '{"n":1}', headers: { Cookie: 'aimaestro_access=mine', Authorization: 'Bearer mine', 'Content-Type': 'application/json' } })
    expect(res.status).toBe(200)
    expect(seen.url).toBe('/api/messages?agent=a')
    expect(seen.body).toBe('{"n":1}')
    expect(seen.headers.authorization).toBe('Bearer t0k')
    expect(seen.headers.cookie).toBeUndefined()
    expect(seen.headers['x-aim-forwarded']).toBe('1')
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(res.headers.get('content-security-policy')).toContain('sandbox')
  })
  it('a peer that is down is a 502', async () => {
    const dead = await listen((req, res) => forwardToPeer(req, res, 'http://127.0.0.1:1', '/api/x', []))
    expect((await realFetch(`${urlOf(dead)}/x`)).status).toBe(502)
    dead.close()
  })
  it('every fetch of the server carries it, unless the call has its own', async () => {
    installPeerTokens(() => hosts)
    expect((await fetch(`${urlOf(peer)}/api/x`, { headers: { Accept: 'text/html' } })).status).toBe(200)
    expect(seen.headers.accept).toBe('text/html')
    expect((await fetch(new Request(`${urlOf(peer)}/api/x`, { method: 'POST', body: 'b' }))).status).toBe(200)
    expect(seen.body).toBe('b')
    expect((await fetch(`${urlOf(peer)}/api/x`, { headers: { Authorization: 'Bearer own' } })).status).toBe(401)
  })
})

describe('the dashboard asks this host for a host with a token', () => {
  it('every /api call, on http too; other hosts are left alone', () => {
    setTokenHosts([{ id: 'acme', url: 'http://100.64.0.2:23000', hasToken: true }, { id: 'me', url: 'http://100.64.0.1:23000', hasToken: true, isSelf: true }, { id: 'open', url: 'http://100.64.0.3:23000', hasToken: false }])
    const at = (u: string) => sameOriginFor(u, 'http:', 'http://100.64.0.1:23000')
    expect(at('http://100.64.0.2:23000/api/messages?agent=a')).toBe('/api/peer/acme/api/messages?agent=a')
    expect(at('http://100.64.0.2:23000/other')).toBeNull()
    expect(at('http://100.64.0.3:23000/api/messages')).toBeNull()
    expect(at('http://100.64.0.1:23000/api/messages')).toBeNull()
    expect(at('/api/messages')).toBeNull()
    setTokenHosts([])
    expect(at('http://100.64.0.2:23000/api/messages?agent=a')).toBeNull()
  })
})
