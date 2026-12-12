/**
 * Per-agent MCP servers (docs/design/per-agent-mcp-config.md): the checks and the harness formats, in one plain-JS
 * file the host and the agent server share (agent-container/lib/mcp-render.mjs is a byte-identical copy).
 *
 * A server here is { name, url, token }: `token` true means the program gets its bearer from AIM_MCP_<NAME> in its
 * environment. The caller passes only servers whose token is really there: Claude Code sends the literal
 * "Bearer ${AIM_MCP_X}" when the variable is unset, so a server without its token must not be rendered at all.
 */

export const MCP_NAME_RE = /^[a-z][a-z0-9-]{0,31}$/
export const MCP_MAX_SERVERS = 32
/** The programs that take per-agent servers (by resolved kind) */
export const MCP_KINDS = ['claude', 'codex']

/** The variable that carries a server's token: apps-linear -> AIM_MCP_APPS_LINEAR */
export function mcpEnvName(name) {
  return `AIM_MCP_${name.toUpperCase().replace(/-/g, '_')}`
}

/** The url when it is https, or http to loopback; else null. Returned as the parser writes it (no quote, no space). */
export function mcpUrl(url) {
  if (typeof url !== 'string' || url.length > 2048) return null
  let u
  try { u = new URL(url) } catch { return null }
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null
  if (u.username || u.password) return null // a secret in the url would land in argv and files
  return /^[\x21-\x7e]+$/.test(u.href) && !/["'\\`$]/.test(u.href) ? u.href : null
}

/** One server as the wire carries it ({ name, url, token? }). Returns the clean entry, or a string: the reason. */
export function checkMcpServer(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return 'each server must be an object'
  if (typeof s.name !== 'string' || !MCP_NAME_RE.test(s.name)) return 'name must be 1 to 32 lower-case letters, digits or dashes, starting with a letter'
  const url = mcpUrl(s.url)
  if (!url) return `${s.name}: url must be https, or http to localhost, with no credentials in it`
  if (s.token !== undefined && typeof s.token !== 'boolean') return `${s.name}: token must be true or false`
  return { name: s.name, url, ...(s.token ? { token: true } : {}) }
}

/** A list of servers: unique names, at most MCP_MAX_SERVERS. Returns the clean list, or a string: the reason. */
export function checkMcpList(list) {
  if (!Array.isArray(list)) return 'servers must be an array'
  if (list.length > MCP_MAX_SERVERS) return `at most ${MCP_MAX_SERVERS} servers`
  const out = []
  for (const s of list) {
    const c = checkMcpServer(s)
    if (typeof c === 'string') return c
    if (out.some(o => o.name === c.name)) return `${c.name}: the name is used twice`
    out.push(c)
  }
  return out
}

/**
 * The program's words and file for these servers. `file` is where the caller writes `json` (Claude Code, 0600).
 * The words go LAST among the flags: --mcp-config takes several values and would swallow a prompt after it.
 * Returns { args: [], json: null } for a kind without support or no servers.
 */
export function renderMcp(kind, servers, { file } = {}) {
  if (!servers?.length || !MCP_KINDS.includes(kind)) return { args: [], json: null }
  if (kind === 'claude') {
    const mcpServers = {}
    for (const s of servers) {
      mcpServers[s.name] = { type: 'http', url: s.url, ...(s.token ? { headers: { Authorization: `Bearer \${${mcpEnvName(s.name)}}` } } : {}) }
    }
    // No --strict-mcp-config: the agent keeps its own servers and plugins (the AMP channel among them)
    return { args: ['--mcp-config', file], json: { mcpServers } }
  }
  // codex: argv overrides only, never ~/.codex/config.toml (the host shares it). TOML literal strings ('...'): a
  // double quote would end the "..." group a local start is sent in (tmux-safe splitKeySpec); mcpUrl allows no '
  const args = []
  for (const s of servers) {
    args.push('-c', `mcp_servers.${s.name}.url='${s.url}'`)
    if (s.token) args.push('-c', `mcp_servers.${s.name}.bearer_token_env_var='${mcpEnvName(s.name)}'`)
  }
  return { args, json: null }
}

/**
 * The agent's own extra arguments without MCP words: only the rendered list (above) adds MCP servers. Extra
 * arguments can be set without the owner and grant checks (PATCH programArgs), so `-c mcp_servers.x.url=...` with
 * `bearer_token_env_var=AIM_MCP_APPS` would send this agent's token to another URL. Drops --mcp-config (and its
 * values, up to the next flag), --strict-mcp-config, a -c / --config whose value starts with mcp_servers (in every
 * form: `-c v`, `-cv`, `-c=v`, `--config=v`), and any word that names AIM_MCP_.
 */
export function dropMcpWords(words) {
  const out = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w === '--mcp-config') { while (i + 1 < words.length && !words[i + 1].startsWith('-')) i++; continue }
    if (w.startsWith('--mcp-config=') || w === '--strict-mcp-config' || w.includes('AIM_MCP_')) continue
    if ((w === '-c' || w === '--config') && /^mcp_servers/.test(words[i + 1] || '')) { i++; continue }
    if (/^(-c=?|--config=)mcp_servers/.test(w)) continue
    out.push(w)
  }
  return out
}
