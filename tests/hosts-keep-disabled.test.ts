// A write to hosts.json keeps every host in it, disabled ones too (Leonidas left two hosts' lists this way)
import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const home = vi.hoisted(() => {
  const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'hosts-keep-'))
  process.env.HOME = dir
  return dir
})

describe('hosts.json writes', () => {
  it('adding, updating and deleting a host leaves a disabled host in the file', async () => {
    const file = path.join(home, '.aimaestro', 'hosts.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const self = os.hostname().toLowerCase().replace(/\.local$/, '')
    fs.writeFileSync(file, JSON.stringify({ hosts: [
      { id: self, name: 'Here', url: 'http://127.0.0.1:23000', enabled: true },
      { id: 'leonidas', name: 'Leonidas', url: 'http://100.91.186.114:23000', enabled: false },
    ] }))
    const cfg = await import('@/lib/hosts-config')
    const ids = () => JSON.parse(fs.readFileSync(file, 'utf8')).hosts.map((h: any) => h.id)
    expect(cfg.addHost({ id: 'acme', name: 'Acme', url: 'http://100.1.2.3:23000', enabled: true } as any).success).toBe(true)
    expect(ids()).toContain('leonidas')
    expect(cfg.updateHost('acme', { name: 'Acme 2' }).success).toBe(true)
    expect(ids()).toContain('leonidas')
    expect(cfg.deleteHost('acme').success).toBe(true)
    expect(ids()).toContain('leonidas')
    expect(ids()).not.toContain('acme')
  })
})
