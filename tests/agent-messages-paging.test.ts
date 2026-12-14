/**
 * GET /api/agents/:id/messages pages like GET /api/messages: limit + cursor, nextCursor and hasMore, bounded without
 * paging params, limit=0 for everything. Pages joined by their cursors give every message exactly once, newest first,
 * also when many messages share one timestamp.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

let home: string
let homeSpy: ReturnType<typeof vi.spyOn>
const A = '11111111-2222-4333-8444-555555555555'
const N = 230
type Rec = { id: string; ts: string; box: 'inbox' | 'sent' }
const recs: Rec[] = []

function write(r: Rec) {
  const dir = path.join(home, '.agent-messaging', 'agents', A, 'messages', r.box, 'peer_host')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${r.id}.json`), JSON.stringify({
    envelope: { id: r.id, from: r.box === 'inbox' ? 'peer@host.aimaestro.local' : 'alpha@host.aimaestro.local',
      to: r.box === 'inbox' ? 'alpha@host.aimaestro.local' : 'peer@host.aimaestro.local', subject: `s ${r.id}`, priority: 'normal', timestamp: r.ts },
    payload: { type: 'notification', message: `body ${r.id}` },
    metadata: { status: 'read' },
  }))
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-msg-paging-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
  fs.mkdirSync(path.join(home, '.aimaestro', 'agents'), { recursive: true })
  fs.writeFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: A, name: 'alpha', owner: 'test' }]))
  recs.length = 0
  for (let i = 0; i < N; i++) {
    // every 4 messages share one minute, so page edges fall inside same-timestamp runs
    const ts = new Date(Date.UTC(2026, 9, 1) + Math.floor((i * 7 % N) / 4) * 60_000).toISOString()
    for (const box of ['inbox', 'sent'] as const) {
      const r = { id: `msg_${1790000000 + i}_${box}${i.toString(16).padStart(6, '0')}`, ts, box }
      recs.push(r); write(r)
    }
  }
  vi.resetModules()
})
afterEach(() => { homeSpy.mockRestore(); fs.rmSync(home, { recursive: true, force: true }) })

const ids = (box: string) => recs.filter(r => r.box === box).map(r => r.id.replace(/_/g, '-'))

describe('GET /api/agents/:id/messages paging', () => {
  it('pages joined by their cursors are every message exactly once, newest first (inbox and sent)', async () => {
    const { listMessages } = await import('@/services/agents-messaging-service')
    for (const box of ['inbox', 'sent']) {
      const all = (await listMessages(A, { box, limit: '0' })).data
      expect(all.messages.length).toBe(N)
      expect(all).toMatchObject({ hasMore: false, nextCursor: null })
      expect([...all.messages.map((m: any) => m.id)].sort()).toEqual(ids(box).sort())
      const times = all.messages.map((m: any) => Date.parse(m.timestamp))
      expect(times).toEqual([...times].sort((a, b) => b - a))

      const seen: string[] = []
      let cursor: string | null = null
      do {
        const page: any = (await listMessages(A, { box, limit: '7', cursor })).data
        expect(page.messages.length).toBeLessThanOrEqual(7)
        seen.push(...page.messages.map((m: any) => m.id))
        cursor = page.nextCursor
        expect(page.hasMore).toBe(cursor !== null)
      } while (cursor)
      expect(seen).toEqual(all.messages.map((m: any) => m.id))
    }
  })

  it('without paging params the list is bounded, and limit is capped', async () => {
    const { listMessages } = await import('@/services/agents-messaging-service')
    const first = (await listMessages(A, {})).data
    expect(first.messages.length).toBe(50)
    expect(first.hasMore).toBe(true)
    expect(typeof first.nextCursor).toBe('string')
    expect((await listMessages(A, { box: 'sent', limit: '5000' })).data.messages.length).toBe(200)
    expect((await listMessages(A, { limit: 'abc' })).data.messages.length).toBe(50)
    expect((await listMessages(A, { limit: '0abc' })).data.messages.length).toBe(50)
    expect((await listMessages(A, { limit: '-3' })).data.messages.length).toBe(50)
    expect((await listMessages(A, { box: 'stats' })).data.stats).toBeDefined()
  })

  it('a file gone between indexing and reading does not end the paging', async () => {
    const { listMessages } = await import('@/services/agents-messaging-service')
    await listMessages(A, { limit: '0' }) // warm index
    const real = fs.promises.readFile
    let failed = 0
    vi.spyOn(fs.promises, 'readFile').mockImplementation((async (...a: any[]) => {
      if (String(a[0]).endsWith('.json') && failed++ === 0) throw new Error('ENOENT')
      return (real as any)(...a)
    }) as any)
    const page = (await listMessages(A, { limit: '5' })).data
    expect(page.messages.length).toBe(4)
    expect(page.hasMore).toBe(true)
    expect(typeof page.nextCursor).toBe('string')
    vi.restoreAllMocks()
  })
})
