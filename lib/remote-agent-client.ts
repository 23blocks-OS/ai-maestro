/**
 * Remote agents: an agent that lives in another machine (deployment.type 'cloud', deployment.cloud.provider
 * 'remote') and that this host drives through the agent's own HTTP API, never through a shared folder or docker.
 *
 * The agent machine runs agent-container/agent-server.js. Every call this client makes carries
 * `Authorization: Bearer <token>`; GET /health is used for liveness only, and session state comes from
 * /api/status.
 *
 * Tokens. Each remote agent has two vault entries whose NAMES are derived from its id and never chosen by a caller
 * (remoteTokenNames): REMOTE_AGENT_<ID>_TOKEN, the bearer this host presents to the agent, and
 * REMOTE_AGENT_<ID>_HOST_TOKEN, the bearer the agent presents to this host. The create flow
 * (services/agents-core-service.ts createRemoteAgent) generates both values and writes them to the vault. A caller
 * that could name the entry could make the host send any vault secret to any URL. The registry holds the names
 * only; the values are never logged or stored in the registry.
 *
 * Endpoints. apiUrl and websocketUrl must share one origin (the bearer goes to one machine only). Plain http/ws is
 * accepted only for loopback, private (RFC 1918, fc00::/7) and Tailscale (100.64.0.0/10) addresses; anything else
 * needs https/wss. Link-local and cloud metadata addresses are refused.
 *
 * Errors are thrown as RemoteAgentError, never swallowed: the caller decides what a failure means.
 */

import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { isIP } from 'net'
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The two vault entry names of a remote agent, derived from its id. Throws for an id that is not a UUID. */
export function remoteTokenNames(agentId: string): { tokenSecret: string; hostTokenSecret: string } {
  if (typeof agentId !== 'string' || !UUID_RE.test(agentId)) throw new RemoteAgentError('a remote agent needs a UUID id', 'config')
  const id = agentId.toUpperCase().replace(/-/g, '_')
  return { tokenSecret: `REMOTE_AGENT_${id}_TOKEN`, hostTokenSecret: `REMOTE_AGENT_${id}_HOST_TOKEN` }
}

// ---------- endpoint rules ----------

const METADATA_HOSTS = new Set([
  'metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data', 'instance-data.ec2.internal',
  'metadata.azure.com', 'metadata.oraclecloud.com',
])

function ipv4Parts(h: string): number[] | null {
  if (isIP(h) !== 4) return null
  return h.split('.').map(Number)
}

/** IPv4 from a v4-mapped IPv6 literal (::ffff:a.b.c.d or ::ffff:XXXX:XXXX), else null */
function mappedV4(h: string): string | null {
  const m = /^::ffff:(.+)$/i.exec(h)
  if (!m) return null
  if (isIP(m[1]) === 4) return m[1]
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(m[1])
  if (!hex) return null
  const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16)
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`
}

type HostClass = 'blocked' | 'local' | 'public'

/** Classify a URL hostname: blocked (link-local, metadata), local (cleartext allowed) or public (TLS required) */
export function classifyHost(hostname: string): HostClass {
  let h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  const v4 = mappedV4(h)
  if (v4) h = v4
  if (METADATA_HOSTS.has(h)) return 'blocked'
  const p = ipv4Parts(h)
  if (p) {
    const [a, b] = p
    if (a === 169 && b === 254) return 'blocked'                       // link-local, cloud metadata
    if (a === 0) return 'blocked'
    if (h === '100.100.100.200' || h === '168.63.129.16') return 'blocked' // Alibaba metadata, Azure wire server
    if (a === 127 || a === 10) return 'local'
    if (a === 172 && b >= 16 && b <= 31) return 'local'
    if (a === 192 && b === 168) return 'local'
    if (a === 100 && b >= 64 && b <= 127) return 'local'                // Tailscale / CGNAT
    return 'public'
  }
  if (isIP(h) === 6) {
    if (/^fe[89ab]/.test(h)) return 'blocked'                           // fe80::/10 link-local
    if (/^fd00:ec2::/.test(h) || h === 'fd00:ec2::254') return 'blocked' // AWS IPv6 metadata
    if (h === '::1') return 'local'
    if (/^f[cd]/.test(h)) return 'local'                                // fc00::/7 (Tailscale's fd7a:115c:a1e0::/48 too)
    if (h === '::') return 'blocked'
    return 'public'
  }
  if (h === 'localhost' || h.endsWith('.localhost')) return 'local'
  return 'public'
}

function endpointProblem(u: URL, field: string, secure: string, plain: string): string | null {
  if (u.username || u.password) return `deployment.cloud.${field} must not carry credentials`
  if (u.search || u.hash) return `deployment.cloud.${field} must not have a query or a fragment`
  const cls = classifyHost(u.hostname)
  if (cls === 'blocked') return `deployment.cloud.${field} points at a link-local or cloud metadata address`
  if (u.protocol === plain && cls !== 'local') {
    return `deployment.cloud.${field} must use ${secure}// for an address that is not loopback, private or Tailscale`
  }
  return null
}

/**
 * Check a remote deployment for the agent with this id. Used at creation, and again on every use of a stored
 * record (remoteClientFor, the terminal proxy, the heartbeat). The vault entry names are always the derived ones
 * (remoteTokenNames); a block that names any other entry is refused. websocketUrl defaults to <apiUrl>/term with
 * ws(s): and must have apiUrl's origin.
 */
export function validateRemoteDeployment(input: unknown, agentId: string): { ok: true; cloud: RemoteCloudConfig } | { ok: false; error: string } {
  const c = (input && typeof input === 'object' ? (input as Record<string, unknown>) : {}) as Record<string, unknown>
  if (c.provider !== REMOTE_PROVIDER) return { ok: false, error: `deployment.cloud.provider must be '${REMOTE_PROVIDER}'` }
  let names: { tokenSecret: string; hostTokenSecret: string }
  try {
    names = remoteTokenNames(agentId)
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
  for (const field of ['tokenSecret', 'hostTokenSecret'] as const) {
    if (c[field] !== undefined && c[field] !== null && c[field] !== names[field]) {
      return { ok: false, error: `deployment.cloud.${field} is set by AI Maestro (${names[field]}); a caller cannot name a vault entry` }
    }
  }
  let api: URL
  try { api = new URL(String(c.apiUrl ?? '').trim()) } catch { return { ok: false, error: 'deployment.cloud.apiUrl must be an http:// or https:// URL' } }
  if (api.protocol !== 'http:' && api.protocol !== 'https:') return { ok: false, error: 'deployment.cloud.apiUrl must be an http:// or https:// URL' }
  const apiProblem = endpointProblem(api, 'apiUrl', 'https:', 'http:')
  if (apiProblem) return { ok: false, error: apiProblem }
  const apiUrl = api.toString().replace(/\/+$/, '')

  let ws: URL
  if (c.websocketUrl !== undefined && c.websocketUrl !== null && c.websocketUrl !== '') {
    try { ws = new URL(String(c.websocketUrl).trim()) } catch { return { ok: false, error: 'deployment.cloud.websocketUrl must be a ws:// or wss:// URL' } }
    if (ws.protocol !== 'ws:' && ws.protocol !== 'wss:') return { ok: false, error: 'deployment.cloud.websocketUrl must be a ws:// or wss:// URL' }
  } else {
    ws = new URL(`${apiUrl.replace(/^http/, 'ws')}/term`)
  }
  const wsProblem = endpointProblem(ws, 'websocketUrl', 'wss:', 'ws:')
  if (wsProblem) return { ok: false, error: wsProblem }
  const pairs = (api.protocol === 'https:') === (ws.protocol === 'wss:')
  if (ws.host !== api.host || !pairs) {
    return { ok: false, error: 'deployment.cloud.websocketUrl must have the same host, port and security as apiUrl (the bearer goes to one machine only)' }
  }
  return {
    ok: true,
    cloud: {
      provider: REMOTE_PROVIDER,
      apiUrl,
      websocketUrl: ws.toString(),
      tokenSecret: names.tokenSecret,
      hostTokenSecret: names.hostTokenSecret,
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
  let parsed: URL | null = null
  try { parsed = new URL(target.apiUrl) } catch { parsed = null }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) throw new RemoteAgentError('the remote agent has no valid apiUrl', 'config')
  const base = parsed.toString().replace(/\/+$/, '')
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const label = target.label || base

  // One vault read per client, not per call: a burst (a chat send and its proof) reads it once
  let tokenRead: Promise<string> | null = null
  const token = () => {
    tokenRead ??= readRemoteSecret(target.tokenSecret, deps.getSecret).catch(err => { tokenRead = null; throw err })
    return tokenRead
  }

  async function call<T>(method: 'GET' | 'POST', path: string, opts: { body?: unknown; text?: boolean; timeoutMs?: number } = {}): Promise<T> {
    const bearer = await token()
    const ctrl = new AbortController()
    const limit = opts.timeoutMs ?? timeoutMs
    const timer = setTimeout(() => ctrl.abort(), limit)
    try {
      let res: Response
      try {
        res = await fetchImpl(`${base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${bearer}`,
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
    /** `repeat` sends the key that many times in one call (clearing an input box); the agent server caps it */
    input: (text: string, opts: { enter?: boolean; literal?: boolean; repeat?: number } = {}) =>
      call<unknown>('POST', '/api/input', {
        body: { text, enter: opts.enter !== false, literal: opts.literal !== false, ...(opts.repeat && opts.repeat > 1 ? { repeat: Math.floor(opts.repeat) } : {}) },
      }),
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
  const cloud = storedRemoteConfig(agent)
  return createRemoteAgentClient({ apiUrl: cloud.apiUrl, tokenSecret: cloud.tokenSecret, label: agent.name || agent.id }, deps)
}

/**
 * The stored remote deployment, checked again by the creation rules: a record edited on disk cannot point the
 * bearer at another address or another vault entry. Throws RemoteAgentError.
 */
export function storedRemoteConfig(agent: Pick<Agent, 'deployment' | 'name' | 'id'>): RemoteCloudConfig {
  if (!isRemoteAgent(agent)) throw new RemoteAgentError(`agent ${agent.name || agent.id} is not a remote agent`, 'config')
  const checked = validateRemoteDeployment(agent.deployment.cloud, agent.id)
  if (!checked.ok) throw new RemoteAgentError(`agent ${agent.name || agent.id}: ${checked.error}`, 'config')
  return checked.cloud
}

/**
 * For the terminal proxy (server.mjs): the checked WebSocket URL and the header with the agent's bearer. Throws
 * RemoteAgentError; the token is never in a message.
 */
export async function remoteUpstream(
  agent: Pick<Agent, 'deployment' | 'name' | 'id'>,
  getSecret: RemoteClientDeps['getSecret'] = vaultGetSecret
): Promise<{ websocketUrl: string; headers: { Authorization: string } }> {
  const cloud = storedRemoteConfig(agent)
  const token = await readRemoteSecret(cloud.tokenSecret, getSecret)
  return { websocketUrl: cloud.websocketUrl, headers: { Authorization: `Bearer ${token}` } }
}

/** How long a remote agent's AMP registration token stays valid */
export const REMOTE_REGISTRATION_TTL_MS = 60 * 60 * 1000

/** The vault entry with a remote agent's one-time AMP registration token, derived from its id */
export function remoteRegistrationTokenName(agentId: string): string {
  return remoteTokenNames(agentId).tokenSecret.replace(/_TOKEN$/, '_REG_TOKEN')
}

/** The vault value for a registration token: its expiry, then the token */
export function encodeRegistrationToken(token: string, expiresAt: number): string {
  return `${expiresAt}:${token}`
}

type RegistrationVault = { getSecret: (n: string) => Promise<string | null>; deleteSecret: (n: string) => Promise<unknown> }

/**
 * Check a presented AMP registration token for this remote agent and, when it matches, delete it: it works once.
 * A wrong token leaves it in place; an expired one is deleted and refused. Never throws; the reason carries no token.
 */
export async function consumeRemoteRegistrationToken(
  agentId: string,
  presented: unknown,
  vault?: RegistrationVault,
  now = Date.now()
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (typeof presented !== 'string' || !presented) return { ok: false, reason: 'no registration token' }
  let name: string
  try { name = remoteRegistrationTokenName(agentId) } catch { return { ok: false, reason: 'not a remote agent id' } }
  const v: RegistrationVault = vault ?? (await import('@/lib/secret-vault.mjs'))
  let stored: string | null
  try { stored = await v.getSecret(name) } catch (err) { return { ok: false, reason: `the vault could not be read: ${(err as Error).message}` } }
  if (!stored) return { ok: false, reason: 'no registration token is waiting for this agent (used, expired or never issued)' }
  const i = stored.indexOf(':')
  const expiresAt = Number(stored.slice(0, i))
  const token = stored.slice(i + 1)
  if (!Number.isFinite(expiresAt) || now > expiresAt) {
    await v.deleteSecret(name).catch(() => {})
    return { ok: false, reason: 'the registration token has expired' }
  }
  if (!safeEqual(presented, token)) return { ok: false, reason: 'the registration token does not match' }
  try {
    await v.deleteSecret(name)
  } catch (err) {
    return { ok: false, reason: `the registration token could not be retired: ${(err as Error).message}` }
  }
  return { ok: true }
}

/** A new random bearer: 32 bytes, base64url */
export function newRemoteToken(): string {
  return randomBytes(32).toString('base64url')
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
  let name: string
  try {
    name = storedRemoteConfig(agent).hostTokenSecret
  } catch {
    return { status: 403, error: 'This remote agent\'s record is not valid, so the host accepts no heartbeat from it' }
  }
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
