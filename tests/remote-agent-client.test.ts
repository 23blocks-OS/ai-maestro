/**
 * Remote agents (deployment.cloud.provider 'remote'): the client that drives an agent in another machine through
 * its API, the checks on a requested remote deployment, and the bearer gate on its heartbeat.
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
} from '@/lib/remote-agent-client'

const TOKEN = 'agent-bearer-value-123'
const secrets: Record<string, string> = { AGENT_X_TOKEN: TOKEN, AGENT_X_HOST_TOKEN: 'host-bearer-value-456' }
const getSecret = async (name: string) => secrets[name] ?? null

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const remoteAgent = {
  id: 'a1',
  name: 'max',
  deployment: {
    type: 'cloud' as const,
    cloud: {
      provider: 'remote' as const,
      apiUrl: 'http://10.0.0.5:23000',
      websocketUrl: 'ws://10.0.0.5:23000/term',
      tokenSecret: 'AGENT_X_TOKEN',
      hostTokenSecret: 'AGENT_X_HOST_TOKEN',
    },
  },
}

describe('remote agent client', () => {
  it('sends the bearer from the vault on every call, and JSON bodies to the right routes', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ started: true, program: 'claude' }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000/', tokenSecret: 'AGENT_X_TOKEN' }, { fetch: fetch as any, getSecret })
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

  it('reads session state from /api/status, never from /health', async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ session: 'max', program: 'claude', running: true }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'AGENT_X_TOKEN' }, { fetch: fetch as any, getSecret })
    expect(await client.sessionExists()).toBe(true)
    expect(fetch.mock.calls[0][0]).toBe('http://10.0.0.5:23000/api/status')
    expect(remoteSessionExists({ session: null })).toBe(false)
    expect(remoteSessionExists({ session: { exists: false } })).toBe(false)
    expect(remoteSessionExists({ session: true })).toBe(true)
    // /health is liveness: the bearer still goes with it
    fetch.mockResolvedValueOnce(jsonResponse({ status: 'ok' }))
    expect(await client.health()).toEqual({ status: 'ok' })
    expect((fetch.mock.calls[1][1]!.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('times out a call that does not answer, with a timeout error', async () => {
    const fetch = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'AGENT_X_TOKEN' }, { fetch: fetch as any, getSecret, timeoutMs: 30 })
    await expect(client.status()).rejects.toMatchObject({ name: 'RemoteAgentError', code: 'timeout' })
  })

  it('surfaces HTTP and network errors, never swallows them, and never puts the token in the message', async () => {
    const fetch = vi.fn(async () => new Response('unauthorized', { status: 401 }))
    const client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'AGENT_X_TOKEN' }, { fetch: fetch as any, getSecret })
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

  it('builds a client only for a remote agent', () => {
    expect(isRemoteAgent(remoteAgent as any)).toBe(true)
    expect(isRemoteAgent({ deployment: { type: 'cloud', cloud: { provider: 'local-container', websocketUrl: 'ws://x/term' } } } as any)).toBe(false)
    expect(() => remoteClientFor({ id: 'b', name: 'b', deployment: { type: 'local' } } as any)).toThrow(RemoteAgentError)
    expect(remoteClientFor(remoteAgent as any, { getSecret })).toBeTruthy()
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
  const good = { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'AGENT_X_TOKEN', hostTokenSecret: 'AGENT_X_HOST_TOKEN' }

  it('accepts http(s) apiUrl and vault names, and derives the WebSocket URL', () => {
    const r = validateRemoteDeployment(good)
    expect(r).toEqual({ ok: true, cloud: { ...good, websocketUrl: 'ws://10.0.0.5:23000/term', healthCheckUrl: 'http://10.0.0.5:23000/health' } })
    const s = validateRemoteDeployment({ ...good, apiUrl: 'https://agent.example.com/' })
    expect(s.ok && s.cloud.websocketUrl).toBe('wss://agent.example.com/term')
  })

  it('refuses a non-http apiUrl, a token value instead of a name, and one name for both tokens', () => {
    expect(validateRemoteDeployment({ ...good, apiUrl: 'file:///etc/passwd' }).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, apiUrl: 'not a url' }).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, tokenSecret: 'sk-live-abc123' }).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, hostTokenSecret: undefined }).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, hostTokenSecret: 'AGENT_X_TOKEN' }).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, websocketUrl: 'http://x/term' }).ok).toBe(false)
    expect(validateRemoteDeployment({ ...good, provider: 'aws' }).ok).toBe(false)
  })
})

describe('heartbeat bearer for a remote agent', () => {
  it('leaves any other agent alone', async () => {
    expect(await checkRemoteAgentBearer({ id: 'l', name: 'l', deployment: { type: 'local' } } as any, null, getSecret)).toBeNull()
    expect(await checkRemoteAgentBearer(null, null, getSecret)).toBeNull()
  })

  it('accepts only the value of the agent hostTokenSecret', async () => {
    expect(await checkRemoteAgentBearer(remoteAgent as any, 'Bearer host-bearer-value-456', getSecret)).toBeNull()
    expect(await checkRemoteAgentBearer(remoteAgent as any, null, getSecret)).toMatchObject({ status: 401 })
    expect(await checkRemoteAgentBearer(remoteAgent as any, 'Bearer wrong', getSecret)).toMatchObject({ status: 401 })
    // The agent's own bearer (the one the host presents to it) is not the heartbeat's
    expect(await checkRemoteAgentBearer(remoteAgent as any, `Bearer ${TOKEN}`, getSecret)).toMatchObject({ status: 401 })
  })

  it('refuses when the vault cannot give the expected token', async () => {
    const r = await checkRemoteAgentBearer(remoteAgent as any, 'Bearer host-bearer-value-456', async () => null)
    expect(r).toMatchObject({ status: 503 })
    expect(r!.error).not.toContain('host-bearer-value-456')
  })
})
