/** B046: a device key goes where its agent goes, and nowhere else. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import yauzl from 'yauzl'

const { home } = vi.hoisted(() => {
  // the services read os.homedir() and os.tmpdir() when they load or run
  const fs = require('fs'), path = require('path')
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'device-keys-'))
  process.env.HOME = home
  process.env.TMPDIR = path.join(home, 'tmp')
  fs.mkdirSync(process.env.TMPDIR)
  return { home: home as string }
})

import { getSelfHostId, clearHostsCache } from '@/lib/hosts-config'
import { issueSealKey } from '@/lib/transfer-seal'
import { deleteAgent } from '@/lib/agent-registry'
import { exportAgentZip, importAgent, transferAgent, removeExport } from '@/services/agents-transfer-service'

const root = path.join(home, '.aimaestro')
const agents = path.join(root, 'agents')
const ID = '11111111-1111-4111-8111-111111111111'
const devices = (...p: string[]) => path.join(agents, ID, 'devices', ...p)
const KEY = JSON.stringify({ key: 'pub', secret: 'the-device-secret' })
const agent = () => ({ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' })
function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
function host(withAgent: boolean) {
  fs.rmSync(root, { recursive: true, force: true })
  write(path.join(agents, 'registry.json'), JSON.stringify(withAgent ? [agent()] : []))
  write(path.join(root, 'hosts.json'), JSON.stringify({ hosts: [{ id: 'other', name: 'other', url: 'http://other:23000', enabled: true }] }))
  clearHostsCache()
}
const exported = async (opts = {}) => {
  const { filePath } = (await exportAgentZip(ID, opts)).data as { filePath: string }
  const zip = fs.readFileSync(filePath)
  removeExport(filePath)
  return zip
}
const imported = async (zip: Buffer, options = {}) => (await importAgent(zip, options)).data as any

beforeEach(() => {
  host(true)
  write(devices('identity.json'), KEY)
  write(devices('state.json'), '{"version":1,"devices":[]}')
  write(devices('snapshots', 'a.jpg'), 'picture')
})
afterEach(() => {
  vi.unstubAllGlobals()
  // whatever happened, no key is left in a temp folder
  expect(fs.readdirSync(path.join(home, 'tmp'))).toEqual([])
})

describe('a device key', () => {
  it('is not in an export nobody asked it for, and the import says so', async () => {
    const zip = await exported()
    host(false)
    const r = await imported(zip)
    expect(r.success).toBe(true)
    expect(fs.existsSync(devices())).toBe(false)
    expect(r.warnings.join()).toContain('made without them')
  })

  it('in clear (a plain export) is refused unless allowUnsealedKey is set for the import', async () => {
    const zip = await exported({ devices: true })
    host(false)
    const r = await importAgent(zip)
    expect([r.status, (r.data as any).error]).toEqual([400, 'unsealed_key_refused'])
    expect(fs.existsSync(devices())).toBe(false)
    expect((await importAgent(zip, { allowUnsealedKey: 'true' } as any)).status).toBe(400)
  })

  it('in a move travels only inside the sealed box, and comes back the same', async () => {
    const zip = await exported({ devices: true, sealTo: issueSealKey() })
    const names = await new Promise<string[]>((resolve, reject) => yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) => {
      if (err || !z) return reject(err)
      const out: string[] = []
      z.on('entry', e => { out.push(e.fileName); z.readEntry() }).on('end', () => resolve(out))
      z.readEntry()
    }))
    expect(names).toContain('amp/sealed.json')
    expect(names).toContain('devices/state.json')
    expect(names).not.toContain('devices/identity.json')
    host(false)
    const r = await imported(zip)
    expect(r.stats.devicesImported).toBe(true)
    expect(fs.readFileSync(devices('identity.json'), 'utf8')).toBe(KEY)
    expect(fs.existsSync(devices('state.json')) && fs.existsSync(devices('snapshots', 'a.jpg'))).toBe(true)
  })

  it('asked for, comes back the same and private, with the list and the pictures', async () => {
    const zip = await exported({ devices: true })
    host(false)
    const r = await imported(zip, { allowUnsealedKey: true })
    expect(r.stats.devicesImported).toBe(true)
    expect(fs.readFileSync(devices('identity.json'), 'utf8')).toBe(KEY)
    expect(fs.statSync(devices('identity.json')).mode & 0o777).toBe(0o600)
    expect(fs.existsSync(devices('state.json')) && fs.existsSync(devices('snapshots', 'a.jpg'))).toBe(true)
  })

  it('never replaces the one this host has', async () => {
    const zip = await exported({ devices: true })
    write(devices('identity.json'), '{"key":"here","secret":"mine"}')
    const r = await imported(zip, { overwrite: true, allowUnsealedKey: true })
    expect(r.stats.devicesImported).toBeUndefined()
    expect(fs.readFileSync(devices('identity.json'), 'utf8')).toContain('mine')
  })

  it('does not go to a copy with a new id, or to a broken import', async () => {
    const zip = await exported({ devices: true })
    write(devices('identity.json'), '{}')
    const broken = await exported({ devices: true })
    host(false)
    const copy = await imported(zip, { newId: true })
    expect(fs.existsSync(path.join(agents, copy.agent.id, 'devices'))).toBe(false)
    host(false)
    const r = await imported(broken, { allowUnsealedKey: true })
    expect(r.success).toBe(true)
    expect(r.warnings.join()).toContain('not a device key')
    expect(fs.existsSync(devices('identity.json'))).toBe(false)
  })

  it('an import refused because the name exists leaves nothing behind', async () => {
    expect((await importAgent(await exported({ devices: true }))).status).toBe(409)
  })

  it('is not in the backup of a deleted agent; its list and pictures are', () => {
    expect(deleteAgent(ID, true, { keepSessions: true })).toBe(true)
    const all = (fs.readdirSync(root, { recursive: true, withFileTypes: true }) as fs.Dirent[])
      .filter(d => d.isFile()).map(d => path.join(d.parentPath, d.name))
    expect(all.filter(f => fs.readFileSync(f, 'utf8').includes('the-device-secret'))).toEqual([])
    expect(all.some(f => f.endsWith(path.join('devices', 'state.json')))).toBe(true)
    expect(all.some(f => f.endsWith('a.jpg'))).toBe(true)
  })

  it('a move to an older target, which cannot take the device key sealed, fails before the export', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url))
      const { features: _f, ...old } = issueSealKey()
      return { ok: true, json: async () => old }
    }))
    const r = await transferAgent(ID, { targetHostId: 'other', mode: 'move' } as any)
    expect(r.status).toBe(500)
    expect(JSON.stringify(r.data)).toContain('Update it first')
    expect(urls).toEqual(['http://other:23000/api/agents/import/seal-key'])
    expect(fs.readFileSync(devices('identity.json'), 'utf8')).toBe(KEY)
  })

  it.each([[true, false], [false, true]])('a move asks for it; when the other host took it (%s) the key leaves this one', async (took, stays) => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url))
      if (String(url).endsWith('/seal-key')) return { ok: true, json: async () => issueSealKey() }
      return { ok: true, json: async () => ({ success: true, stats: { devicesImported: took } }) }
    }))
    const r = await transferAgent(ID, { targetHostId: 'other', mode: 'move' } as any)
    expect(r.status).toBe(200)
    expect(urls).toEqual(['http://other:23000/api/agents/import/seal-key', 'http://other:23000/api/agents/import'])
    expect(fs.existsSync(devices('identity.json'))).toBe(stays)
    expect(!!(r.data as any).warning).toBe(stays)
  })
})
