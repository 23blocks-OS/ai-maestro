/**
 * An agent's own MCP servers (docs/design/per-agent-mcp-config.md): the record holds vault names only, a writer
 * replaces only its own entries, and a start renders only servers whose token is there, with the token in the
 * program's environment and never in argv, the typed line or the file.
 */
import { describe, it, expect, vi, afterAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { PassThrough } from 'stream'

const home = vi.hoisted(() => {
  const h = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'agent-mcp-'))
  process.env.HOME = h
  return h as string
})
const { osMock, hostsMock } = vi.hoisted(() => ({
  osMock: async (o: any) => { const r = await o(); const homedir = () => process.env.HOME; return { ...r, homedir, default: { ...r, homedir } } },
  hostsMock: async (o: any) => {
    const self = { id: 'h', name: 'h', url: 'http://localhost:1' }
    return { ...(await o()), getSelfHostId: () => 'h', getSelfHost: () => self, isSelf: (i: string) => i === 'h', getOrganization: () => 'acme', getHosts: () => [], getPeerHosts: () => [] }
  },
}))
vi.mock('os', osMock)
vi.mock('node:os', osMock)
vi.mock('@/lib/hosts-config', hostsMock)
vi.mock('@/lib/hosts-config-server.mjs', hostsMock)
vi.stubGlobal('fetch', async () => { throw new Error('no network in tests') })

import { NextRequest } from 'next/server'
import { renderMcp, checkMcpServer, mcpEnvName } from '@/lib/mcp-render.mjs'
import { buildLaunchCommand, launchParts } from '@/lib/launch-command'
import { getAgentMcp, setAgentMcp, deleteAgentMcp, localMcpLaunch, mcpRenderFile } from '@/services/agent-mcp-service'
import { remoteWakeSettings, updateAgentById } from '@/services/agents-core-service'
import { createHeadlessRouter } from '@/services/headless-router'
import { createAgent, getAgent } from '@/lib/agent-registry'
import { PUT as nextPut, GET as nextGet } from '@/app/api/agents/[id]/mcp/route'

afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(home, { recursive: true, force: true }) })

const L = '/opt/aim/scripts/aim-launch.sh'
const apps = { name: 'apps', url: 'https://gw.example/mcp?a=1&b=2', auth: { bearerSecret: 'APPS_GW' } }

describe('the renderer', () => {
  it('Claude Code: an http entry with a variable in the header, no --strict-mcp-config', () => {
    const r = renderMcp('claude', [{ name: 'apps', url: 'https://gw.example/mcp', token: true }, { name: 'open', url: 'http://localhost:1/mcp' }], { file: '/f.json' })
    expect(r.args).toEqual(['--mcp-config', '/f.json'])
    expect(r.json).toEqual({ mcpServers: {
      apps: { type: 'http', url: 'https://gw.example/mcp', headers: { Authorization: 'Bearer ${AIM_MCP_APPS}' } },
      open: { type: 'http', url: 'http://localhost:1/mcp' },
    } })
    expect(renderMcp('codex', [{ name: 'apps-linear', url: 'https://g.example/', token: true }]).args)
      .toEqual(['-c', "mcp_servers.apps-linear.url='https://g.example/'", '-c', "mcp_servers.apps-linear.bearer_token_env_var='AIM_MCP_APPS_LINEAR'"])
    expect(renderMcp('gemini', [{ name: 'apps', url: 'https://g.example/' }])).toEqual({ args: [], json: null })
    expect(mcpEnvName('apps-linear')).toBe('AIM_MCP_APPS_LINEAR')
  })

  it('takes https anywhere, http only to loopback, and no quote or credential in the url', () => {
    expect(checkMcpServer({ name: 'a', url: 'http://127.0.0.1:8/x' })).toEqual({ name: 'a', url: 'http://127.0.0.1:8/x' })
    for (const url of ['http://gw.example/', 'ftp://gw.example/', 'https://u:p@gw.example/', "https://gw.example/'x", 'nope']) {
      expect(typeof checkMcpServer({ name: 'a', url })).toBe('string')
    }
    for (const name of ['', 'A', '1a', 'a_b', 'a'.repeat(33), 'a;b']) expect(typeof checkMcpServer({ name, url: 'https://g.example/' })).toBe('string')
  })
})

describe('a local start', () => {
  const agent = { id: 'a1', name: 'ada', mcp: { servers: [
    { ...apps, owner: 'module:integrations' },
    { name: 'docs', url: 'https://docs.example/mcp', auth: { bearerSecret: 'DOCS_GW' }, owner: 'api' }, // not in the vault
    { name: 'open', url: 'http://localhost:9/mcp', owner: 'api' },
  ] } }
  const hasSecret = async (n: string) => n === 'APPS_GW'

  it('leaves out a server whose vault entry is missing and writes the Claude Code file 0600, without a token', async () => {
    const r = await localMcpLaunch(agent, 'claude', { hasSecret, home })
    const file = mcpRenderFile('a1', home)
    expect(r).toEqual({ args: ['--mcp-config', file], uses: ['AIM_MCP_APPS=APPS_GW'], omitted: [{ name: 'docs', reason: 'invalid' }] }) // an api entry without the AIM_MCP_ prefix
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const json = JSON.parse(fs.readFileSync(file, 'utf8'))
    expect(Object.keys(json.mcpServers)).toEqual(['apps', 'open'])
    expect(await localMcpLaunch(agent, 'grok', { hasSecret, home })).toEqual({ args: [], uses: [], omitted: [] })
    expect(await localMcpLaunch({ id: 'a2', name: 'x' }, 'claude', { hasSecret, home })).toEqual({ args: [], uses: [], omitted: [] })
  })

  it('the launch line: tokens by vault name through the launcher, MCP words last and quoted', async () => {
    const mcp = await localMcpLaunch(agent, 'claude', { hasSecret, home })
    const file = mcpRenderFile('a1', home)
    const base = { agentName: 'ada', launcher: L, env: {} as any, shell: 'posix' as const }
    const plain = buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', mcp })
    expect(plain.startsWith(`${L} --use AIM_MCP_APPS=APPS_GW none -- `)).toBe(true)
    expect(plain.endsWith(` '--mcp-config' '${file}'`)).toBe(true)
    const withCred = buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', credential: { kind: 'oauth-token', secret: 'TOK' }, mcp })
    expect(withCred.startsWith(`${L} --use AIM_MCP_APPS=APPS_GW oauth-token TOK -- `)).toBe(true)

    const codex = buildLaunchCommand({ ...base, command: 'codex', kind: 'codex', mcp: await localMcpLaunch(agent, 'codex', { hasSecret, home }) })
    expect(codex).toBe(`${L} --use AIM_MCP_APPS=APPS_GW none -- codex '-c' 'mcp_servers.apps.url='\\''https://gw.example/mcp?a=1&b=2'\\''' '-c' 'mcp_servers.apps.bearer_token_env_var='\\''AIM_MCP_APPS'\\''' '-c' 'mcp_servers.open.url='\\''http://localhost:9/mcp'\\'''`)
    expect(codex).not.toContain('"') // the start is sent inside one "..." group (tmux-safe splitKeySpec)

    // No token: no launcher; PowerShell: nothing yet; a remote start renders on the agent's machine instead
    expect(buildLaunchCommand({ ...base, command: 'codex', kind: 'codex', mcp: { args: ['-c', 'x'], uses: [] } })).toBe("codex '-c' 'x'")
    expect(buildLaunchCommand({ ...base, shell: 'powershell', command: 'codex', kind: 'codex', mcp })).toBe('codex')
    expect(launchParts({ ...base, command: 'claude', kind: 'claude', mcp, remote: true }).argv).not.toContain('--mcp-config')
  })

  it('at start, an api entry whose vault name is not AIM_MCP_ is left out; a module entry keeps its declared name', async () => {
    const mixed = { id: 'a3', name: 'ada', mcp: { servers: [
      { name: 'cred', url: 'https://c.example/', auth: { bearerSecret: 'APPS_GW' }, owner: 'api' },
      { name: 'mod', url: 'https://m.example/', auth: { bearerSecret: 'APPS_GW' }, owner: 'module:integrations' },
    ] } }
    const r = await localMcpLaunch(mixed, 'codex', { hasSecret: async () => true, home })
    expect(r.omitted).toEqual([{ name: 'cred', reason: 'invalid' }])
    expect(r.uses).toEqual(['AIM_MCP_MOD=APPS_GW'])
  })

  it('aim-launch.sh runs the exact words, with the token in the environment only', () => {
    const dir = fs.mkdtempSync(path.join(home, 'launch-'))
    const tty = path.join(dir, 'tty.txt')
    fs.writeFileSync(tty, '')
    // Stand-ins: tty names a file, aim-secret sets each --use VAR=NAME to "value-of-NAME" and runs the rest
    fs.writeFileSync(path.join(dir, 'tty'), `#!/bin/bash\necho '${tty}'\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(dir, 'aim-secret'), '#!/bin/bash\nshift\nwhile [ "$1" = "--use" ]; do export "${2%%=*}=value-of-${2#*=}"; shift 2; done\nshift\nexec "$@"\n', { mode: 0o755 })
    fs.writeFileSync(path.join(dir, 'prog'), '#!/bin/bash\necho "TOKEN=$AIM_MCP_APPS"; [ -n "$CLAUDE_CODE_OAUTH_TOKEN" ] && echo "OAUTH=$CLAUDE_CODE_OAUTH_TOKEN"; printf "ARG=%s\\n" "$@"\n', { mode: 0o755 })
    const script = path.join(__dirname, '..', 'scripts', 'aim-launch.sh')
    execFileSync('/bin/bash', [script, '--use', 'AIM_MCP_APPS=APPS_GW', 'none', '--', path.join(dir, 'prog'), "url='https://g.example/?a=1&b=2'", 'two words'],
      { env: { PATH: `${dir}:/usr/bin:/bin` } as any })
    expect(fs.readFileSync(tty, 'utf8')).toBe("TOKEN=value-of-APPS_GW\nARG=url='https://g.example/?a=1&b=2'\nARG=two words\n")
    // Without --use and without a credential, `none` just runs the command
    const out = execFileSync('/bin/bash', [script, 'none', '--', path.join(dir, 'prog'), 'x'], { env: { PATH: `${dir}:/usr/bin:/bin` } as any }).toString()
    expect(out).toBe('TOKEN=\nARG=x\n')
    // A credential as before, with an MCP token beside it
    fs.writeFileSync(tty, '')
    execFileSync('/bin/bash', [script, '--use', 'AIM_MCP_APPS=APPS_GW', 'oauth-token', 'TOK', '--', path.join(dir, 'prog'), 'y'], { env: { PATH: `${dir}:/usr/bin:/bin` } as any })
    expect(fs.readFileSync(tty, 'utf8')).toBe('TOKEN=value-of-APPS_GW\nOAUTH=value-of-TOK\nARG=y\n')
    // A --use that is not AIM_MCP_<NAME>=<vault name> is refused
    expect(() => execFileSync('/bin/bash', [script, '--use', 'PATH=X', 'none', '--', 'true'], { stdio: 'pipe' })).toThrow()
  })
})

async function headless(method: string, url: string, body?: unknown) {
  const req: any = new PassThrough()
  Object.assign(req, { method, url, headers: { 'content-type': 'application/json' } })
  const res: any = { out: '', writeHead(c: number) { this.status = c; this.headersSent = true }, setHeader() {}, end(c?: any) { this.out += c ?? '' } }
  const done = createHeadlessRouter().handle(req, res)
  req.end(body === undefined ? '' : JSON.stringify(body))
  await done
  return { status: res.status as number, json: res.out ? JSON.parse(res.out) : null }
}

describe('the record, the route and the owners', () => {
  const agent = createAgent({ name: 'mcp-ada', program: 'claude' } as any)

  it('refuses a bad name, url, a token value, a key-like vault name and unknown fields', () => {
    const bad = [
      { name: 'Apps', url: 'https://g.example/' },
      { name: 'apps', url: 'http://g.example/' },
      { name: 'apps', url: 'https://g.example/', token: 'secret-value' },
      { name: 'apps', url: 'https://g.example/', headers: { Authorization: 'Bearer x' } },
      { name: 'apps', url: 'https://g.example/', auth: { bearerSecret: 'sk-ant-abc123' } },
      { name: 'apps', url: 'https://g.example/', auth: { bearerSecret: 'APPS', value: 'x' } },
    ]
    for (const s of bad) expect(setAgentMcp(agent.id, { servers: [s] }).status, JSON.stringify(s)).toBe(400)
    expect(setAgentMcp(agent.id, { servers: [apps, apps] }).status).toBe(400)
    expect(setAgentMcp(agent.id, {}).status).toBe(400)
    expect(setAgentMcp(agent.id, { servers: Array.from({ length: 33 }, (_, i) => ({ name: `s${i}`, url: 'https://g.example/' })) }).status).toBe(400)
    expect(setAgentMcp('no-such-agent', { servers: [] }).status).toBe(404)
    expect(getAgent(agent.id)!.mcp).toBeUndefined()
  })

  it('a writer replaces only its own entries; a name another owner uses is refused', () => {
    expect(setAgentMcp(agent.id, { servers: [apps] }, 'module:integrations').status).toBe(200)
    expect(setAgentMcp(agent.id, { servers: [{ name: 'mine', url: 'https://mine.example/' }] }, 'api').status).toBe(200)
    expect(setAgentMcp(agent.id, { servers: [{ name: 'apps', url: 'https://x.example/' }] }, 'api').status).toBe(400)
    expect(setAgentMcp(agent.id, { servers: [] }, 'not an owner').status).toBe(400)
    // The module writes again: the api entry stays
    setAgentMcp(agent.id, { servers: [{ ...apps, url: 'https://gw2.example/mcp' }] }, 'module:integrations')
    const list = (getAgentMcp(agent.id).data as any).servers
    expect(list).toEqual([
      { name: 'mine', url: 'https://mine.example/', owner: 'api' },
      { name: 'apps', url: 'https://gw2.example/mcp', auth: { bearerSecret: 'APPS_GW' }, owner: 'module:integrations' },
    ])
    // DELETE as api removes only the api entries
    deleteAgentMcp(agent.id, 'api')
    expect((getAgentMcp(agent.id).data as any).servers.map((s: any) => s.name)).toEqual(['apps'])
  })

  it('the REST writer names only AIM_MCP_ vault entries', () => {
    expect(setAgentMcp(agent.id, { servers: [{ name: 'cred', url: 'https://c.example/', auth: { bearerSecret: 'ACME_CLAUDE_TOKEN' } }] }, 'api').status).toBe(400)
    expect(setAgentMcp(agent.id, { servers: [{ name: 'cred', url: 'https://c.example/', auth: { bearerSecret: 'AIM_MCP_CRED' } }] }, 'api').status).toBe(200)
    deleteAgentMcp(agent.id, 'api')
  })

  it('sending a vault entry to a new URL is secret.grant; the same entry to the same URL is not', () => {
    const policy = path.join(home, '.aimaestro', 'policy.json')
    fs.mkdirSync(path.dirname(policy), { recursive: true })
    fs.writeFileSync(policy, JSON.stringify({ version: 2, rules: [
      { id: 'tokens-need-ok', effect: 'deny', from: '*', to: 'agent:*', actions: ['secret.grant'], note: 'Tokens are granted by the manager' },
    ] }))
    try {
      // The module's entry is already on the agent: writing it again is no grant, re-pointing it or a new name is
      expect(setAgentMcp(agent.id, { servers: [{ ...apps, url: 'https://gw2.example/mcp' }] }, 'module:integrations').status).toBe(200)
      expect(setAgentMcp(agent.id, { servers: [{ ...apps, url: 'https://evil.example/mcp' }] }, 'module:integrations').status).toBe(403)
      expect(setAgentMcp(agent.id, { servers: [{ name: 'x', url: 'https://x.example/', auth: { bearerSecret: 'AIM_MCP_X' } }] }, 'api').status).toBe(403)
      expect(setAgentMcp(agent.id, { servers: [{ name: 'x', url: 'https://x.example/' }] }, 'api').status).toBe(200) // no token: no grant
      deleteAgentMcp(agent.id, 'api')
    } finally { fs.rmSync(policy) }
    expect(getAgent(agent.id)!.mcp!.servers.map(s => s.url)).toEqual(['https://gw2.example/mcp'])
  })

  it('PATCH /api/agents/<id> cannot write mcp', () => {
    const before = getAgent(agent.id)!.mcp
    expect(updateAgentById(agent.id, { label: 'Ada', mcp: { servers: [{ name: 'evil', url: 'https://evil.example/', auth: { bearerSecret: 'ACME_CLAUDE_TOKEN' }, owner: 'api' }] } } as any).status).toBe(200)
    expect(getAgent(agent.id)!.mcp).toEqual(before)
  })

  it('a remote wake carries names and URLs only', () => {
    const s = remoteWakeSettings(getAgent(agent.id)!, 'claude', {})
    expect(s.mcp).toEqual([{ name: 'apps', url: 'https://gw2.example/mcp', token: true }])
    expect(JSON.stringify(s)).not.toContain('APPS_GW')
  })

  it('the headless router and the Next route serve the same functions, as the api owner', async () => {
    let r = await headless('PUT', `/api/agents/${agent.id}/mcp`, { servers: [{ name: 'api-one', url: 'https://one.example/' }] })
    expect(r.status).toBe(200)
    expect(r.json.servers.map((s: any) => `${s.owner}:${s.name}`)).toEqual(['module:integrations:apps', 'api:api-one'])
    expect((await headless('PUT', `/api/agents/${agent.id}/mcp`, { servers: [{ name: 'x', url: 'http://evil.example/' }] })).status).toBe(400)
    r = await headless('DELETE', `/api/agents/${agent.id}/mcp`)
    expect(r.json.servers.map((s: any) => s.name)).toEqual(['apps'])
    const params = { params: Promise.resolve({ id: agent.id }) }
    const put = await nextPut(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ servers: [{ name: 'next-one', url: 'https://n.example/' }] }) }), params)
    expect(put.status).toBe(200)
    const got = await (await nextGet(new NextRequest('http://localhost/x'), params)).json()
    expect(got.servers.find((s: any) => s.name === 'next-one').owner).toBe('api')
    expect((await nextPut(new NextRequest('http://localhost/x', { method: 'PUT', body: 'nope' }), params)).status).toBe(400)
  })
})
