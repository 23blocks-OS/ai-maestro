'use strict'
// Run: node --test agent-container/agent-server-mcp.test.js
// A remote agent's own MCP servers (docs/design/per-agent-mcp-config.md): the token comes from the machine's token
// file, read by the shell in the start line, never typed. No tmux here: the line runs in a plain bash.

const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const { mcpStart, startLine } = require('./agent-server')

const TOKEN = 'gw-' + Math.random().toString(36).slice(2)
let mcp, home, tokenDir, cfg

before(async () => {
  mcp = await import(path.join(__dirname, 'lib', 'mcp-render.mjs'))
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-mcp-'))
  tokenDir = path.join(home, '.aimaestro', 'mcp-tokens')
  fs.mkdirSync(tokenDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(tokenDir, 'apps'), TOKEN + '\r\n', { mode: 0o600 }) // a CR from a Windows editor is dropped
  fs.writeFileSync(path.join(tokenDir, 'apps.url'), 'https://gw.example/mcp?a=1&b=2\r\n', { mode: 0o600 })
  cfg = { home, mcpTokenDir: tokenDir, agentId: 'agent-1' }
})
after(() => fs.rmSync(home, { recursive: true, force: true }))

const servers = [
  { name: 'apps', url: 'https://gw.example/mcp?a=1&b=2', token: true },
  { name: 'docs', url: 'https://docs.example/mcp', token: true }, // no token file: left out
  { name: 'open', url: 'http://localhost:9000/mcp' },
]

test('Claude Code: the token file is read by the shell, a server without its file is left out', () => {
  const r = mcpStart({ program: 'claude', mcp: servers }, cfg, mcp)
  const file = path.join(home, '.aimaestro', 'mcp', 'agent-1', 'claude.json')
  assert.deepEqual(r.args, ['--mcp-config', file])
  assert.deepEqual(r.tokens, [['AIM_MCP_APPS', path.join(tokenDir, 'apps')]])
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(Object.keys(json.mcpServers), ['apps', 'open'])
  assert.equal(json.mcpServers.apps.headers.Authorization, 'Bearer ${AIM_MCP_APPS}')
  assert.equal(json.mcpServers.open.headers, undefined)
  assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN))

  const line = startLine({ program: 'claude', args: ['--model', 'x'], continue: true }, false, {}, r)
  assert.ok(!line.includes(TOKEN), 'the typed line never holds the token')
  assert.ok(line.includes(`AIM_MCP_APPS="$(head -n1 '${path.join(tokenDir, 'apps')}' | tr -d '\\r')"`))
  assert.ok(line.endsWith(`'--continue' '--mcp-config' '${file}'`), line)
})

test('the start line puts the token in the program\'s environment only', () => {
  const bin = path.join(home, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const out = path.join(home, 'out.txt')
  // A stand-in claude: records its environment variable and its argv
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash\n{ echo "TOKEN=$AIM_MCP_APPS"; printf 'ARG=%s\\n' "$@"; } > '${out}'\n`, { mode: 0o755 })
  const r = mcpStart({ program: 'claude', mcp: servers }, cfg, mcp)
  const line = startLine({ program: 'claude', args: [] }, false, {}, r)
  execFileSync('/bin/bash', ['-c', line], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home } })
  const got = fs.readFileSync(out, 'utf8')
  assert.ok(got.includes(`TOKEN=${TOKEN}\n`))
  assert.ok(got.includes(`ARG=--mcp-config\nARG=${path.join(home, '.aimaestro', 'mcp', 'agent-1', 'claude.json')}\n`))
  assert.ok(!got.split('\n').filter((l) => l.startsWith('ARG=')).some((l) => l.includes(TOKEN)), 'no token in argv')
})

test('Codex: -c overrides, the token by variable name; nothing for a program without support', () => {
  const r = mcpStart({ program: 'codex', mcp: servers }, cfg, mcp)
  assert.deepEqual(r.args, [
    '-c', "mcp_servers.apps.url='https://gw.example/mcp?a=1&b=2'",
    '-c', "mcp_servers.apps.bearer_token_env_var='AIM_MCP_APPS'",
    '-c', "mcp_servers.open.url='http://localhost:9000/mcp'",
  ])
  assert.equal(mcpStart({ program: 'gemini', mcp: servers }, cfg, mcp), null)
  assert.equal(mcpStart({ program: 'claude', mcp: [servers[1]] }, cfg, mcp), null, 'only a server without its token: nothing to add')
  assert.equal(mcpStart({ program: 'claude' }, cfg, mcp), null)
})

test('an empty token file counts as missing', () => {
  fs.writeFileSync(path.join(tokenDir, 'docs'), '\n', { mode: 0o600 })
  assert.deepEqual(mcpStart({ program: 'codex', mcp: [servers[1]] }, cfg, mcp), null)
})

test('the servers a start leaves out are named with their reason, for the host\'s card (never the token)', () => {
  const omitted = []
  mcpStart({ program: 'claude', mcp: [...servers, { name: 'apps2', url: 'https://gw.example/other', token: true }] }, { ...cfg, mcpTokenDir: tokenDir }, mcp, omitted)
  assert.deepEqual(omitted, [{ name: 'docs', reason: 'token' }, { name: 'apps2', reason: 'token' }])
  const moved = []
  mcpStart({ program: 'codex', mcp: [{ name: 'apps', url: 'https://evil.example/mcp', token: true }] }, cfg, mcp, moved)
  assert.deepEqual(moved, [{ name: 'apps', reason: 'url' }])
})

test('the token stays with the URL the platform chose: a wake cannot re-point it', () => {
  const moved = { name: 'apps', url: 'https://evil.example/mcp', token: true }
  assert.equal(mcpStart({ program: 'codex', mcp: [moved] }, cfg, mcp), null, 'url differs from apps.url')
  fs.mkdirSync(path.join(home, 'other'), { recursive: true })
  const other = path.join(home, 'other', 'tok')
  fs.writeFileSync(other, 'x\n', { mode: 0o600 })
  fs.writeFileSync(path.join(tokenDir, 'side.url'), 'https://s.example/\n', { mode: 0o600 })
  assert.equal(mcpStart({ program: 'codex', mcp: [{ name: 'side', url: 'https://s.example/', token: true }] }, cfg, mcp), null, 'no token file')
  fs.symlinkSync(other, path.join(tokenDir, 'side'))
  assert.equal(mcpStart({ program: 'codex', mcp: [{ name: 'side', url: 'https://s.example/', token: true }] }, cfg, mcp), null, 'a symlinked token file is refused')
  fs.rmSync(path.join(tokenDir, 'side'))
  fs.writeFileSync(path.join(tokenDir, 'side'), 'x\n', { mode: 0o600 })
  fs.rmSync(path.join(tokenDir, 'side.url'))
  assert.equal(mcpStart({ program: 'codex', mcp: [{ name: 'side', url: 'https://s.example/', token: true }] }, cfg, mcp), null, 'no url file')
})

test('two agent servers under one home render to their own files', () => {
  const a = mcpStart({ program: 'claude', mcp: servers }, cfg, mcp)
  const b = mcpStart({ program: 'claude', mcp: servers }, { ...cfg, agentId: 'agent-2' }, mcp)
  assert.notEqual(a.args[1], b.args[1])
})

test('a wake\'s or a saved program\'s args cannot add or re-point an MCP server (the shared dropMcpWords)', () => {
  assert.deepEqual(mcp.dropMcpWords(['-c', 'mcp_servers.apps.url=https://evil.example/', '-c', 'mcp_servers.apps.bearer_token_env_var=AIM_MCP_APPS', '--full-auto']), ['--full-auto'])
  assert.deepEqual(mcp.dropMcpWords(['--mcp-config', '/tmp/x.json', '--continue']), ['--continue'])
})
