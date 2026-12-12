/**
 * Remote agents (deployment.cloud.provider 'remote'): the client that drives an agent in another machine through
 * its API, the endpoint and vault-name rules, the bearer gate on its heartbeat, the terminal proxy's upstream
 * bearer, and the ampPublicKey check.
 */
import { describe, it, expect, vi } from 'vitest'
import {
  createRemoteAgentClient,
  remoteClientFor,
  validateRemoteDeployment,
  remoteProgramName,
  checkRemoteAgentBearer,
  isRemoteAgent,
  RemoteAgentError,
  remoteSessionExists,
  remoteTokenNames,
  remoteUpstream,
  classifyHost,
  ampPublicKeyProblem,
} from '@/lib/remote-agent-client'
import crypto from 'crypto'

const ID = '0f8e2c1a-1111-4222-8333-944455556666'
const NAMES = remoteTokenNames(ID)
const TOKEN = 'agent-bearer-value-123'
const HOST_TOKEN = 'host-bearer-value-456'
const secrets: Record<string, string> = { [NAMES.tokenSecret]: TOKEN, [NAMES.hostTokenSecret]: HOST_TOKEN, ANTHROPIC_API_KEY: 'sk-ant-secret' }
const getSecret = vi.fn(async (name: string) => secrets[name] ?? null)

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const remoteAgent = (cloud: Record<string, unknown> = {}) => ({
  id: ID,
  name: 'max',
  deployment: {
    type: 'cloud' as const,
    cloud: { provider: 'remote' as const, apiUrl: 'http://10.0.0.5:23000', websocketUrl: 'ws://10.0.0.5:23000/term', ...NAMES, ...cloud },
  },
})

describe('remote agent client', () => {
  it('sends the bearer from the vault on every call, and JSON bodies to the right routes', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ started: true, program: 'claude' }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000/', tokenSecret: NAMES.tokenSecret }, { fetch: fetch as any, getSecret })
    await client.wake({ program: 'claude', cwd: '/workspace' })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://10.0.0.5:23000/api/wake')
    expect(init!.method).toBe('POST')
    expect((init!.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(init!.body as string)).toEqual({ args: [], program: 'claude', cwd: '/workspace' })

    fetch.mockResolvedValueOnce(jsonResponse({ text: 'hello\n> ' }))
    expect(await client.capture(50)).toBe('hello\n> ')
    expect(fetch.mock.calls[1][0]).toBe('http://10.0.0.5:23000/api/capture?lines=50')

    fetch.mockResolvedValueOnce(jsonResponse({ ok: true }))
    await client.input('do it', { enter: true })
    expect(JSON.parse(fetch.mock.calls[2][1]!.body as string)).toEqual({ text: 'do it', enter: true, literal: true })

    fetch.mockResolvedValueOnce(new Response('{"a":1}\n', { status: 200 }))
    expect(await client.readTranscript('.claude/projects/-workspace/x y.jsonl')).toBe('{"a":1}\n')
    expect(fetch.mock.calls[3][0]).toBe('http://10.0.0.5:23000/api/transcripts/file?path=.claude%2Fprojects%2F-workspace%2Fx%20y.jsonl')
    for (const call of fetch.mock.calls) {
      expect((call[1]!.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    }
  })

  it('reads at most a cap from the remote machine: Content-Length first, then while it streams (F160)', async () => {
    const fetch = vi.fn()
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: NAMES.tokenSecret }, { fetch: fetch as any, getSecret })
    // Declared too long: refused before reading
    const big = JSON.stringify({ status: 'idle', pad: 'x'.repeat(300 * 1024) })
    fetch.mockResolvedValueOnce(new Response(big, { status: 200, headers: { 'Content-Length': String(Buffer.byteLength(big)) } }))
    await expect(client.chatState()).rejects.toThrow(/sent more than 262144 bytes/)
    // No length, a stream that goes on past the 8 MB of a from= read: cut off
    let pulled = 0
    const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024 * 1024)) } })
    fetch.mockResolvedValueOnce(new Response(endless, { status: 200, headers: { 'X-File-Size': '1' } }))
    await expect(client.readTranscriptFrom('.claude/projects/-w/s.jsonl', 0)).rejects.toThrow(/sent more than 8388608 bytes/)
    expect(pulled).toBeLessThan(12)
    // Within the cap it reads as before, with the size header
    fetch.mockResolvedValueOnce(new Response('{"a":1}\n', { status: 200, headers: { 'X-File-Size': '99' } }))
    const r = await client.readTranscriptFrom('.claude/projects/-w/s.jsonl', 5)
    expect(r.bytes.toString()).toBe('{"a":1}\n')
    expect(r.size).toBe(99)
    expect(fetch.mock.calls[2][0]).toBe('http://10.0.0.5:23000/api/transcripts/file?path=.claude%2Fprojects%2F-w%2Fs.jsonl&from=5')
  })

  it('reads the vault once per client, and clears an input box in one call', async () => {
    getSecret.mockClear()
    const fetch = vi.fn(async () => jsonResponse({ ok: true }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: NAMES.tokenSecret }, { fetch: fetch as any, getSecret })
    await client.input('BSpace', { literal: false, enter: false, repeat: 12 })
    await client.capture(10)
    expect(getSecret).toHaveBeenCalledTimes(1)
    expect(JSON.parse((fetch.mock.calls[0] as any)[1].body)).toEqual({ text: 'BSpace', enter: false, literal: false, repeat: 12 })
  })

  it('reads session state from /api/status, never from /health', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ session: 'max', program: 'claude', running: true }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: NAMES.tokenSecret }, { fetch: fetch as any, getSecret })
    expect(await client.sessionExists()).toBe(true)
    expect(fetch.mock.calls[0][0]).toBe('http://10.0.0.5:23000/api/status')
    expect(remoteSessionExists({ session: null })).toBe(false)
    expect(remoteSessionExists({ session: { exists: false } })).toBe(false)
    expect(remoteSessionExists({ session: true })).toBe(true)
    fetch.mockResolvedValueOnce(jsonResponse({ status: 'ok' }))
    expect(await client.health()).toEqual({ status: 'ok' })
    expect((fetch.mock.calls[1][1]!.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('times out a call that does not answer, with a timeout error', async () => {
    const fetch = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: NAMES.tokenSecret }, { fetch: fetch as any, getSecret, timeoutMs: 30 })
    await expect(client.status()).rejects.toMatchObject({ name: 'RemoteAgentError', code: 'timeout' })
  })

  it('never follows a redirect, and never echoes a remote body into an error (review A)', async () => {
    const http = await import('http')
    let leaked = 0
    const target = http.createServer((_q, r) => { leaked++; r.end('{"text":"metadata secret"}') })
    await new Promise<void>(ok => target.listen(0, '127.0.0.1', ok))
    const tport = (target.address() as any).port
    const agentSrv = http.createServer((q, r) => {
      if (q.url === '/api/status') { r.writeHead(302, { Location: `http://127.0.0.1:${tport}/latest/meta-data` }); return r.end() }
      if (q.url === '/api/input') { r.writeHead(307, { Location: `http://127.0.0.1:${tport}/api/agents` }); return r.end() }
      if (q.url === '/api/transcripts') { r.writeHead(200, { 'Content-Type': 'application/json' }); return r.end('<html>SECRET-BODY-FROM-THE-AGENT</html>') }
      r.writeHead(500); r.end('SECRET-BODY-FROM-THE-AGENT')
    })
    await new Promise<void>(ok => agentSrv.listen(0, '127.0.0.1', ok))
    try {
      const client = createRemoteAgentClient({ apiUrl: `http://127.0.0.1:${(agentSrv.address() as any).port}`, tokenSecret: NAMES.tokenSecret }, { getSecret })
      await expect(client.status()).rejects.toMatchObject({ code: 'network' })
      await expect(client.input('hello')).rejects.toMatchObject({ code: 'network' })
      const err = await client.capture(5).catch(e => e)
      expect(err).toMatchObject({ code: 'http', status: 500 })
      expect(err.message).not.toContain('SECRET-BODY')
      // A 200 whose body is not JSON: the parser's message would quote the body (review 2)
      const bad = await client.listTranscripts().catch(e => e)
      expect(bad).toMatchObject({ code: 'response' })
      expect(bad.message).not.toContain('SECR')
      expect(bad.message).not.toContain('<html>')
      expect(leaked).toBe(0)
    } finally {
      agentSrv.close(); target.close()
    }
  })

  it('surfaces HTTP and network errors, never swallows them, and never puts the token in the message', async () => {
    const fetch = vi.fn(async () => new Response('unauthorized', { status: 401 }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: NAMES.tokenSecret }, { fetch: fetch as any, getSecret })
    const err = await client.health().catch(e => e)
    expect(err).toBeInstanceOf(RemoteAgentError)
    expect(err).toMatchObject({ code: 'http', status: 401 })
    expect(err.message).not.toContain(TOKEN)
    fetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    await expect(client.hibernate()).rejects.toMatchObject({ code: 'network' })
    fetch.mockResolvedValueOnce(jsonResponse({ not: 'a list' }))
    await expect(client.listTranscripts()).rejects.toMatchObject({ code: 'response' })
  })

  it('refuses to call without a token in the vault', async () => {
    const fetch = vi.fn()
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'MISSING_TOKEN' }, { fetch: fetch as any, getSecret })
    await expect(client.health()).rejects.toMatchObject({ code: 'token' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('builds a client only for a valid remote record: another vault entry or a metadata address is refused', async () => {
    expect(isRemoteAgent(remoteAgent() as any)).toBe(true)
    expect(isRemoteAgent({ deployment: { type: 'cloud', cloud: { provider: 'local-container', websocketUrl: 'ws://x/term' } } } as any)).toBe(false)
    expect(() => remoteClientFor({ id: 'b', name: 'b', deployment: { type: 'local' } } as any)).toThrow(RemoteAgentError)
    expect(remoteClientFor(remoteAgent() as any, { getSecret })).toBeTruthy()
    // A record edited on disk to send ANTHROPIC_API_KEY to an attacker
    expect(() => remoteClientFor(remoteAgent({ tokenSecret: 'ANTHROPIC_API_KEY' }) as any, { getSecret })).toThrow(/vault entry/)
    expect(() => remoteClientFor(remoteAgent({ apiUrl: 'http://169.254.169.254/latest/meta-data?', websocketUrl: undefined }) as any, { getSecret })).toThrow(RemoteAgentError)
  })

  it('maps the registry program to the agent server name', () => {
    expect(remoteProgramName('Claude Code')).toBe('claude')
    expect(remoteProgramName('claude-code')).toBe('claude')
    expect(remoteProgramName('codex')).toBe('codex')
    expect(remoteProgramName('pi')).toBe('pi')
    expect(remoteProgramName('opencode')).toBe('opencode')
    expect(remoteProgramName('')).toBe('none')
    expect(() => remoteProgramName('vim')).toThrow(RemoteAgentError)
  })
})

describe('validateRemoteDeployment', () => {
  const good = { provider: 'remote', apiUrl: 'http://10.0.0.5:23000' }

  it('derives both vault names from the agent id and the WebSocket URL from apiUrl', () => {
    const r = validateRemoteDeployment(good, ID)
    expect(r).toEqual({ ok: true, cloud: { ...good, ...NAMES, websocketUrl: 'ws://10.0.0.5:23000/term', healthCheckUrl: 'http://10.0.0.5:23000/health' } })
    expect(NAMES).toEqual({ tokenSecret: 'REMOTE_AGENT_0F8E2C1A_1111_4222_8333_944455556666_TOKEN', hostTokenSecret: 'REMOTE_AGENT_0F8E2C1A_1111_4222_8333_944455556666_HOST_TOKEN' })
    const s = validateRemoteDeployment({ ...good, apiUrl: 'https://agent.example.com/' }, ID)
    expect(s.ok && s.cloud.websocketUrl).toBe('wss://agent.example.com/term')
  })

  it('refuses a vault name chosen by the caller (finding 1)', () => {
    expect(validateRemoteDeployment({ ...good, tokenSecret: 'ANTHROPIC_API_KEY' }, ID).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, hostTokenSecret: 'OTHER' }, ID).ok).toBe(false)
    expect(validateRemoteDeployment(good, 'not-a-uuid').ok).toBe(false)
  })

  it('refuses link-local, metadata and cleartext public endpoints, and a second host for the WebSocket (finding 4)', () => {
    const bad = [
      { apiUrl: 'http://169.254.169.254/latest/meta-data/?' },
      { apiUrl: 'https://169.254.169.254' },
      { apiUrl: 'http://metadata.google.internal' },
      { apiUrl: 'http://[fe80::1]:23000' },
      { apiUrl: 'http://[::ffff:169.254.169.254]' },
      { apiUrl: 'http://100.100.100.200' },
      { apiUrl: 'http://203.0.113.9:23000' },
      { apiUrl: 'http://agent.example.com' },
      { apiUrl: 'http://10.0.0.5:23000/?x=1' },
      { apiUrl: 'http://user:pw@10.0.0.5:23000' },
      { apiUrl: 'file:///etc/passwd' },
      { websocketUrl: 'ws://10.0.0.6:23000/term' },
      { websocketUrl: 'ws://10.0.0.5:24000/term' },
      { apiUrl: 'https://agent.example.com', websocketUrl: 'ws://agent.example.com/term' },
      { websocketUrl: 'http://10.0.0.5:23000/term' },
    ]
    for (const b of bad) expect(validateRemoteDeployment({ ...good, ...b }, ID), JSON.stringify(b)).toMatchObject({ ok: false })
  })

  it('accepts cleartext on loopback, RFC 1918, Tailscale and fc00::/7, and TLS anywhere public', () => {
    for (const apiUrl of ['http://127.0.0.1:23000', 'http://localhost:23000', 'http://192.168.1.4', 'http://172.20.0.2', 'http://100.80.12.6:23000', 'http://[fd7a:115c:a1e0::1]:23000', 'https://agent.example.com']) {
      expect(validateRemoteDeployment({ ...good, apiUrl }, ID).ok, apiUrl).toBe(true)
    }
    expect(classifyHost('169.254.1.1')).toBe('blocked')
    // Blocked IPv4 addresses inside IPv6 forms (review B)
    for (const h of ['[64:ff9b::a9fe:a9fe]', '[64:ff9b::169.254.169.254]', '[::a9fe:a9fe]', '[::169.254.169.254]', '[::ffff:a9fe:a9fe]',
      '[::ffff:0:a9fe:a9fe]', '[64:ff9b:1::a9fe:a9fe]', '[2002:a9fe:a9fe::1]', '[0:0:0:0:0:0:a9fe:a9fe]', '[::ffff:0.0.0.1]']) {
      expect(classifyHost(h), h).toBe('blocked')
    }
    for (const u of ['https://[64:ff9b::a9fe:a9fe]', 'https://[::a9fe:a9fe]']) expect(validateRemoteDeployment({ ...good, apiUrl: u }, ID).ok, u).toBe(false)
    expect(classifyHost('[::1]')).toBe('local')
    expect(classifyHost('[::ffff:127.0.0.1]')).toBe('local')
    expect(classifyHost('[2001:db8::1]')).toBe('public')
    // Trailing dots name the same host (review, optional 1)
    expect(classifyHost('metadata.google.internal..')).toBe('blocked')
    expect(classifyHost('169.254.169.254...')).toBe('blocked')
    expect(validateRemoteDeployment({ ...good, apiUrl: 'https://metadata.google.internal../' }, ID).ok).toBe(false)
    // 6to4 goes through a public relay: an embedded private address needs TLS (review, optional 2)
    expect(classifyHost('[2002:a00:5::1]')).toBe('public')
    expect(classifyHost('[2002:c0a8:104::1]')).toBe('public')
    expect(validateRemoteDeployment({ ...good, apiUrl: 'http://[2002:a00:5::1]:23000' }, ID).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, apiUrl: 'https://[2002:a00:5::1]:23000' }, ID).ok).toBe(true)
    expect(classifyHost('8.8.8.8')).toBe('public')
  })
})

describe('heartbeat bearer for a remote agent', () => {
  it('leaves any other agent alone', async () => {
    expect(await checkRemoteAgentBearer({ id: 'l', name: 'l', deployment: { type: 'local' } } as any, null, getSecret)).toBeNull()
    expect(await checkRemoteAgentBearer(null, null, getSecret)).toBeNull()
  })

  it('accepts only the value of the agent hostTokenSecret', async () => {
    expect(await checkRemoteAgentBearer(remoteAgent() as any, `Bearer ${HOST_TOKEN}`, getSecret)).toBeNull()
    expect(await checkRemoteAgentBearer(remoteAgent() as any, null, getSecret)).toMatchObject({ status: 401 })
    expect(await checkRemoteAgentBearer(remoteAgent() as any, 'Bearer wrong', getSecret)).toMatchObject({ status: 401 })
    expect(await checkRemoteAgentBearer(remoteAgent() as any, `Bearer ${TOKEN}`, getSecret)).toMatchObject({ status: 401 })
  })

  it('refuses when the record names another entry, or the vault cannot give the token', async () => {
    expect(await checkRemoteAgentBearer(remoteAgent({ hostTokenSecret: 'ANTHROPIC_API_KEY' }) as any, 'Bearer sk-ant-secret', getSecret)).toMatchObject({ status: 403 })
    const r = await checkRemoteAgentBearer(remoteAgent() as any, `Bearer ${HOST_TOKEN}`, async () => null)
    expect(r).toMatchObject({ status: 503 })
    expect(r!.error).not.toContain(HOST_TOKEN)
  })
})

describe('terminal proxy upstream (server.mjs)', () => {
  it('gives the checked WebSocket URL and the agent bearer, never another entry', async () => {
    expect(await remoteUpstream(remoteAgent() as any, getSecret)).toEqual({ websocketUrl: 'ws://10.0.0.5:23000/term', headers: { Authorization: `Bearer ${TOKEN}` } })
    await expect(remoteUpstream(remoteAgent({ tokenSecret: 'ANTHROPIC_API_KEY' }) as any, getSecret)).rejects.toThrow(RemoteAgentError)
    await expect(remoteUpstream(remoteAgent({ websocketUrl: 'ws://198.51.100.7/term' }) as any, getSecret)).rejects.toThrow(RemoteAgentError)
  })
})

describe('ampPublicKey', () => {
  it('accepts a PEM Ed25519 public key and refuses anything else', () => {
    const ed = crypto.generateKeyPairSync('ed25519')
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 })
    expect(ampPublicKeyProblem(ed.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBeNull()
    expect(ampPublicKeyProblem(rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toMatch(/Ed25519/)
    expect(ampPublicKeyProblem(ed.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())).not.toBeNull()
    expect(ampPublicKeyProblem('-----BEGIN PUBLIC KEY-----\nnot base64\n-----END PUBLIC KEY-----')).not.toBeNull()
    expect(ampPublicKeyProblem(undefined)).not.toBeNull()
  })
})
