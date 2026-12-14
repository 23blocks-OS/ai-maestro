/**
 * The inbox listing pages from the per-file facts cache: the full list keeps its order (newest first), statuses and
 * filters, and pages joined by their cursors (the API) give exactly the full list, even when a message arrives in between.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

let home: string
let homeSpy: ReturnType<typeof vi.spyOn>
const A = '11111111-2222-4333-8444-555555555555'
const N = 300

type Rec = { id: string; ts: string; status: string; priority: string; from: string }
const recs: Rec[] = []

function write(r: Rec) {
  const dir = path.join(home, '.agent-messaging', 'agents', A, 'messages', 'inbox', `${r.from}_host`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${r.id}.json`), JSON.stringify({
    envelope: { id: r.id, from: `${r.from}@host.aimaestro.local`, to: 'alpha@host.aimaestro.local', subject: `s ${r.id}`, priority: r.priority, timestamp: r.ts },
    payload: { type: 'notification', message: `body ${r.id}` },
    metadata: { status: r.status },
  }))
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-paging-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
  fs.mkdirSync(path.join(home, '.aimaestro', 'agents'), { recursive: true })
  fs.writeFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: A, name: 'alpha', owner: 'test' }]))
  recs.length = 0
  for (let i = 0; i < N; i++) {
    // times scattered across folders, so directory order is not time order
    const r = { id: `msg_${1790000000 + i}_${i.toString(16).padStart(8, '0')}`, ts: new Date(Date.UTC(2026, 9, 1) + (i * 7 % N) * 60_000).toISOString(),
      status: i % 3 ? 'read' : 'unread', priority: ['normal', 'high', 'low', 'urgent'][i % 4], from: `agent-${i % 9}` }
    recs.push(r); write(r)
  }
  vi.resetModules()
})
afterEach(() => { homeSpy.mockRestore(); fs.rmSync(home, { recursive: true, force: true }) })

const norm = (id: string) => id.replace(/_/g, '-')
const expected = (keep: (r: Rec) => boolean = () => true) =>
  recs.filter(keep).sort((a, b) => b.ts.localeCompare(a.ts)).map(r => ({ id: norm(r.id), status: r.status }))

describe('inbox paging', () => {
  it('lists every message newest first with its status, and filters as before', async () => {
    const q = await import('@/lib/messageQueue')
    const all = await q.listInboxMessages(A)
    expect(all.map(m => ({ id: m.id, status: m.status }))).toEqual(expected())
    expect((await q.listInboxMessages(A, { limit: 25 })).map(m => m.id)).toEqual(expected().slice(0, 25).map(m => m.id))
    const unread = await q.listInboxMessages(A, { status: 'unread', priority: 'urgent', from: 'agent-3' })
    expect(unread.map(m => m.id)).toEqual(expected(r => r.status === 'unread' && r.priority === 'urgent' && r.from === 'agent-3').map(m => m.id))
    expect(all[0]).toMatchObject({ from: expect.stringMatching(/^agent-/), subject: expect.any(String), preview: expect.stringMatching(/^body /) })
  })

  it('pages joined by their cursors are the full list, and a new arrival does not shift them', async () => {
    const { getMessages } = await import('@/services/messages-service')
    for (const status of [null, 'unread']) {
      const ids: string[] = []
      let cursor: string | null = null
      let pages = 0
      do {
        const page: any = (await getMessages({ agent: A, box: 'inbox', limit: '40', status, cursor })).data
        ids.push(...page.messages.map((m: any) => m.id))
        if (pages === 0) write({ id: 'msg_1799999999_ffffffff', ts: '2027-01-01T00:00:00.000Z', status: 'unread', priority: 'normal', from: 'agent-0' })
        cursor = page.nextCursor
        expect(page.hasMore).toBe(cursor !== null)
        pages++
      } while (cursor)
      expect(pages).toBe(Math.ceil(ids.length / 40))
      expect(ids).toEqual(expected(r => !status || r.status === status).map(m => m.id))
      fs.rmSync(path.join(home, '.agent-messaging', 'agents', A, 'messages', 'inbox', 'agent-0_host', 'msg_1799999999_ffffffff.json'))
    }
  })

  it('the API returns a page with its cursor, and the next page from that cursor', async () => {
    const { getMessages } = await import('@/services/messages-service')
    const first = await getMessages({ agent: A, box: 'inbox', limit: '10' })
    expect(first.data.messages.map((m: any) => m.id)).toEqual(expected().slice(0, 10).map(m => m.id))
    expect(first.data).toMatchObject({ hasMore: true, limit: 10 })
    const second = await getMessages({ agent: A, box: 'inbox', limit: '10', cursor: first.data.nextCursor })
    expect(second.data.messages.map((m: any) => m.id)).toEqual(expected().slice(10, 20).map(m => m.id))
    const damaged = await getMessages({ agent: A, box: 'inbox', limit: '10', cursor: 'abc_x' })
    expect(damaged.data.messages.map((m: any) => m.id)).toEqual(expected().slice(0, 10).map(m => m.id))
    const unbounded = await getMessages({ agent: A, box: 'inbox' })
    expect(unbounded.data.messages.length).toBe(25) // no paging asked: still a bounded page
    // a nonsense or negative limit is the default page, not everything; 0 is everything; no max (Load more grows the limit)
    for (const limit of ['abc', '0abc', '-3']) expect((await getMessages({ agent: A, box: 'inbox', limit })).data.messages.length).toBe(25)
    expect((await getMessages({ agent: A, box: 'inbox', limit: '0' })).data.messages.length).toBe(N)
    expect((await getMessages({ agent: A, box: 'inbox', limit: '99999' })).data.messages.length).toBe(N)
  })

  it('a file gone between indexing and reading does not end the paging', async () => {
    const { getMessages } = await import('@/services/messages-service')
    const all = expected().map(m => m.id)
    await getMessages({ agent: A, box: 'inbox', limit: '0' }) // warm the index, so only page reads go to readFile
    const real = fs.promises.readFile
    let failed = 0
    // the first page's read loses one file (moved or deleted by another process after the index saw it)
    const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation((async (...a: any[]) => {
      if (String(a[0]).endsWith('.json') && String(a[0]).includes('/inbox/') && failed++ === 0) throw new Error('ENOENT')
      return (real as any)(...a)
    }) as any)
    const ids: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const page: any = (await getMessages({ agent: A, box: 'inbox', limit: '40', cursor })).data
      if (pages === 0) {
        expect(page.messages.length).toBe(39)
        expect(page.hasMore).toBe(true)
      }
      ids.push(...page.messages.map((m: any) => m.id))
      cursor = page.nextCursor
      pages++
    } while (cursor)
    spy.mockRestore()
    expect(failed).toBeGreaterThan(0)
    expect(ids.length).toBe(N - 1)
    expect(new Set(ids).size).toBe(ids.length)
    expect(all.filter(id => !ids.includes(id)).length).toBe(1)
    expect(ids).toEqual(all.filter(id => ids.includes(id)))
  })
})
