/**
 * GET /api/messages/meeting filters by the meeting's subject and `since` from the facts cache: the result is the one the
 * old full read gave (every message of every participant, filtered afterwards), and a warm poll reads only the meeting's
 * files newer than `since`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

let home: string
let homeSpy: ReturnType<typeof vi.spyOn>
const AGENTS = [
  { id: '11111111-2222-4333-8444-000000000001', name: 'alpha' },
  { id: '11111111-2222-4333-8444-000000000002', name: 'beta' },
  { id: '11111111-2222-4333-8444-000000000003', name: 'gamma' },
]
const MT = 'mt-1'
const files: Array<{ file: string; ts: string; meeting: boolean }> = []

function put(owner: string, box: 'inbox' | 'sent', peer: string, id: string, from: string, to: string, subject: string, ts: string) {
  const dir = path.join(home, '.agent-messaging', 'agents', owner, 'messages', box, `${peer}_host`)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${id}.json`)
  fs.writeFileSync(file, JSON.stringify({
    envelope: { id, from: `${from}@host.aimaestro.local`, to: `${to}@host.aimaestro.local`, subject, priority: 'normal', timestamp: ts },
    payload: { type: 'notification', message: `body ${id} ${'x'.repeat(150)}` },
    metadata: { status: 'read' },
  }))
  files.push({ file, ts, meeting: subject.startsWith(`[MEETING:${MT}]`) })
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'meeting-since-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
  fs.mkdirSync(path.join(home, '.aimaestro', 'agents'), { recursive: true })
  fs.writeFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify(AGENTS.map(a => ({ ...a, owner: 'test' }))))
  files.length = 0
  for (let i = 0; i < 120; i++) {
    const from = AGENTS[i % 3], to = AGENTS[(i + 1) % 3]
    // the meeting, another meeting, and plain mail, interleaved in time; pairs share a second
    const subject = [`[MEETING:${MT}] round ${i}`, `[MEETING:mt-2] other ${i}`, `hello ${i}`][i % 3 === 0 ? 0 : i % 5 === 0 ? 1 : i % 2 ? 0 : 2]
    const ts = new Date(Date.UTC(2026, 9, 1) + Math.floor(i / 2) * 60_000).toISOString()
    const id = `msg_${1790000000 + i}_${i.toString(16).padStart(8, '0')}`
    put(from.id, 'sent', to.name, id, from.name, to.name, subject, ts)
    put(to.id, 'inbox', from.name, id, from.name, to.name, subject, ts) // the same message in both mailboxes
  }
  vi.resetModules()
})
afterEach(() => { vi.restoreAllMocks(); homeSpy.mockRestore(); fs.rmSync(home, { recursive: true, force: true }) })

/** The result as the old code computed it: every inbox and sent message read in full, filtered afterwards */
async function before(since: string | null) {
  const q = await import('@/lib/messageQueue')
  const seen = new Set<string>()
  const out: any[] = []
  for (const p of [...AGENTS.map(a => a.id), 'maestro']) {
    const [inbox, sent] = await Promise.all([q.listInboxMessages(p, { limit: 0, previewLength: 2000 }), q.listSentMessages(p, { limit: 0, previewLength: 2000 })])
    for (const msg of [...inbox, ...sent]) {
      if (seen.has(msg.id) || !msg.subject.startsWith(`[MEETING:${MT}]`)) continue
      if (since && new Date(msg.timestamp) <= new Date(since)) continue
      seen.add(msg.id); out.push(msg)
    }
  }
  out.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
  const keys = new Set<string>()
  return out.filter(m => { const k = `${m.from}|${m.preview}|${m.timestamp.slice(0, 19)}`; return keys.has(k) ? false : (keys.add(k), true) })
}

describe('meeting messages from the facts cache', () => {
  it('returns what the full read returned, with and without since', async () => {
    const { getMeetingMessages } = await import('@/services/messages-service')
    const participants = AGENTS.map(a => a.id).join(',')
    for (const since of [null, '2026-10-01T00:30:00.000Z', '2026-10-01T00:30:30.000Z', 'not a date', '2027-01-01T00:00:00.000Z']) {
      const got = (await getMeetingMessages({ meetingId: MT, participants, since })).data!
      const want = await before(since)
      expect(got.messages).toEqual(want)
      expect(got.count).toBe(want.length)
      if (since === null) expect(want.length).toBeGreaterThan(40)
    }
  })

  it('a warm poll reads only the meeting files newer than since', async () => {
    const { getMeetingMessages } = await import('@/services/messages-service')
    const participants = AGENTS.map(a => a.id).join(',')
    await getMeetingMessages({ meetingId: MT, participants, since: null }) // warms the facts cache, as the first poll does
    const since = '2026-10-01T00:50:00.000Z'
    const reads = vi.spyOn(fs.promises, 'readFile')
    const got = (await getMeetingMessages({ meetingId: MT, participants, since })).data!
    const read = new Set(reads.mock.calls.map(c => String(c[0])).filter(f => f.endsWith('.json') && f.includes('.agent-messaging')))
    const wanted = files.filter(f => f.meeting && Date.parse(f.ts) > Date.parse(since)).map(f => f.file)
    expect(got.messages.length).toBeGreaterThan(0)
    expect([...read].sort()).toEqual(wanted.sort())
  })
})
