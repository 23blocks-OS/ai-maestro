/**
 * GET /api/hosts status: a peer whose live mesh connection is up is online. Hosts stay in sync through the mesh now,
 * which never sets lastSyncSuccess, so every live peer aged into "offline" (2026-12-02).
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  const { promisify: p } = await import('util')
  const execFile: any = (_f: string, _a: string[], _o: unknown, cb: (e: Error | null, so: string, se: string) => void) => { cb(new Error('not here'), '', ''); return { stdin: { end() {} } } }
  execFile[p.custom] = () => Promise.reject(new Error('not here'))
  return { ...actual, execFile, default: { ...actual, execFile } }
})
const day = new Date(Date.now() - 24 * 3600_000).toISOString()
vi.mock('@/lib/hosts-config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/hosts-config')>()
  const hosts = [
    { id: 'self', name: 'self', url: 'http://a:23000', isSelf: true },
    { id: 'live', name: 'live', url: 'http://b:23000', lastSyncSuccess: day },
    { id: 'gone', name: 'gone', url: 'http://c:23000', lastSyncSuccess: day },
    { id: 'recent', name: 'recent', url: 'http://d:23000', lastSyncSuccess: new Date().toISOString() },
    { id: 'never', name: 'never', url: 'http://e:23000' },
  ]
  return { ...actual, getHosts: () => hosts, isSelf: (id: string) => id === 'self', loadAllHostsRaw: () => hosts }
})

const { peerAgents } = await import('@/services/shared-state')
const { listHosts } = await import('@/services/hosts-service')

describe('host status', () => {
  it('is online for a live mesh peer, whatever its last one-off sync says', async () => {
    peerAgents.set('live', { connected: true, items: {} } as any)
    peerAgents.set('gone', { connected: false, items: {} } as any)
    const hosts = (await listHosts()).data!.hosts
    expect(Object.fromEntries(hosts.map((h: any) => [h.id, h.status]))).toMatchObject({ self: 'online', live: 'online', gone: 'offline', recent: 'online', never: 'unknown' })
  })
})
