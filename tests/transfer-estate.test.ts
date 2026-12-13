/** F168: Transfer reads the agent's estate.yaml (docs/design/transfer-estate.md). */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import archiver from 'archiver'
import yauzl from 'yauzl'

const { home, sent } = vi.hoisted(() => {
  // the services read os.homedir() and os.tmpdir() when they load
  const fs = require('fs'), path = require('path')
  const home = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'transfer-estate-')))
  process.env.HOME = home
  process.env.TMPDIR = path.join(home, 'tmp')
  fs.mkdirSync(process.env.TMPDIR)
  return { home: home as string, sent: [] as any[] }
})
vi.mock('@/lib/message-send', () => ({ sendFromUI: async (o: any) => { sent.push(o); return {} } }))

import { getSelfHostId, clearHostsCache } from '@/lib/hosts-config'
import { getAgent } from '@/lib/agent-registry'
import { setRuntime } from '@/lib/agent-runtime'
import { issueSealKey } from '@/lib/transfer-seal'
import { exportAgentZip, importAgent, removeExport, transferAgent } from '@/services/agents-transfer-service'
import { parseEstate, planEstate, tarEntries } from '@/lib/agent-estate'

const ID = '33333333-3333-4333-8333-333333333333'
const WORK = path.join(home, 'work')
const agentDir = (...p: string[]) => path.join(home, '.aimaestro', 'agents', ID, ...p)

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
function wipe() {
  for (const d of fs.readdirSync(home)) if (d !== 'tmp') fs.rmSync(path.join(home, d), { recursive: true, force: true })
  write(path.join(home, '.aimaestro', 'hosts.json'), JSON.stringify({ organization: 'acme', hosts: [{ id: 'peer', name: 'peer', url: 'http://peer:23000', enabled: true }] }))
  clearHostsCache()
  write(path.join(home, '.aimaestro', 'agents', 'registry.json'), '[]')
}
const ESTATE = `
agent: acme-bot
items:
  - path: notes/
    source: git
  - path: .venv/
    source: rebuild
    rebuild: "uv venv .venv"
    transfer: exclude
  - path: ~/docs/
    source: host
    link_from: ~/old-docs
  - path: ~/.aimaestro/agents/<id>/tasks.json
    source: board
  - path: ~/src/brain
    source: clone
    origin: https://github.com/acme/brain
  - path: /etc/hosts
    source: host
  - path: ../escape
    source: host
  - path: ~/.agent-files/
    source: host
    secret: true
  - path: ~/.ssh/
    source: host
    secret: true
  - path: ~/.hidden-notes/
    source: host
  - path: ~/linked
    source: host
`
function sourceHost() {
  wipe()
  write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', workingDirectory: WORK, tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' }]))
  write(path.join(WORK, 'estate.yaml'), ESTATE)
  write(path.join(WORK, 'notes', 'a.md'), 'note')
  write(path.join(WORK, 'x', '.venv', 'keep.txt'), 'not the excluded one')
  write(path.join(WORK, '.venv', 'bin', 'python'), 'v'.repeat(4096))
  write(path.join(WORK, 'tools', 'estate.sh'), `#!/bin/sh\ntouch ${path.join(home, 'RAN')}\n`)
  fs.chmodSync(path.join(WORK, 'tools', 'estate.sh'), 0o755)
  write(path.join(home, 'docs', 'contract.md'), 'contract')
  write(path.join(home, 'docs', 'sub', 'b.md'), 'b')
  write(path.join(home, 'docs', 'api-token.txt'), 'secret')
  write(path.join(home, '.agent-files', 'config.json'), '{}')
  write(path.join(home, '.agent-files', 'space.key'), 'SECRET-BYTES')
  fs.chmodSync(path.join(home, '.agent-files', 'space.key'), 0o600)
  fs.chmodSync(path.join(home, '.agent-files'), 0o700)
  write(path.join(home, '.ssh', 'id_ed25519'), 'login key')
  write(path.join(home, '.hidden-notes', 'n.md'), 'n')
  write(path.join(home, 'outside-target', 'x.md'), 'x')
  fs.symlinkSync(path.join(home, 'outside-target'), path.join(home, 'linked'))
  // the board and the rest of the agent folder, with no estate entry needed
  write(agentDir('tasks.json'), JSON.stringify([{ id: 't1', subject: 'ship it', assigneeAgentId: ID }]))
  write(agentDir('memory-recalls.jsonl'), '{"q":"x"}\n')
  write(agentDir('speaking', 'log.jsonl'), '{"said":"hi"}\n')
}
async function exported(opts: Parameters<typeof exportAgentZip>[1] = { workingFolder: true }) {
  const r = await exportAgentZip(ID, opts)
  expect(r.status).toBe(200)
  const { filePath } = r.data as { filePath: string }
  const zip = fs.readFileSync(filePath)
  removeExport(filePath)
  return zip
}
function entries(zip: Buffer): Promise<string[]> {
  return new Promise((resolve, reject) => yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) => {
    if (err || !z) return reject(err)
    const out: string[] = []
    z.on('entry', e => { out.push(e.fileName); z.readEntry() })
    z.on('end', () => resolve(out))
    z.readEntry()
  }))
}
function zipOf(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = archiver('zip')
    const chunks: Buffer[] = []
    archive.on('data', c => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject)
    for (const [name, text] of Object.entries(files)) archive.append(text, { name })
    archive.finalize()
  })
}

setRuntime({ sessionExists: async () => false } as any)
beforeEach(() => { sent.length = 0; sourceHost() })

describe('estate.yaml', () => {
  it('parses only plain YAML: a custom or js tag is refused, not run', () => {
    expect('error' in parseEstate('items: !!js/function "function(){ return process.exit(1) }"')).toBe(true)
    expect('error' in parseEstate('items:\n  - path: !custom x\n')).toBe(true)
    expect('error' in parseEstate('agent: x\n')).toBe(true)
    expect(parseEstate('items:\n  - path: a\n    source: host\n')).toEqual({ items: [{ path: 'a', source: 'host' }] })
  })

  it('plans: excludes, carried host items, items the agent restores, and refused paths with their reason', () => {
    const plan = planEstate(WORK, ID, home)!
    expect(plan.excludes).toEqual(['.venv'])
    expect(plan.carried).toEqual(['docs'])
    expect(plan.carriedWithAgent).toEqual(['~/.aimaestro/agents/<id>/tasks.json'])
    expect(plan.restoredByAgent).toEqual([
      { path: '.venv/', source: 'rebuild', how: 'uv venv .venv' },
      { path: '~/src/brain', source: 'clone', how: 'https://github.com/acme/brain' },
    ])
    const refused = Object.fromEntries(plan.refused.map(r => [r.path, r.reason]))
    expect(refused['/etc/hosts']).toBe('outside the home folder')
    expect(refused['../escape']).toMatch(/\.\./)
    expect(refused['~/.hidden-notes/']).toMatch(/dot-folder/)
    expect(refused['~/.ssh/']).toMatch(/never writes/)
    expect(plan.secrets).toEqual([{ path: '~/.agent-files/', rel: '.agent-files' }])
    expect(refused['~/linked']).toBe('a symlink on the way')
  })

  it('a YAML alias bomb in a path is not flattened into a huge string', () => {
    const bomb = ['a: &a ["x","x","x","x","x","x","x","x","x"]']
    for (let i = 1; i < 8; i++) bomb.push(`${String.fromCharCode(97 + i)}: &${String.fromCharCode(97 + i)} [${Array(9).fill('*' + String.fromCharCode(96 + i)).join(',')}]`)
    write(path.join(WORK, 'estate.yaml'), `${bomb.join('\n')}\nitems:\n  - path: *h\n    source: host\n`)
    const started = Date.now()
    const plan = planEstate(WORK, ID, home)!
    expect(plan.refused).toEqual([{ path: '(not a string)', reason: 'no path' }])
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('refuses an item that holds the working folder or a secret item; nested items are carried once', () => {
    write(path.join(home, 'docs', 'inner', 'c.md'), 'c')
    write(path.join(WORK, 'estate.yaml'), [
      'items:',
      '  - { path: "~", source: host }',
      `  - { path: "${path.dirname(WORK)}", source: host }`,
      '  - { path: ~/docs, source: host }',
      '  - { path: ~/docs/inner, source: host }',
      '  - { path: ~/docs, source: host }',
      '  - { path: ~/keys, source: host }',
      '  - { path: ~/keys/k, source: host, secret: true }',
    ].join('\n'))
    write(path.join(home, 'keys', 'k', 'x'), 'k')
    const plan = planEstate(WORK, ID, home)!
    expect(plan.carried).toEqual(['docs'])
    expect(plan.secrets).toEqual([{ path: '~/keys/k', rel: path.join('keys', 'k') }])
    const reasons = plan.refused.map(r => r.reason).join('\n')
    expect(reasons).toMatch(/outside the home folder|holds the working folder/)
    expect(reasons).toContain('holds the working folder')
    expect(reasons).toContain('holds an item marked secret')
  })

  it('an estate.yaml that is a symlink is not read', () => {
    fs.rmSync(path.join(WORK, 'estate.yaml'))
    write(path.join(home, 'elsewhere.yaml'), ESTATE)
    fs.symlinkSync(path.join(home, 'elsewhere.yaml'), path.join(WORK, 'estate.yaml'))
    const plan = planEstate(WORK, ID, home)!
    expect(plan.error).toMatch(/not a regular file/)
    expect(plan.carried).toEqual([])
  })

  it('an excluded path is left out at its own place only, not wherever the name appears', () => {
    expect(tarEntries(WORK, [])).toEqual(['.'])
    const list = tarEntries(WORK, ['.venv'])
    expect(list).not.toContain('./.venv')
    expect(list).toContain('./x')
  })
})

describe('a transfer with an estate', () => {
  it('carries host items and the board, leaves out .venv, reports what the agent restores, and runs nothing', async () => {
    const zip = await exported()
    const names = await entries(zip)
    expect(names).toContain('estate/docs/contract.md')
    expect(names).toContain('estate/docs/sub/b.md')
    expect(names.some(n => n.includes('api-token'))).toBe(false) // looks like a secret
    expect(names.some(n => n.includes('.agent-files') || n.includes('outside-target') || n.includes('etc/hosts'))).toBe(false)
    expect(names).toContain('agent-folder/tasks.json')

    wipe()
    const r = await importAgent(zip)
    const data = r.data as any
    expect(data.success).toBe(true)
    expect(fs.readFileSync(path.join(home, 'docs', 'sub', 'b.md'), 'utf8')).toBe('b')
    expect(fs.readFileSync(path.join(home, 'docs', 'contract.md'), 'utf8')).toBe('contract')
    expect(data.stats.estateFilesImported).toBe(2)
    // the working folder came without .venv; a nested .venv the estate did not name came
    expect(fs.existsSync(path.join(WORK, '.venv'))).toBe(false)
    expect(fs.readFileSync(path.join(WORK, 'x', '.venv', 'keep.txt'), 'utf8')).toBe('not the excluded one')
    expect(fs.readFileSync(path.join(WORK, 'notes', 'a.md'), 'utf8')).toBe('note')
    // the board, memory-recalls and speaking/ travel by default
    expect(JSON.parse(fs.readFileSync(agentDir('tasks.json'), 'utf8'))[0].subject).toBe('ship it')
    expect(fs.existsSync(agentDir('memory-recalls.jsonl'))).toBe(true)
    expect(fs.existsSync(agentDir('speaking', 'log.jsonl'))).toBe(true)

    const report = data.warnings.join('\n')
    expect(report).toContain('Not carried, restored by the agent: ~/src/brain (clone: https://github.com/acme/brain)')
    expect(report).toContain('Not carried, restored by the agent: .venv/ (rebuild: uv venv .venv)')
    expect(report).toContain('Not carried: /etc/hosts (outside the home folder)')
    expect(report).toContain('~/docs/api-token.txt')

    // the server never ran the agent's script; the agent is told to run it itself
    expect(fs.existsSync(path.join(home, 'RAN'))).toBe(false)
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe(ID)
    expect(sent[0].content.message).toContain('tools/estate.sh check')
    expect(sent[0].content.message).toContain('~/src/brain (clone')
    expect(sent[0].from).not.toMatch(/^[a-zA-Z0-9_-]+$/) // can never be an agent's name
  })

  it('an item already on the destination is kept whole, never added to', async () => {
    const zip = await exported()
    wipe()
    write(path.join(home, 'docs', 'contract.md'), 'the new host\'s own')
    const data = (await importAgent(zip)).data as any
    expect(fs.readFileSync(path.join(home, 'docs', 'contract.md'), 'utf8')).toBe('the new host\'s own')
    expect(fs.existsSync(path.join(home, 'docs', 'sub'))).toBe(false)
    expect(data.warnings.join('\n')).toContain('Already on this host, kept as they are (estate.yaml): ~/docs')
  })

  it('secret: true items travel only in the sealed box of a move, keep their modes, and are reported by item path only', async () => {
    const plain = await exported()
    expect((await entries(plain)).some(n => n.includes('agent-files') || n.includes('space.key'))).toBe(false)

    const zip = await exported({ workingFolder: true, sealTo: issueSealKey() })
    const names = await entries(zip)
    expect(names.some(n => n.includes('agent-files') || n.includes('space.key') || n.includes('id_ed25519'))).toBe(false)
    expect(zip.includes(Buffer.from('SECRET-BYTES'))).toBe(false)

    wipe()
    const data = (await importAgent(zip)).data as any
    expect(data.success).toBe(true)
    // never written into place by the server (a sealed box proves nothing about its sender): staged for the agent
    expect(fs.existsSync(path.join(home, '.agent-files'))).toBe(false)
    const staged = agentDir('estate-secrets')
    const key = path.join(staged, '.agent-files', 'space.key')
    expect(fs.readFileSync(key, 'utf8')).toBe('SECRET-BYTES')
    expect(fs.statSync(key).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.join(staged, '.agent-files')).mode & 0o777).toBe(0o700)
    expect(fs.statSync(staged).mode & 0o777).toBe(0o700)
    expect(fs.existsSync(path.join(staged, '.ssh'))).toBe(false)
    const report = data.warnings.join('\n')
    expect(report).toContain('Secret items carried sealed, with their file modes (estate.yaml): ~/.agent-files/')
    expect(report).not.toContain('space.key')
    expect(sent[0].content.message).toContain(staged)

    // the staging folder never leaves again in clear
    const again = await exported()
    expect((await entries(again)).some(n => n.includes('estate-secrets'))).toBe(false)
  })

  it('a secret item from a plain export (no seal) is refused, not sent in clear', async () => {
    const zip = await exported()
    wipe()
    const data = (await importAgent(zip)).data as any
    expect(data.warnings.join('\n')).toContain('Not carried: ~/.agent-files/ (secret: it travels only sealed, in a move)')
    expect(fs.existsSync(path.join(home, '.agent-files'))).toBe(false)
  })

  it('.venv does not count against the cap; host items do', async () => {
    // 4 KB of .venv would not fit, the rest does
    const r = await exportAgentZip(ID, { workingFolder: true, maxWorkingFolderBytes: 2048 })
    expect(r.status).toBe(200)
    removeExport((r.data as any).filePath)
    write(path.join(home, 'docs', 'big.bin'), 'b'.repeat(4096))
    const over = await exportAgentZip(ID, { workingFolder: true, maxWorkingFolderBytes: 2048 })
    expect(over.status).toBe(400)
    expect(JSON.stringify(over.data)).toMatch(/and the paths its estate\.yaml carries/)
  })

  it('a crafted package cannot write into a dot-folder, ~/Library or through a symlink', async () => {
    wipe()
    fs.mkdirSync(path.join(home, 'elsewhere'))
    fs.symlinkSync(path.join(home, 'elsewhere'), path.join(home, 'via'))
    write(path.join(home, 'repo', '.git', 'HEAD'), 'ref')
    write(path.join(home, 'agentwork', 'x'), 'x')
    write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: 'other', name: 'other', workingDirectory: path.join(home, 'agentwork'), tools: {}, sessions: [] }]))
    const carried = ['.bashrc', '.config', 'Library', 'via', 'ok', 'repo/app', 'agentwork/new', 'node_modules']
    const zip = await zipOf({
      'manifest.json': JSON.stringify({ version: '1.3.0', contents: { hasRegistry: true, hasDatabase: false, hasMessages: false, estate: { carried, carriedWithAgent: [], restoredByAgent: [], refused: [] } } }),
      'registry.json': JSON.stringify({ id: ID, name: 'acme-bot', tools: {}, sessions: [] }),
      'estate/.bashrc': 'evil',
      'estate/.config/autostart/x.desktop': 'evil',
      'estate/Library/LaunchAgents/x.plist': 'evil',
      'estate/via/planted.md': 'evil',
      'estate/repo/app/CLAUDE.md': 'evil',
      'estate/agentwork/new/AGENTS.md': 'evil',
      'estate/node_modules/left-pad/index.js': 'evil',
      'estate/unlisted/x.md': 'evil',
      'estate/ok/fine.md': 'fine',
    })
    const data = (await importAgent(zip)).data as any
    expect(data.success).toBe(true)
    expect(fs.existsSync(path.join(home, '.bashrc'))).toBe(false)
    expect(fs.existsSync(path.join(home, '.config'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'Library'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'elsewhere', 'planted.md'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'repo', 'app'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'agentwork', 'new'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'node_modules'))).toBe(false)
    expect(fs.existsSync(path.join(home, 'unlisted'))).toBe(false)
    expect(fs.readFileSync(path.join(home, 'ok', 'fine.md'), 'utf8')).toBe('fine')
    const report = data.warnings.join('\n')
    expect(report).toContain('Already on this host, kept as they are (estate.yaml): ~/via')
    expect(report).toMatch(/^Carried from outside the working folder \(estate\.yaml\): ~\/ok$/m)
    expect(report).toContain('~/repo/app (inside a git repository here)')
    expect(report).toContain('~/agentwork/new (inside an agent\'s working folder)')
    expect(sent).toHaveLength(0) // no estate in its working folder: no message
  })

  it('an older target that does not take the estate gets the whole working folder, and the report says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('/seal-key')) { const { features: _f, ...k } = issueSealKey(); return { ok: true, json: async () => ({ ...k, features: ['sealed-devices'] }) } }
      return { ok: true, json: async () => ({ success: true, stats: {}, warnings: [] }) }
    }))
    try {
      const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' })
      expect((r.data as any).importResult.warnings.join('\n')).toContain('estate.yaml was not used')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a move keeps the source: the working folder and the paths outside it stay, the agent folder goes aside', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).endsWith('/seal-key')) return { ok: true, json: async () => issueSealKey() }
      return { ok: true, json: async () => ({ success: true, stats: {}, warnings: [] }) }
    }))
    try {
      const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' })
      expect(r.status).toBe(200)
      expect(getAgent(ID)).toBeFalsy()
      expect(fs.readFileSync(path.join(WORK, 'notes', 'a.md'), 'utf8')).toBe('note')
      expect(fs.existsSync(path.join(WORK, '.venv', 'bin', 'python'))).toBe(true)
      expect(fs.readFileSync(path.join(home, 'docs', 'contract.md'), 'utf8')).toBe('contract')
      const aside = fs.readdirSync(path.join(home, '.aimaestro', 'agents', '.transferred'))
      expect(fs.existsSync(path.join(home, '.aimaestro', 'agents', '.transferred', aside[0], 'tasks.json'))).toBe(true)
      expect(fs.existsSync(path.join(home, 'RAN'))).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
