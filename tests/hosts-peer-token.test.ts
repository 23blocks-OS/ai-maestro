// A peer's access token (F058) set from Settings → Hosts: saved in hosts.json, never answered back, sent on health checks
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const home = vi.hoisted(() => {
  const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'hosts-token-'))
  process.env.HOME = dir
  return dir
})

const file = path.join(home, '.aimaestro', 'hosts.json')
const saved = (id: string) => JSON.parse(fs.readFileSync(file, 'utf8')).hosts.find((h: any) => h.id === id)

fs.mkdirSync(path.dirname(file), { recursive: true })
fs.writeFileSync(file, JSON.stringify({ hosts: [
  { id: os.hostname().toLowerCase().replace(/\.local$/, ''), name: 'Here', url: 'http://127.0.0.1:23000', enabled: true },
  { id: 'acme', name: 'Acme', url: 'https://maestro.acme.test', type: 'remote', enabled: true },
  { id: 'lan', name: 'Lan', url: 'http://192.168.1.30:23000', type: 'remote', enabled: true },
] }))

afterEach(() => { vi.unstubAllGlobals() })

describe('a peer access token from the settings', () => {
  it('is saved, answered only as hasToken, kept when absent, removed with an empty string', async () => {
    const { updateExistingHost } = await import('@/services/hosts-service')
    const set = await updateExistingHost('acme', { token: 'abc123-SECRET', hasToken: false } as any)
    expect(set.status).toBe(200)
    expect(JSON.stringify(set.data)).not.toContain('abc123-SECRET')
    expect((set.data as any).host.hasToken).toBe(true)
    expect(saved('acme').token).toBe('abc123-SECRET')
    expect(saved('acme')).not.toHaveProperty('hasToken')

    await updateExistingHost('acme', { name: 'Acme 2' })
    expect(saved('acme').token).toBe('abc123-SECRET')

    const removed = await updateExistingHost('acme', { token: '' })
    expect((removed.data as any).host.hasToken).toBe(false)
    expect(saved('acme')).not.toHaveProperty('token')
  })

  it('refuses a token with spaces, control characters or no length limit', async () => {
    const { updateExistingHost } = await import('@/services/hosts-service')
    for (const token of ['has space', 'line\nbreak', 'x'.repeat(513), 42]) {
      expect((await updateExistingHost('acme', { token } as any)).status).toBe(400)
    }
    expect(saved('acme')).not.toHaveProperty('token')
  })

  it('health checks send the saved token, and a 401 says the host needs one', async () => {
    const { updateExistingHost, checkRemoteHealth } = await import('@/services/hosts-service')
    await updateExistingHost('acme', { token: 'tok-1' })
    const seen: (string | null)[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
      seen.push(init?.headers?.Authorization ?? null)
      return new Response('{}', { status: 401 })
    }))
    const r = await checkRemoteHealth('https://maestro.acme.test')
    expect(seen[0]).toBe('Bearer tok-1')
    expect(r.data).toMatchObject({ success: true, needsToken: true })
  })

  it('refuses a token for an address where it would travel in the clear, and a URL change that would expose a saved one', async () => {
    const { updateExistingHost } = await import('@/services/hosts-service')
    const r = await updateExistingHost('lan', { token: 'tok-2' })
    expect(r.status).toBe(400)
    expect(JSON.stringify(r)).toContain('travel in the clear')
    expect(saved('lan')).not.toHaveProperty('token')
    expect((await updateExistingHost('lan', { url: 'http://100.70.0.30:23000', token: 'tok-2' })).status).toBe(200)
    expect(saved('lan').token).toBe('tok-2')
    expect((await updateExistingHost('lan', { url: 'http://192.168.1.30:23000' })).status).toBe(400)
    expect(saved('lan').url).toBe('http://100.70.0.30:23000')
    expect((await updateExistingHost('lan', { url: 'http://192.168.1.30:23000', token: '' })).status).toBe(200)
  })

  it('a 401 from a plain-HTTP LAN address says it needs https, and the token is not sent there', async () => {
    const { checkRemoteHealth } = await import('@/services/hosts-service')
    const seen: (string | null)[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
      seen.push(init?.headers?.Authorization ?? null)
      return new Response('{}', { status: 401 })
    }))
    const r = await checkRemoteHealth('http://192.168.1.30:23000')
    expect(seen[0]).toBeNull()
    expect(r.data).toMatchObject({ success: true, needsToken: true, needsHttps: true })
  })
})

