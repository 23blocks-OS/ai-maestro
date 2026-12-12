/**
 * An agent's own MCP servers (docs/design/per-agent-mcp-config.md): read and written here, rendered at program start.
 *
 * The record holds a server's URL and the NAME of the vault entry with its token, never a value. A writer (a module
 * or `api`, the REST route) replaces only its own entries. Served by app/api/agents/[id]/mcp and the headless router.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { getAgent, setAgentMcpServers } from '@/lib/agent-registry'
import { checkMcpServer, renderMcp, mcpEnvName, MCP_KINDS, MCP_MAX_SERVERS } from '@/lib/mcp-render.mjs'
import { writeFileAtomicSync } from '@/lib/atomic-write.mjs'
import { isSafeAgentId } from '@/lib/safe-ids'
import { agentParty, governanceCheck } from '@/lib/policy-check'
import { policyDeniedResult, type PolicyParty } from '@/lib/policy'
import { agentNotFound, invalidField, invalidRequest, operationFailed, type ServiceResult } from '@/services/service-errors'
import type { Agent, AgentMcpServer } from '@/types/agent'

export const MCP_OWNER_RE = /^(api|module:[a-z0-9][a-z0-9-]{0,63})$/
const BEARER_SECRET_RE = /^[A-Z][A-Z0-9_]{0,63}$/
/** The REST writer may name only vault entries made for MCP, never the agent's credential or another tool's key */
export const API_BEARER_PREFIX = 'AIM_MCP_'

export interface AgentMcpView { servers: AgentMcpServer[]; updatedAt?: string }

const view = (agent: Agent): AgentMcpView => ({ servers: agent.mcp?.servers || [], ...(agent.mcp?.updatedAt && { updatedAt: agent.mcp.updatedAt }) })

/** GET: the agent's servers with their vault names and owners. A token value is never stored, so none can be read back */
export function getAgentMcp(agentId: string): ServiceResult<AgentMcpView> {
  const agent = getAgent(agentId)
  if (!agent) return agentNotFound(agentId)
  return { data: view(agent), status: 200 }
}

/** One entry from a caller: name, url and an optional auth.bearerSecret (a vault NAME), nothing else */
function parseEntry(s: unknown): AgentMcpServer | string {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'each server must be an object'
  const e = s as Record<string, unknown>
  const extra = Object.keys(e).filter(k => !['name', 'url', 'auth'].includes(k))
  if (extra.length) return `a server has only name, url and auth (${extra.join(', ')} refused): a token belongs in the vault`
  const c = checkMcpServer({ name: e.name, url: e.url })
  if (typeof c === 'string') return c
  if (e.auth === undefined || e.auth === null) return { name: c.name, url: c.url, owner: '' }
  const a = e.auth as Record<string, unknown>
  if (typeof a !== 'object' || Array.isArray(a) || Object.keys(a).some(k => k !== 'bearerSecret')) return `${c.name}: auth has only bearerSecret, the NAME of a vault entry`
  if (typeof a.bearerSecret !== 'string' || !BEARER_SECRET_RE.test(a.bearerSecret)) {
    return `${c.name}: auth.bearerSecret is the NAME of a vault entry (A-Z, 0-9, _), never the token`
  }
  return { name: c.name, url: c.url, auth: { bearerSecret: a.bearerSecret }, owner: '' }
}

/**
 * PUT: replace this owner's servers. Other owners' entries stay; a name another owner uses is refused. Sending a vault
 * entry to a URL it was not sent to before is `secret.grant`, as giving the agent a credential is.
 */
export function setAgentMcp(agentId: string, body: unknown, owner = 'api', caller?: PolicyParty): ServiceResult<AgentMcpView> {
  if (!MCP_OWNER_RE.test(owner)) return invalidField('owner', 'owner is api or module:<name>')
  const agent = getAgent(agentId)
  if (!agent) return agentNotFound(agentId)
  const list = (body as { servers?: unknown } | null)?.servers
  if (!Array.isArray(list)) return invalidField('servers', 'servers must be an array')
  const servers: AgentMcpServer[] = []
  for (const s of list) {
    const e = parseEntry(s)
    if (typeof e === 'string') return invalidField('servers', e)
    if (servers.some(x => x.name === e.name)) return invalidField('servers', `${e.name}: the name is used twice`)
    if (owner === 'api' && e.auth && !e.auth.bearerSecret.startsWith(API_BEARER_PREFIX)) {
      return invalidField('servers', `${e.name}: auth.bearerSecret must start with ${API_BEARER_PREFIX} (a vault entry made for this MCP server)`)
    }
    servers.push(e)
  }
  // A vault entry already sent to this URL is no new grant; a new name, or a known name re-pointed, is
  const before = new Set((agent.mcp?.servers || []).filter(s => s.auth).map(s => `${s.auth!.bearerSecret} ${s.url}`))
  if (servers.some(s => s.auth && !before.has(`${s.auth.bearerSecret} ${s.url}`))) {
    const refused = governanceCheck('secret.grant', agentParty(agent), caller)
    if (refused) return policyDeniedResult(refused)
  }
  const others = (agent.mcp?.servers || []).filter(s => s.owner !== owner)
  const taken = servers.find(s => others.some(o => o.name === s.name))
  if (taken) return invalidField('servers', `${taken.name}: another writer (${others.find(o => o.name === taken.name)!.owner}) uses this name`)
  if (others.length + servers.length > MCP_MAX_SERVERS) return invalidField('servers', `at most ${MCP_MAX_SERVERS} servers for each agent`)
  const saved = setAgentMcpServers(agentId, owner, servers)
  if (!saved) return operationFailed('save the MCP servers', 'the registry could not be written')
  return { data: view(saved), status: 200 }
}

/**
 * An imported record's servers (a transfer from another host): each entry is checked again as a REST write is, and
 * kept as the `api` owner only when it has no token or names an AIM_MCP_ vault entry. Anything else is dropped: on
 * this host a module's declared name or another vault name may mean another secret. `dropped` names what was left out.
 */
export function importedMcp(raw: unknown): { mcp?: Agent['mcp']; dropped: string[] } {
  const list = (raw as { servers?: unknown } | null)?.servers
  if (!Array.isArray(list)) return { dropped: [] }
  const servers: AgentMcpServer[] = []
  const dropped: string[] = []
  for (const s of list.slice(0, MCP_MAX_SERVERS)) {
    const { owner: _owner, ...entry } = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>
    const e = parseEntry(entry)
    if (typeof e === 'string' || (e.auth && !e.auth.bearerSecret.startsWith(API_BEARER_PREFIX)) || servers.some(x => x.name === e.name)) {
      dropped.push(typeof (entry as { name?: unknown }).name === 'string' ? String(entry.name).slice(0, 32) : '?')
      continue
    }
    servers.push({ ...e, owner: 'api' })
  }
  dropped.push(...list.slice(MCP_MAX_SERVERS).map(() => '?'))
  return { ...(servers.length && { mcp: { servers, updatedAt: new Date().toISOString() } }), dropped }
}

/** DELETE: remove this owner's servers */
export function deleteAgentMcp(agentId: string, owner = 'api', caller?: PolicyParty): ServiceResult<AgentMcpView> {
  if (!MCP_OWNER_RE.test(owner)) return invalidRequest('owner is api or module:<name>')
  return setAgentMcp(agentId, { servers: [] }, owner, caller)
}

/** Where a local agent's Claude Code render goes: ~/.aimaestro/agents/<id>/mcp/claude.json */
export function mcpRenderFile(agentId: string, home = os.homedir()): string {
  if (!isSafeAgentId(agentId)) throw new Error('unsafe agent id')
  return path.join(home, '.aimaestro', 'agents', agentId, 'mcp', 'claude.json')
}

export interface LocalMcpLaunch {
  /** The program's words, last among its flags */
  args: string[]
  /** `AIM_MCP_<NAME>=<vault name>` for aim-secret exec, one per server with a token */
  uses: string[]
  /** Servers left out because their vault entry is missing */
  omitted: string[]
}

/**
 * A local start's MCP part: servers whose vault entry is missing are left out (Claude Code would send the literal
 * "Bearer ${VAR}"), the Claude Code file is written 0600, and the token reaches the program only through the
 * launcher's `aim-secret exec --use`. Never throws: a start goes on without the servers.
 */
export async function localMcpLaunch(
  agent: Pick<Agent, 'id' | 'name' | 'mcp'>,
  kind: string | null,
  deps: { hasSecret?: (name: string) => Promise<boolean>; home?: string } = {},
): Promise<LocalMcpLaunch> {
  const none = { args: [], uses: [], omitted: [] }
  const all = agent.mcp?.servers || []
  if (!all.length || !kind || !MCP_KINDS.includes(kind)) return none
  try {
    const hasSecret = deps.hasSecret ?? (async (n: string) => (await import('@/lib/secret-vault.mjs')).hasSecret(n))
    const present: { name: string; url: string; token?: boolean }[] = []
    const uses: string[] = []
    const omitted: string[] = []
    for (const s of all) {
      if (typeof checkMcpServer({ name: s.name, url: s.url }) === 'string') { omitted.push(s.name); continue }
      if (!s.auth) { present.push({ name: s.name, url: s.url }); continue }
      // The REST writer's rule again at start, for a record written by hand or by an older import
      const apiWithoutPrefix = s.owner === 'api' && !s.auth.bearerSecret.startsWith(API_BEARER_PREFIX)
      if (apiWithoutPrefix || !BEARER_SECRET_RE.test(s.auth.bearerSecret) || !(await hasSecret(s.auth.bearerSecret).catch(() => false))) { omitted.push(s.name); continue }
      present.push({ name: s.name, url: s.url, token: true })
      uses.push(`${mcpEnvName(s.name)}=${s.auth.bearerSecret}`)
    }
    for (const n of omitted) console.warn(`[MCP] ${agent.name}: ${n} left out at start (its token is missing from the vault, or the entry is invalid)`)
    const file = mcpRenderFile(agent.id, deps.home)
    const r = renderMcp(kind, present, { file })
    if (r.json) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      writeFileAtomicSync(file, JSON.stringify(r.json, null, 2), { mode: 0o600 })
      fs.chmodSync(file, 0o600) // an older file keeps its mode
    }
    return { args: r.args, uses, omitted }
  } catch (err) {
    console.error(`[MCP] ${agent.name}: starting without its MCP servers: ${(err as Error).message}`)
    return none
  }
}
