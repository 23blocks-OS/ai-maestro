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

import { createPublicKey, randomBytes } from 'crypto'
import { isIP } from 'net'
import type { Agent } from '@/types/agent'
import { bearerOf, sameToken } from '@/lib/access-token.mjs'

export const REMOTE_PROVIDER = 'remote'

/** A vault entry name, as lib/secret-vault.mjs accepts it */
export const VAULT_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/

export const DEFAULT_TIMEOUT_MS = 10_000

/**
 * The most this host reads of one answer: the agent's machine is another trust domain. A whole transcript as the agent
 * server's own cap, one from= read as its cap, the chat state small, anything else 4 MB.
 */
export const RESPONSE_CAPS = { transcript: 50 * 1024 * 1024, tail: 8 * 1024 * 1024, chatState: 256 * 1024, inboxMessage: 512 * 1024, canvasFile: 8 * 1024 * 1024, other: 4 * 1024 * 1024 }

/** The body, or null when it is (or grows) over `max` bytes: Content-Length first, then counted while it streams */
async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel().catch(() => {}); return null }
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) { await reader.cancel().catch(() => {}); return null }
    parts.push(value)
  }
  return Buffer.concat(parts)
}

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

/**
 * A token rotation in progress (F154), kept in the registry at deployment.cloud.rotation: times only, never a value.
 * New tokens are in the two entries above; the ones the agent still has are in previousTokenNames. Until the agent
 * heartbeats with the new host token (it was restarted with both new tokens), or until `until`, the host presents
 * the old agent token and accepts the old host token too.
 */
export interface RemoteRotation { since: string; until: string }
export const ROTATION_DEFAULT_HOURS = 168
export const ROTATION_MAX_HOURS = 720

/** The vault entries of the tokens a rotation replaces, derived from the id like remoteTokenNames */
export function previousTokenNames(agentId: string): { tokenSecret: string; hostTokenSecret: string } {
  const n = remoteTokenNames(agentId)
  return { tokenSecret: `${n.tokenSecret}_OLD`, hostTokenSecret: n.hostTokenSecret.replace(/_HOST_TOKEN$/, '_HOST_OLD') }
}

/** The rotation the agent has not picked up yet, or null (none, or past its deadline) */
export function pendingRotation(agent: Pick<Agent, 'deployment'> | null | undefined, now = Date.now()): RemoteRotation | null {
  const r = (agent?.deployment?.cloud as { rotation?: Partial<RemoteRotation> } | undefined)?.rotation
  const until = typeof r?.until === 'string' ? Date.parse(r.until) : NaN
  return Number.isFinite(until) && now < until ? (r as RemoteRotation) : null
}

/** The entry of the bearer this host presents to the agent: the old one while a rotation is pending */
function presentedTokenSecret(agent: Pick<Agent, 'deployment' | 'name' | 'id'>, cloud: RemoteCloudConfig): string {
  return pendingRotation(agent) ? previousTokenNames(agent.id).tokenSecret : cloud.tokenSecret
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

/** An IPv6 literal as 8 numbers (16-bit groups), or null. Accepts :: and a dotted IPv4 tail. */
function ipv6Groups(h: string): number[] | null {
  if (isIP(h) !== 6) return null
  let text = h.toLowerCase()
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number)
    text = text.slice(0, -dotted[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = text.includes('::') ? text.split('::') : [text, undefined]
  const left = head ? head.split(':') : []
  const right = tail !== undefined && tail ? tail.split(':') : []
  const fill = tail !== undefined ? 8 - left.length - right.length : 0
  const groups = [...left, ...Array(Math.max(0, fill)).fill('0'), ...right].map(g => parseInt(g, 16))
  return groups.length === 8 && groups.every(g => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null
}

/**
 * The IPv4 address an IPv6 literal carries, so a blocked IPv4 address cannot hide in IPv6 form:
 * v4-mapped ::ffff:0:0/96, SIIT ::ffff:0:0:0/96, IPv4-compatible ::/96 (not :: or ::1), NAT64 64:ff9b::/96 and
 * 64:ff9b:1::/48 (the last 32 bits), and 6to4 2002::/16 (bits 16-47). Else null.
 */
function embeddedV4(h: string): string | null {
  const g = ipv6Groups(h)
  if (!g) return null
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  const zero = (from: number, to: number) => g.slice(from, to).every(x => x === 0)
  if (zero(0, 5) && g[5] === 0xffff) return v4(g[6], g[7])                     // ::ffff:a.b.c.d
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return v4(g[6], g[7])       // ::ffff:0:a.b.c.d
  if (zero(0, 6) && (g[6] !== 0 || g[7] > 1)) return v4(g[6], g[7])           // ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && (zero(2, 6) || g[2] === 1)) return v4(g[6], g[7]) // NAT64
  return null
}

/** The IPv4 address in a 6to4 literal (2002::/16, bits 16-47), else null */
function sixToFourV4(h: string): string | null {
  const g = ipv6Groups(h)
  return g && g[0] === 0x2002 ? `${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}` : null
}

type HostClass = 'blocked' | 'local' | 'public'

/** Classify a URL hostname: blocked (link-local, metadata), local (cleartext allowed) or public (TLS required) */
export function classifyHost(hostname: string): HostClass {
  // Every trailing dot: 'metadata.google.internal..' is the same name to a resolver
  let h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  // 6to4 reaches its IPv4 address through a relay on the public internet: a blocked address stays blocked, and a
  // private one is not local (it needs TLS)
  const via6to4 = sixToFourV4(h)
  if (via6to4) return classifyHost(via6to4) === 'blocked' ? 'blocked' : 'public'
  const v4 = embeddedV4(h)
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
export interface RemoteStatus { session?: string | boolean | { exists?: boolean; name?: string } | null; program?: string | null; running?: boolean; lastActivity?: string | number | null; features?: string[]
  /** F157's restart watcher; `typedMsAgo`: how long since a person typed in one of its terminals (absent: never, or an older agent server) */
  restart?: { state?: string; typedMsAgo?: number } }

/** Does the agent's tmux session exist, by its /api/status answer */
export function remoteSessionExists(s: RemoteStatus | null | undefined): boolean {
  const v = s?.session
  if (v && typeof v === 'object') return !!v.exists
  if (typeof v === 'boolean') return v
  return typeof v === 'string' && v.length > 0
}
export interface RemoteTranscript { path: string; size: number; mtime: string | number }
/** GET /api/inbox ('inbox' in status features): stored AMP messages newest first, and every id's read state */
export interface RemoteInbox { messages?: unknown[]; statuses?: Record<string, string>; total?: number; unread?: number; truncated?: boolean }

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

  async function call<T>(method: 'GET' | 'POST', path: string, opts: { body?: unknown; raw?: Buffer; text?: boolean; bytes?: boolean; timeoutMs?: number; maxBytes?: number } = {}): Promise<T> {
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
            ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : opts.raw ? { 'Content-Type': 'application/octet-stream' } : {}),
          },
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : opts.raw ? { body: new Uint8Array(opts.raw) } : {}),
          // Never follow a redirect: a 3xx could send the host (and a re-POST) to a metadata or loopback address
          redirect: 'error',
          signal: ctrl.signal,
        })
      } catch (err) {
        if (ctrl.signal.aborted) throw new RemoteAgentError(`${method} ${path} on ${label} timed out after ${limit} ms`, 'timeout')
        // The local reason only (ECONNREFUSED, a refused redirect); nothing the remote side wrote
        const e = err as Error & { code?: string; cause?: { code?: string; message?: string } }
        const why = String(e.cause?.code || e.code || e.cause?.message || e.message || 'no answer').slice(0, 80)
        throw new RemoteAgentError(`${method} ${path} on ${label} failed: ${why}`, 'network')
      }
      if (!res.ok) {
        // The status only: the remote body is not echoed into errors that reach the dashboard
        await res.body?.cancel().catch(() => {})
        throw new RemoteAgentError(`${method} ${path} on ${label} answered HTTP ${res.status}`, 'http', res.status)
      }
      const max = opts.maxBytes ?? RESPONSE_CAPS.other
      let body: Buffer | null
      try {
        body = await readCapped(res, max)
      } catch {
        if (ctrl.signal.aborted) throw new RemoteAgentError(`${method} ${path} on ${label} timed out after ${limit} ms`, 'timeout')
        throw new RemoteAgentError(`${method} ${path} on ${label} sent a body that could not be read`, 'response')
      }
      if (!body) throw new RemoteAgentError(`${method} ${path} on ${label} sent more than ${max} bytes`, 'response')
      try {
        if (opts.bytes) return { bytes: body, size: Number(res.headers.get('x-file-size')) } as T
        return (opts.text ? body.toString('utf8') : JSON.parse(body.toString('utf8'))) as T
      } catch {
        if (ctrl.signal.aborted) throw new RemoteAgentError(`${method} ${path} on ${label} timed out after ${limit} ms`, 'timeout')
        // Not the parser's message: V8 quotes the start of the body in it
        throw new RemoteAgentError(`${method} ${path} on ${label} sent a body that could not be read`, 'response')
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
    /** `env`: names from REMOTE_WAKE_ENV only; `continue`: the agent server adds the program's own continue flag (F159) */
    wake: (body: { program: RemoteProgram; args?: string[]; cwd?: string; env?: Record<string, string>; continue?: boolean; mcp?: { name: string; url: string; token?: boolean }[] }) =>
      call<{ started?: boolean; program?: string; mcp?: unknown }>('POST', '/api/wake', { body: { args: [], ...body }, timeoutMs: Math.max(timeoutMs, 30_000) }),
    hibernate: () => call<{ stopped?: boolean }>('POST', '/api/hibernate', { body: {}, timeoutMs: Math.max(timeoutMs, 30_000) }),
    /** `repeat` sends the key that many times in one call (clearing an input box); the agent server caps it */
    input: (text: string, opts: { enter?: boolean; literal?: boolean; repeat?: number } = {}) =>
      call<unknown>('POST', '/api/input', {
        body: { text, enter: opts.enter !== false, literal: opts.literal !== false, ...(opts.repeat && opts.repeat > 1 ? { repeat: Math.floor(opts.repeat) } : {}) },
      }),
    /** `escapes`: with colours (tmux -e), so Claude Code's dim placeholder is told from typed text; an older agent server sends plain text */
    async capture(lines = 200, opts: { escapes?: boolean } = {}): Promise<string> {
      const n = Math.max(1, Math.floor(lines))
      const r = await call<{ text?: string }>('GET', `/api/capture?lines=${n}${opts.escapes ? '&escapes=1' : ''}`)
      return typeof r?.text === 'string' ? r.text : ''
    },
    async listTranscripts(): Promise<RemoteTranscript[]> {
      const r = await call<unknown>('GET', '/api/transcripts')
      if (!Array.isArray(r)) throw new RemoteAgentError(`GET /api/transcripts on ${label} did not answer a list`, 'response')
      return r as RemoteTranscript[]
    },
    readTranscript: (relPath: string) =>
      call<string>('GET', `/api/transcripts/file?path=${encodeURIComponent(relPath)}`, { text: true, timeoutMs: Math.max(timeoutMs, 30_000), maxBytes: RESPONSE_CAPS.transcript }),
    /** F160 ('transcript-from' in status features): the bytes from `from` on (at most 8 MB), and the file's size now */
    readTranscriptFrom: (relPath: string, from: number) =>
      call<{ bytes: Buffer; size: number }>('GET', `/api/transcripts/file?path=${encodeURIComponent(relPath)}&from=${Math.max(0, Math.floor(from))}`, { bytes: true, maxBytes: RESPONSE_CAPS.tail }),
    /** F160 ('chat-state' in status features): the hook state file of the Claude in the pane, or {} */
    chatState: () => call<Record<string, unknown>>('GET', '/api/chat-state', { maxBytes: RESPONSE_CAPS.chatState }),
    /**
     * The person's answer to the agent's secret request (F033): the agent server stores the value in its machine's
     * vault (never replacing a stored one: HTTP 409) and tells the program the NAME. `asked` is the name it asked for.
     */
    answerSecret: (body: { name: string; asked: string; value: string } | { name: string; asked: string; decline: true }) =>
      call<{ stored?: boolean; declined?: boolean; notified?: boolean }>('POST', '/api/secret-answer', { body, maxBytes: 64 * 1024 }),
    /** One file from the chat ('upload' in status features), saved on the agent's machine; answers its path there */
    upload: (name: string, bytes: Buffer) =>
      call<{ path?: string }>('POST', `/api/upload?name=${encodeURIComponent(name)}`, { raw: bytes, timeoutMs: Math.max(timeoutMs, 120_000), maxBytes: 64 * 1024 }),
    /** The agent's own inbox, newest first: at most `limit` stored messages (0: counts only); the agent server caps it */
    inbox: (opts: { limit?: number; status?: string } = {}) =>
      call<RemoteInbox>('GET', `/api/inbox?limit=${Math.max(0, Math.floor(opts.limit ?? 50))}${opts.status ? `&status=${encodeURIComponent(opts.status)}` : ''}`),
    /** One stored message by id; HTTP 404 when the agent server has none */
    inboxMessage: (id: string) => call<unknown>('GET', `/api/inbox/message?id=${encodeURIComponent(id)}`, { maxBytes: RESPONSE_CAPS.inboxMessage }),
    updateInbox: (id: string, action: 'read' | 'archive' | 'delete') => call<{ ok?: boolean }>('POST', '/api/inbox/update', { body: { id, action } }),
    /** The agent's canvas pages ('canvas' in status features); an older agent server answers 404 */
    canvasList: () => call<{ files?: unknown[]; truncated?: boolean }>('GET', '/api/canvas'),
    canvasFile: (file: string) =>
      call<string>('GET', `/api/canvas?file=${encodeURIComponent(file)}`, { text: true, timeoutMs: Math.max(timeoutMs, 30_000), maxBytes: RESPONSE_CAPS.canvasFile }),
    canvasInteractions: (limit = 50) => call<{ interactions?: unknown[] }>('GET', `/api/canvas/interactions?limit=${Math.max(0, Math.floor(limit))}`),
    /** Saved on the agent's machine; `path` is the record there */
    saveCanvasInteraction: (record: object) => call<{ path?: string }>('POST', '/api/canvas/interactions', { body: record }),
  }
}

export type RemoteAgentClient = ReturnType<typeof createRemoteAgentClient>

/** The client for a registry agent with provider 'remote'. Throws RemoteAgentError when it is not one or is misconfigured. */
export function remoteClientFor(agent: Pick<Agent, 'deployment' | 'name' | 'id'>, deps: RemoteClientDeps = {}): RemoteAgentClient {
  const cloud = storedRemoteConfig(agent)
  return createRemoteAgentClient({ apiUrl: cloud.apiUrl, tokenSecret: presentedTokenSecret(agent, cloud), label: agent.name || agent.id }, deps)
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
  const token = await readRemoteSecret(presentedTokenSecret(agent, cloud), getSecret)
  return { websocketUrl: cloud.websocketUrl, headers: { Authorization: `Bearer ${token}` } }
}

/**
 * The agent's AMP public key, made in its machine by the machine driver (AI Maestro's create field
 * deployment.cloud.ampPublicKey; not an AMP term). It must be a PEM Ed25519 public key, the same test
 * POST /api/v1/register applies. The private key never reaches this host.
 */
export function ampPublicKeyProblem(pem: unknown): string | null {
  if (typeof pem !== 'string' || !pem.includes('BEGIN PUBLIC KEY')) return 'deployment.cloud.ampPublicKey must be a PEM-encoded Ed25519 public key'
  try {
    const key = createPublicKey(pem)
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') return 'deployment.cloud.ampPublicKey must be an Ed25519 public key'
  } catch {
    return 'deployment.cloud.ampPublicKey is not a readable public key'
  }
  return null
}

/** A new random bearer: 32 bytes, base64url */
export function newRemoteToken(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * The heartbeat gate for a remote agent: the agent must present `Authorization: Bearer <value of its
 * hostTokenSecret>`. Returns null when the call may proceed (also for any agent that is not remote, whose
 * behaviour does not change), else the HTTP status and a reason that never carries a token.
 */
export async function checkRemoteAgentBearer(
  agent: Pick<Agent, 'deployment' | 'name' | 'id'> | null | undefined,
  authorization: string | null | undefined,
  getSecret: RemoteClientDeps['getSecret'] = vaultGetSecret,
  /**
   * Called with the rotation's `since` when it ends (F154): the agent presented the new host token, or the
   * rotation is past its deadline. Never for the old token, nor while the new one is not written yet.
   */
  onNewToken?: (since: string) => unknown
): Promise<{ status: number; error: string } | null> {
  if (!agent || !isRemoteAgent(agent)) return null
  let name: string
  try {
    name = storedRemoteConfig(agent).hostTokenSecret
  } catch {
    return { status: 403, error: 'This remote agent\'s record is not valid, so the host accepts no heartbeat from it' }
  }
  const presented = bearerOf({ authorization: authorization || undefined })
  if (!presented) return { status: 401, error: 'A remote agent must send Authorization: Bearer' }
  let expected: string
  try {
    expected = await readRemoteSecret(name, getSecret)
  } catch (err) {
    console.error(`[Remote agent] heartbeat for ${agent.name || agent.id} refused: ${(err as Error).message}`)
    return { status: 503, error: 'The host cannot read this agent\'s token from its vault' }
  }
  const record = (agent.deployment.cloud as { rotation?: Partial<RemoteRotation> } | undefined)?.rotation
  if (!record) return sameToken(presented, expected) ? null : { status: 401, error: 'Invalid bearer token' }
  // A rotation: the old host token is compared first, so a token still in both entries (the new one not written
  // yet) never ends it. Old is accepted only until the deadline.
  const pending = !!pendingRotation(agent)
  const old = await getSecret!(previousTokenNames(agent.id).hostTokenSecret).catch(() => null)
  const since = typeof record.since === 'string' ? record.since : ''
  if (!pending && onNewToken) await onNewToken(since) // past the deadline: the old entries go
  if (old && sameToken(presented, old)) return pending ? null : { status: 401, error: 'Invalid bearer token' }
  if (!sameToken(presented, expected)) return { status: 401, error: 'Invalid bearer token' }
  if (pending && onNewToken && !(old && sameToken(expected, old))) await onNewToken(since)
  return null
}
