import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

// server.mjs and the Next bundle each load their own copy of lib/hosts-config.ts
describe('two copies of hosts-config in one process', () => {
  let home: string
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hosts-copies-'))
    fs.mkdirSync(path.join(home, '.aimaestro'))
    vi.stubEnv('HOME', home); vi.stubEnv('AIMAESTRO_HOSTS', '')
    vi.spyOn(os, 'homedir').mockReturnValue(home)
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetModules(); fs.rmSync(home, { recursive: true, force: true }) })

  it('a change saved through one is read by the other', async () => {
    const write = (token?: string) => fs.writeFileSync(path.join(home, '.aimaestro', 'hosts.json'),
      JSON.stringify({ hosts: [{ id: 'acme', name: 'acme', url: 'http://10.9.9.9:23000', enabled: true, token }] }))
    write()
    vi.resetModules(); const server = await import('@/lib/hosts-config')
    vi.resetModules(); const next = await import('@/lib/hosts-config')
    expect(server).not.toBe(next)
    expect(server.getHostById('acme')?.token).toBeUndefined()
    write('new-token')
    next.clearHostsCache()
    expect(server.getHostById('acme')?.token).toBe('new-token')
  })
})
