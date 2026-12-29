/**
 * Conversation paging: transcripts are read from the end, one page at a time, never whole.
 * POST /api/conversations/parse, GET /api/conversations/:file/messages and GET /api/agents/:id/chat.
 */

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { CozoDb } from 'cozo-node'
import fs from 'fs'
import os from 'os'
import path from 'path'

const { mockGetAgent } = vi.hoisted(() => ({ mockGetAgent: vi.fn() }))
vi.mock('@/lib/agent', () => ({ agentRegistry: { getAgent: mockGetAgent }, isKnownAgentId: () => true }))

import { linesBackward } from '@/lib/jsonl-backward.mjs'
import { parseJsonlLines } from '@/lib/chat-transcript.mjs'
import { parseConversationFile, getConversationMessages, CONVERSATION_PAGE_SIZE } from '@/services/config-service'
import { readTailMessages } from '@/services/agents-chat-service'

let dir: string
beforeAll(() => { dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'conv-paging-')), 'projects'); fs.mkdirSync(dir) })
afterAll(() => { fs.rmSync(path.dirname(dir), { recursive: true, force: true }) })
beforeEach(() => { vi.restoreAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => {}) })

const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString()
function line(i: number, pad = 0): string {
  if (i % 3 === 2) {
    return JSON.stringify({
      type: 'assistant', uuid: `u${i}`, timestamp: at(i), sessionId: 's1', cwd: '/w', gitBranch: 'main',
      message: { role: 'assistant', model: 'm1', content: [{ type: 'thinking', thinking: `t${i}` }, { type: 'text', text: `a${i} ñ€😀${'x'.repeat(pad)}` }] },
    })
  }
  return JSON.stringify({ type: 'user', uuid: `u${i}`, timestamp: at(i), message: { role: 'user', content: `q${i} ü${'y'.repeat(pad)}` } })
}
function writeTranscript(name: string, count: number, pad = 0, extra = ''): string {
  const f = path.join(dir, name)
  const fd = fs.openSync(f, 'w')
  for (let i = 0; i < count; i++) fs.writeSync(fd, line(i, pad) + '\n')
  if (extra) fs.writeSync(fd, extra)
  fs.closeSync(fd)
  return f
}

async function allLines(f: string, chunkSize?: number) {
  const out: { line: string; start: number }[] = []
  for await (const l of linesBackward(f, { chunkSize })) out.push(l)
  return out
}

describe('linesBackward', () => {
  it('yields every line once, newest first, with its byte offset, for any chunk size', async () => {
    const text = 'ab\n€😀ñ\n\n' + 'z'.repeat(200) + '\nlast'
    const f = path.join(dir, 'small.txt')
    fs.writeFileSync(f, text)
    const buf = Buffer.from(text)
    for (const chunk of [1, 2, 3, 5, 7, 64, 1 << 16]) {
      const got = await allLines(f, chunk)
      expect(got.map(g => g.line).reverse()).toEqual(text.split('\n'))
      for (const g of got) expect(buf.subarray(g.start, g.start + Buffer.byteLength(g.line)).toString()).toBe(g.line)
    }
  })

  it('stops at `end` and closes the file when the caller breaks', async () => {
    const f = path.join(dir, 'end.txt')
    fs.writeFileSync(f, 'one\ntwo\nthree\n')
    const got: string[] = []
    for await (const { line } of linesBackward(f, { end: 8 })) got.push(line)
    expect(got).toEqual(['', 'two', 'one'])
    for await (const _ of linesBackward(f)) break
  })
})

describe('parseConversationFile', () => {
  it('a small file: one page holds everything, with the viewer rules applied', async () => {
    const skill = JSON.stringify({ type: 'user', uuid: 'sk', message: { content: 'Base directory for this skill: /x' } })
    const f = writeTranscript('tiny.jsonl', 6, 0, skill + '\nnot json\n')
    const r: any = await parseConversationFile(f)
    expect(r.status).toBe(200)
    expect(r.data.hasMore).toBe(false)
    expect(r.data.nextCursor).toBeNull()
    // 6 lines + 2 thinking blocks + the skill line = 9; the bad line is skipped
    expect(r.data.messages.map((m: any) => m.type)).toEqual(['user', 'user', 'thinking', 'assistant', 'user', 'user', 'thinking', 'assistant', 'skill'])
    expect(r.data.messages[2]).toMatchObject({ thinking: 't2', uuid: 'u2', sessionId: 's1' })
    expect(r.data.messages[8]).toMatchObject({ isSkill: true, originalType: 'user' })
    expect(r.data.metadata).toMatchObject({ sessionId: 's1', cwd: '/w', gitBranch: 'main', model: 'm1', totalMessages: 9, toolsUsed: [] })
    expect(new Date(r.data.metadata.firstMessageAt).toISOString()).toBe(at(0))
    expect(new Date(r.data.metadata.lastMessageAt).toISOString()).toBe(at(5))
    const all: any = await parseConversationFile(f, { limit: 0 })
    expect(all.data.messages).toEqual(r.data.messages)
  })

  it('pages a multi-MB transcript from the end: every message exactly once, in order', async () => {
    const f = writeTranscript('big.jsonl', 6000, 400)
    expect(fs.statSync(f).size).toBeGreaterThan(2_000_000)
    const whole: any = await parseConversationFile(f, { limit: 0 })
    const pages: any[][] = []
    let cursor: string | null = null
    do {
      const r: any = await parseConversationFile(f, { cursor })
      expect(r.status).toBe(200)
      expect(r.data.messages.length).toBeGreaterThanOrEqual(r.data.hasMore ? CONVERSATION_PAGE_SIZE : 1)
      pages.unshift(r.data.messages)
      cursor = r.data.nextCursor
    } while (cursor)
    const joined = pages.flat()
    expect(joined).toEqual(whole.data.messages)
    expect(new Set(joined.map((m: any) => `${m.type}:${m.uuid}`)).size).toBe(joined.length)
    expect(pages.at(-1)!.at(-1).uuid).toBe('u5999')
  })

  it('rejects a cursor that is not a byte offset', async () => {
    const f = writeTranscript('c.jsonl', 3)
    expect((await parseConversationFile(f, { cursor: '../x' })).status).toBe(400)
    const r: any = await parseConversationFile(f, { cursor: '0' })
    expect(r.data.messages).toEqual([])
    expect(r.data.hasMore).toBe(false)
  })

  it('reads only the end of a 50 MB transcript for the first page', async () => {
    const f = writeTranscript('huge.jsonl', 60000, 800)
    const size = fs.statSync(f).size
    expect(size).toBeGreaterThan(50_000_000)
    const readFile = vi.spyOn(fs, 'readFileSync')
    const open = fs.promises.open.bind(fs.promises)
    let bytes = 0
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: any[]) => {
      const fh: any = await (open as any)(...args)
      const read = fh.read.bind(fh)
      fh.read = async (...a: any[]) => { const r = await read(...a); bytes += r.bytesRead; return r }
      return fh
    })
    const r: any = await parseConversationFile(f)
    expect(r.data.messages.length).toBeGreaterThanOrEqual(CONVERSATION_PAGE_SIZE)
    expect(r.data.hasMore).toBe(true)
    expect(bytes).toBeLessThan(1_000_000)
    expect(readFile).not.toHaveBeenCalledWith(f, expect.anything())
  })
})

describe('readTailMessages (GET /api/agents/:id/chat)', () => {
  it('matches a whole-file parse for any limit and since', async () => {
    const f = writeTranscript('chat.jsonl', 3000, 100)
    const whole = parseJsonlLines(fs.readFileSync(f, 'utf-8').split('\n'), Number.MAX_SAFE_INTEGER)
    for (const limit of [1, 10, 100, 1500]) {
      expect((await readTailMessages(f, limit)).slice(-limit)).toEqual(whole.slice(-limit))
    }
    expect(await readTailMessages(f, 0)).toEqual(whole)
    const since = at(2990)
    const newer = (ms: any[]) => ms.filter(m => !m.timestamp || new Date(m.timestamp).getTime() > new Date(since).getTime())
    expect(newer(await readTailMessages(f, 100, since)).slice(-100)).toEqual(newer(whole).slice(-100))
  })
})

describe('getConversationMessages (CozoDB) paging', () => {
  it('newest page first, cursor for older, limit=0 everything', async () => {
    const db = new CozoDb('mem')
    await db.run(':create messages { msg_id: String => conversation_file: String, role: String, ts: Int, text: String }')
    const rows = Array.from({ length: 25 }, (_, i) => [`m${String(i).padStart(2, '0')}`, "/c/it's.jsonl", 'user', Math.floor(i / 2), `t${i}`])
    await db.run(`?[msg_id, conversation_file, role, ts, text] <- ${JSON.stringify(rows)} :put messages {msg_id => conversation_file, role, ts, text}`)
    mockGetAgent.mockResolvedValue({ getDatabase: async () => ({ run: (q: string) => db.run(q) }) })
    const file = encodeURIComponent("/c/it's.jsonl")
    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const r: any = await getConversationMessages(file, 'a1', { limit: '10', cursor })
      expect(r.status).toBe(200)
      seen.unshift(...r.data.messages.map((m: any) => m.msg_id))
      cursor = r.data.nextCursor
      pages++
    } while (cursor)
    expect(pages).toBe(3)
    expect(seen).toEqual(rows.map(r => r[0]))
    const all: any = await getConversationMessages(file, 'a1', { limit: '0' })
    expect(all.data.messages).toHaveLength(25)
    expect(all.data.hasMore).toBe(false)
    const dflt: any = await getConversationMessages(file, 'a1')
    expect(dflt.data.messages).toHaveLength(25)
    expect((await getConversationMessages(file, 'a1', { cursor: 'nope' })).status).toBe(400)
    expect((await getConversationMessages(file, 'a1', { cursor: '12:' })).status).toBe(400)
  })
})
