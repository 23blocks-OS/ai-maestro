/** B050: an agent's canvas pages travel with its export, and an import writes only inside the canvas folder. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import archiver from 'archiver'

const { home } = vi.hoisted(() => {
  // the services read os.homedir() when they load
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-travels-'))
  process.env.HOME = home
  return { home: home as string }
})

import { getSelfHostId } from '@/lib/hosts-config'
import { exportAgentZip, importAgent, removeExport } from '@/services/agents-transfer-service'

const agents = path.join(home, '.aimaestro', 'agents')
const canvas = (id: string, ...p: string[]) => path.join(agents, id, 'canvas', ...p)
const ID = '11111111-1111-4111-8111-111111111111'
const agent = () => ({ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' })

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
/** A clean host, with or without the agent on it. */
function host(withAgent: boolean) {
  fs.rmSync(agents, { recursive: true, force: true })
  write(path.join(agents, 'registry.json'), JSON.stringify(withAgent ? [agent()] : []))
}
const pages = (id: string) => (fs.readdirSync(canvas(id), { recursive: true, withFileTypes: true }) as fs.Dirent[])
  .filter(d => d.isFile()).map(d => path.relative(canvas(id), path.join(d.parentPath, d.name))).sort()

async function exported(): Promise<Buffer> {
  const r = await exportAgentZip(ID)
  expect(r.status).toBe(200)
  const { filePath } = r.data as { filePath: string }
  const zip = fs.readFileSync(filePath)
  removeExport(filePath)
  return zip
}
async function craft(fill: (a: archiver.Archiver) => void): Promise<Buffer> {
  const a = archiver('zip')
  const chunks: Buffer[] = []
  a.on('data', c => chunks.push(c))
  a.append(JSON.stringify({ version: '1.2.0', contents: {} }), { name: 'manifest.json' })
  a.append(JSON.stringify(agent()), { name: 'registry.json' })
  fill(a)
  const end = new Promise(r => a.on('end', r))
  await a.finalize()
  await end
  return Buffer.concat(chunks)
}
const imported = async (zip: Buffer, options = {}) => (await importAgent(zip, options)).data as { success: boolean; agent: { id: string }; warnings: string[] }

describe('canvas pages travel with the agent', () => {
  beforeEach(() => {
    host(true)
    write(canvas(ID, 'report.html'), '<p>report</p>')
    write(canvas(ID, 'weekly', 'deep', 'sales.a2ui.json'), '[]')
    write(canvas(ID, 'weekly', 'interactions', 'mine.html'), 'a page, not a click')
    write(canvas(ID, 'interactions', 'click.json'), '{}')
    write(path.join(home, 'secret.html'), 'secret')
    fs.symlinkSync(path.join(home, 'secret.html'), canvas(ID, 'link.html'))
  })
  const PAGES = ['report.html', 'weekly/deep/sales.a2ui.json', 'weekly/interactions/mine.html']

  it('export then import gives the same pages: nested folders, no interactions, no symlinks', async () => {
    const zip = await exported()
    host(false)
    const r = await imported(zip)
    expect(r.success).toBe(true)
    expect(pages(r.agent.id)).toEqual(PAGES)
    expect(fs.readFileSync(canvas(r.agent.id, 'report.html'), 'utf8')).toBe('<p>report</p>')
  })

  it('overwrite replaces a page that exists and keeps the others', async () => {
    const zip = await exported()
    write(canvas(ID, 'report.html'), 'newer here')
    write(canvas(ID, 'only-here.html'), 'kept')
    const same = await imported(zip, { overwrite: true })
    expect(fs.readFileSync(canvas(same.agent.id, 'report.html'), 'utf8')).toBe('<p>report</p>')
    expect(fs.readFileSync(canvas(same.agent.id, 'only-here.html'), 'utf8')).toBe('kept')

    const fresh = await imported(zip, { overwrite: true, newId: true }) // the agent gets another id, so another folder
    expect(fresh.agent.id).not.toBe(ID)
    expect(pages(fresh.agent.id)).toEqual(['only-here.html', ...PAGES])
  })

  it('an export made before canvas pages travelled still imports', async () => {
    host(false)
    const r = await imported(await craft(() => {}))
    expect(r.success).toBe(true)
    expect(fs.existsSync(canvas(r.agent.id))).toBe(false)
  })
})

describe('a crafted export', () => {
  beforeEach(() => host(false))

  it('with a path that climbs out writes nothing', async () => {
    const zip = await craft(a => { a.append('x', { name: 'canvas/AA/evil.html' }) })
    const bad = Buffer.from(zip.toString('latin1').replaceAll('canvas/AA/', 'canvas/../'), 'latin1')
    const r = await imported(bad)
    expect(r.success).toBe(false)
    expect(fs.readFileSync(path.join(agents, 'registry.json'), 'utf8')).toBe('[]')
    expect(fs.existsSync(path.join(agents, ID))).toBe(false)
  })

  it('with a symlink or old interactions imports neither', async () => {
    const r = await imported(await craft(a => {
      a.symlink('canvas/link.html', '/etc/hosts')
      a.append('{}', { name: 'canvas/interactions/click.json' })
      a.append('ok', { name: 'canvas/ok.html' })
    }))
    expect(pages(r.agent.id)).toEqual(['ok.html'])
  })

  it('does not write through a symlink already in the canvas folder', async () => {
    const outside = fs.mkdtempSync(path.join(home, 'outside-'))
    fs.mkdirSync(canvas(ID), { recursive: true })
    fs.symlinkSync(outside, canvas(ID, 'sub'))
    const r = await imported(await craft(a => { a.append('x', { name: 'canvas/sub/deep/page.html' }) }))
    expect(fs.readdirSync(outside)).toEqual([])
    expect(r.warnings.join()).toContain('sub/deep/page.html')
  })
})
