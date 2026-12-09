/**
 * Remote agents: an agent that lives in another machine (deployment.type 'cloud', deployment.cloud.provider
 * 'remote') and that this host drives through the agent's own HTTP API, never through a shared folder or docker.
 *
 * The agent machine runs agent-container/agent-server.js. Every route but GET /healthz wants
 * `Authorization: Bearer <token>`. The registry holds only the NAME of the vault entry with the token
 * (deployment.cloud.tokenSecret); the value is read from the vault for each call and is never logged,
 * stored in the registry or returned by an API.
 *
 * Errors are thrown as RemoteAgentError, never swallowed: the caller decides what a failure means.
 */

import { createHash, timingSafeEqual } from 'crypto'
import type { Agent } from '@/types/agent'

export const REMOTE_PROVIDER = 'remote'

/** A vault entry name, as lib/secret-vault.mjs accepts it */
export const VAULT_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/

export const DEFAULT_TIMEOUT_MS = 10_000

export type RemoteAgentErrorCode = 'config' | 'token' | 'timeout' | 'network' | 'http' | 'response'

export class RemoteAgentError extends Error {
  code: RemoteAgentErrorCode
  status?: number
  constructor(message: string, code: RemoteAgentErrorCode, status?: number) {
    super(message)
    this.name = 'RemoteAgentError'
    this.code = code
    this.status = status
  }
}

export interface RemoteCloudConfig {
  provider: 'remote'
  apiUrl: string
  websocketUrl: string
  tokenSecret: string
  hostTokenSecret: string
  healthCheckUrl?: string
}

/** True when the agent is driven through its own API in another machine */
export function isRemoteAgent(agent: Pick<Agent, 'deployment'> | null | undefined): boolean {
  return agent?.deployment?.type === 'cloud' && agent.deployment.cloud?.provider === REMOTE_PROVIDER
}

function httpUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const u = new URL(value.trim())
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null
  } catch {
    return null
  }
}

/**
 * Check a requested remote deployment (POST /api/agents, the registry). Returns the cloud block to store, or why
 * it is refused. websocketUrl defaults to <apiUrl>/term with ws(s):.
 */
export function validateRemoteDeployment(input: unknown): { ok: true; cloud: RemoteCloudConfig } | { ok: false; error: string } {
  const c = (input && typeof input === 'object' ? (input as Record<string, unknown>) : {}) as Record<string, unknown>
  if (c.provider !== REMOTE_PROVIDER) return { ok: false, error: `deployment.cloud.provider must be '${REMOTE_PROVIDER}'` }
  const api = httpUrl(c.apiUrl)
  if (!api) return { ok: false, error: 'deployment.cloud.apiUrl must be an http:// or https:// URL' }
  for (const field of ['tokenSecret', 'hostTokenSecret'] as const) {
    if (typeof c[field] !== 'string' || !VAULT_NAME_RE.test(c[field] as string)) {
      return { ok: false, error: `deployment.cloud.${field} must be the NAME of a vault entry (upper-case letters, digits and underscores, starting with a letter), never the token itself` }
    }
  }
  if (c.tokenSecret === c.hostTokenSecret) {
    return { ok: false, error: 'deployment.cloud.tokenSecret and hostTokenSecret must name two different vault entries' }
  }
  const apiUrl = api.toString().replace(/\/+$/, '')
  let websocketUrl: string
  if (c.websocketUrl !== undefined && c.websocketUrl !== null && c.websocketUrl !== '') {
    let ws: URL | null = null
    try { ws = new URL(String(c.websocketUrl)) } catch { ws = null }
    if (!ws || (ws.protocol !== 'ws:' && ws.protocol !== 'wss:')) {
      return { ok: false, error: 'deployment.cloud.websocketUrl must be a ws:// or wss:// URL' }
    }
    websocketUrl = ws.toString()
  } else {
    websocketUrl = `${apiUrl.replace(/^http/, 'ws')}/term`
  }
  return {
    ok: true,
    cloud: {
      provider: REMOTE_PROVIDER,
      apiUrl,
      websocketUrl,
      tokenSecret: c.tokenSecret as string,
      hostTokenSecret: c.hostTokenSecret as string,
      healthCheckUrl: `${apiUrl}/health`,
    },
  }
}

/** The program names the agent server accepts for POST /api/wake */
const REMOTE_PROGRAMS = ['claude', 'codex', 'gemini', 'grok', 'copilot', 'pi', 'opencode', 'openclaw', 'cursor', 'aider'] as const
export type RemoteProgram = typeof REMOTE_PROGRAMS[number] | 'none'

/** Map the registry's program ("claude-code", "Claude Code", "codex"...) to the agent server's name */
export function remoteProgramName(program: string | undefined | null): RemoteProgram {
  const p = (program || '').trim().toLowerCase().replace(/\s+/g, '-')
  if (!p || p === 'none' || p === 'terminal' || p === 'shell') return 'none'
  if (p === 'pi' || p === 'pi-agent' || p === 'pi-coding-agent') return 'pi'
  if (p.includes('claude')) return 'claude'
  if (p.includes('openclaw')) return 'openclaw'
  if (p.includes('opencode')) return 'opencode'
  for (const name of REMOTE_PROGRAMS) {
    if (name !== 'pi' && p.includes(name)) return name
  }
  throw new RemoteAgentError(`program "${program}" is not one the remote agent server can start`, 'config')
}

export interface RemoteHealth { status?: string }
/** GET /api/status. `session` is the session's name when it exists (an object {exists} or a boolean is read too) */
export interface RemoteStatus { session?: string | boolean | { exists?: boolean; name?: string } | null; program?: string | null; running?: boolean; lastActivity?: string | number | null }

/** Does the agent's tmux session exist, by its /api/status answer */
export function remoteSessionExists(s: RemoteStatus | null | undefined): boolean {
  const v = s?.session
  if (v && typeof v === 'object') return !!v.exists
  if (typeof v === 'boolean') return v
  return typeof v === 'string' && v.length > 0
}
export interface RemoteTranscript { path: string; size: number; mtime: string | number }

export interface RemoteClientDeps {
  fetch?: typeof fetch
  /** The vault reader; defaults to lib/secret-vault.mjs getSecret */
  getSecret?: (name: string) => Promise<string | null>
  timeoutMs?: number
}

async function vaultGetSecret(name: string): Promise<string | null> {
  const vault = await import('@/lib/secret-vault.mjs')
  return vault.getSecret(name)
}

/** Read a vault entry by name for a remote agent. Throws when it is missing; the value is never logged. */
export async function readRemoteSecret(name: string, getSecret: RemoteClientDeps['getSecret'] = vaultGetSecret): Promise<string> {
  if (!VAULT_NAME_RE.test(name || '')) throw new RemoteAgentError('the vault entry name is not valid', 'config')
  let value: string | null
  try {
    value = await getSecret!(name)
  } catch (err) {
    throw new RemoteAgentError(`the vault could not be read for ${name}: ${(err as Error).message}`, 'token')
  }
  if (!value) throw new RemoteAgentError(`the vault has no entry ${name}`, 'token')
  return value
}

export function createRemoteAgentClient(
  target: { apiUrl: string; tokenSecret: string; label?: string },
  deps: RemoteClientDeps = {}
) {
  const base = (httpUrl(target.apiUrl)?.toString() || '').replace(/\/+$/, '')
  if (!base) throw new RemoteAgentError('the remote agent has no valid apiUrl', 'config')
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const label = target.label || base

  async function call<T>(method: 'GET' | 'POST', path: string, opts: { body?: unknown; text?: boolean; timeoutMs?: number } = {}): Promise<T> {
    const token = await readRemoteSecret(target.tokenSecret, deps.getSecret)
    const ctrl = new AbortController()
    const limit = opts.timeoutMs ?? timeoutMs
    const timer = setTimeout(() => ctrl.abort(), limit)
    try {
      let res: Response
      try {
        res = await fetchImpl(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: opts.text ? '*/*' : 'application/json',
            ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
          signal: ctrl.signal,
        })
      } catch (err) {
        if (ctrl.signal.aborted) throw new RemoteAgentError(`${method} ${path} on ${label} timed out after ${limit} ms`, 'timeout')
        throw new RemoteAgentError(`${method} ${path} on ${label} failed: ${(err as Error).message}`, 'network')
      }
      if (!res.ok) {
        const said = (await res.text().catch(() => '')).slice(0, 300).replace(/\s+/g, ' ').trim()
        throw new RemoteAgentError(`${method} ${path} on ${label} answered ${res.status}${said ? `: ${said}` : ''}`, 'http', res.status)
      }
      try {
        return (opts.text ? await res.text() : await res.json()) as T
      } catch (err) {
        if (ctrl.signal.aborted) throw new RemoteAgentError(`${method} ${path} on ${label} timed out after ${limit} ms`, 'timeout')
        throw new RemoteAgentError(`${method} ${path} on ${label} sent a body that could not be read: ${(err as Error).message}`, 'response')
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    /** Liveness only: the agent server answers /health with {status:'ok'} and nothing about its session */
    health: () => call<RemoteHealth>('GET', '/health'),
    status: () => call<RemoteStatus>('GET', '/api/status'),
    async sessionExists(): Promise<boolean> {
      return remoteSessionExists(await call<RemoteStatus>('GET', '/api/status'))
    },
    /** Starting a program can take longer than a plain call */
    wake: (body: { program: RemoteProgram; args?: string[]; cwd?: string }) =>
      call<{ started?: boolean; program?: string }>('POST', '/api/wake', { body: { args: [], ...body }, timeoutMs: Math.max(timeoutMs, 30_000) }),
    hibernate: () => call<{ stopped?: boolean }>('POST', '/api/hibernate', { body: {}, timeoutMs: Math.max(timeoutMs, 30_000) }),
    input: (text: string, opts: { enter?: boolean; literal?: boolean } = {}) =>
      call<unknown>('POST', '/api/input', { body: { text, enter: opts.enter !== false, literal: opts.literal !== false } }),
    async capture(lines = 200): Promise<string> {
      const n = Math.max(1, Math.floor(lines))
      const r = await call<{ text?: string }>('GET', `/api/capture?lines=${n}`)
      return typeof r?.text === 'string' ? r.text : ''
    },
    async listTranscripts(): Promise<RemoteTranscript[]> {
      const r = await call<unknown>('GET', '/api/transcripts')
      if (!Array.isArray(r)) throw new RemoteAgentError(`GET /api/transcripts on ${label} did not answer a list`, 'response')
      return r as RemoteTranscript[]
    },
    readTranscript: (relPath: string) =>
      call<string>('GET', `/api/transcripts/file?path=${encodeURIComponent(relPath)}`, { text: true, timeoutMs: Math.max(timeoutMs, 30_000) }),
  }
}

export type RemoteAgentClient = ReturnType<typeof createRemoteAgentClient>

/** The client for a registry agent with provider 'remote'. Throws RemoteAgentError when it is not one or is misconfigured. */
export function remoteClientFor(agent: Pick<Agent, 'deployment' | 'name' | 'id'>, deps: RemoteClientDeps = {}): RemoteAgentClient {
  if (!isRemoteAgent(agent)) throw new RemoteAgentError(`agent ${agent.name || agent.id} is not a remote agent`, 'config')
  const cloud = agent.deployment.cloud as unknown as Partial<RemoteCloudConfig>
  if (!cloud.apiUrl) throw new RemoteAgentError(`agent ${agent.name || agent.id} has no deployment.cloud.apiUrl`, 'config')
  if (!cloud.tokenSecret) throw new RemoteAgentError(`agent ${agent.name || agent.id} has no deployment.cloud.tokenSecret`, 'config')
  return createRemoteAgentClient({ apiUrl: cloud.apiUrl, tokenSecret: cloud.tokenSecret, label: agent.name || agent.id }, deps)
}

/** Constant-time comparison of two strings (bearer checks) */
export function safeEqual(a: string, b: string): boolean {
  // Hash both so the comparison takes the same time whatever the lengths
  const ha = createHash('sha256').update(a, 'utf8').digest()
  const hb = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(ha, hb) && a.length === b.length
}

/**
 * The heartbeat gate for a remote agent: the agent must present `Authorization: Bearer <value of its
 * hostTokenSecret>`. Returns null when the call may proceed (also for any agent that is not remote, whose
 * behaviour does not change), else the HTTP status and a reason that never carries a token.
 */
export async function checkRemoteAgentBearer(
  agent: Pick<Agent, 'deployment' | 'name' | 'id'> | null | undefined,
  authorization: string | null | undefined,
  getSecret: RemoteClientDeps['getSecret'] = vaultGetSecret
): Promise<{ status: number; error: string } | null> {
  if (!agent || !isRemoteAgent(agent)) return null
  const name = agent.deployment.cloud?.hostTokenSecret
  if (!name) return { status: 403, error: 'This remote agent has no hostTokenSecret, so the host accepts no heartbeat from it' }
  const m = /^Bearer\s+(.+)$/i.exec((authorization || '').trim())
  if (!m) return { status: 401, error: 'A remote agent must send Authorization: Bearer' }
  let expected: string
  try {
    expected = await readRemoteSecret(name, getSecret)
  } catch (err) {
    console.error(`[Remote agent] heartbeat for ${agent.name || agent.id} refused: ${(err as Error).message}`)
    return { status: 503, error: 'The host cannot read this agent\'s token from its vault' }
  }
  if (!safeEqual(m[1].trim(), expected)) return { status: 401, error: 'Invalid bearer token' }
  return null
}
