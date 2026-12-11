/** Answers of the system and memory routes that said something untrue. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ ended: 0, fail: false, runs: [] as string[] }))
vi.mock('@/lib/agent', () => ({
  isKnownAgentId: () => true,
  agentRegistry: { getAgent: async () => ({ getDatabase: async () => ({ run: async (q: string) => { h.runs.push(q); return { rows: [] } } }), getSubconscious: () => ({}) }) },
}))
vi.mock('pg', () => ({ Pool: class { async end() { h.ended++ } } }))
vi.mock('@/lib/rag/pg-introspector', () => ({ introspectDatabase: async () => { if (h.fail) throw new Error('no database'); return { database: 'd', schemas: [] } } }))
vi.mock('@/lib/hosts-config', () => ({ getHosts: () => [], isSelf: () => true, getSelfHost: () => null, getSelfHostId: () => 'test-host' }))
vi.mock('@/lib/hosts-config-server.mjs', () => ({ getHosts: () => [], isSelf: () => true, getSelfHostId: () => 'test-host' }))
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>()
  const execFile: any = (_f: string, _a: string[], _o: unknown, cb: (e: null, out: string, err: string) => void) => cb(null, '', '')
  return { ...actual, execFile, default: { ...actual, execFile } }
})

import { indexDbSchema } from '@/services/agents-graph-service'
import { deleteLongTermMemory, initializeTracking } from '@/services/agents-memory-service'
import { triggerSubconsciousAction } from '@/services/agents-subconscious-service'
import { getPtyDebugInfo } from '@/services/config-service'

beforeEach(() => { for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {}) })
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('system and memory routes', () => {
  it('graph/db closes its Postgres pool, also when reading the database fails', async () => {
    h.ended = 0
    await indexDbSchema('a1', { connectionString: 'postgres://db.test/x', clear: false })
    expect(h.ended).toBe(1)
    h.fail = true
    expect((await indexDbSchema('a1', { connectionString: 'postgres://db.test/x' })).status).toBe(500)
    expect(h.ended).toBe(2)
  })

  it('subconscious index does not claim to have started anything', async () => {
    const r = await triggerSubconsciousAction('a1', 'index')
    expect(r.data).toMatchObject({ success: false, action: 'index', message: expect.stringContaining('Nothing was started') })
  })

  it('deleting a memory without an id names the parameter', async () => {
    expect((await deleteLongTermMemory('a1', '')).data).toMatchObject({ error: 'missing_field', message: 'id is required' })
  })

  it('tracking sample data names no real home folder', async () => {
    h.runs = []
    await initializeTracking('a1', { addSampleData: true })
    const all = h.runs.join('\n')
    expect(all).toContain('~/projects/example-project')
    expect(all).not.toMatch(/\/(Users|home)\//)
  })

  it('debug/pty asks the port this server runs on', async () => {
    vi.stubEnv('PORT', '24567')
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ activeSessions: 3, sessions: [] })))
    vi.stubGlobal('fetch', fetchMock)
    await getPtyDebugInfo()
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:24567/api/internal/pty-sessions')
  })
})
