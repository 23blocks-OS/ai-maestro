/**
 * Every paged route reads `limit` the same way (pageLimit): unset, blank, not a number or negative is the route's
 * default page; only 0 means all; at most the route's max. A nonsense limit used to mean "all", which on a large
 * transcript is the slow path.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { CozoDb } from 'cozo-node'
import fs from 'fs'
import os from 'os'
import path from 'path'

const m = vi.hoisted(() => ({ getDbAgent: vi.fn(), home: '' }))
vi.mock('@/lib/agent', () => ({ agentRegistry: { getAgent: m.getDbAgent }, isKnownAgentId: () => true }))
vi.mock('@/lib/agent-registry', async (o) => ({
  ...(await o<any>()),
  getAgent: (id: string) => (id === 'chat-a' ? { id, name: 'chat-a', workingDirectory: '/work/chat-a', sessions: [] } : null),
}))

import { pageLimit } from '@/lib/messageQueue'
import { parseConversationFile, getConversationMessages, CONVERSATION_PAGE_SIZE, CONVERSATION_PAGE_MAX } from '@/services/config-service'
import { getConversationMessages as getChat } from '@/services/agents-chat-service'
import { encodeProjectDirName } from '@/lib/chat-transcript.mjs'

const N = 1200 // more than every route's max
let dir: string
let transcript: string
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'page-limit-'))
  vi.spyOn(os, 'homedir').mockReturnValue(dir)
  const lines = Array.from({ length: N }, (_, i) => JSON.stringify({
    type: 'user', uuid: `u${i}`, timestamp: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), message: { role: 'user', content: `q${i}` },
  })).join('\n') + '\n'
  const projects = path.join(dir, '.claude', 'projects', encodeProjectDirName('/work/chat-a'))
  fs.mkdirSync(projects, { recursive: true })
  transcript = path.join(projects, 't.jsonl')
  fs.writeFileSync(transcript, lines)
})
afterAll(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

describe('pageLimit', () => {
  it('nonsense or negative is the default, only 0 is all, the max caps', () => {
    for (const raw of [undefined, null, '', '  ', 'abc', '0abc', '-3', -3, '0.5', 'Infinity', NaN, {}, false, true, [0]]) expect(pageLimit(raw, 25, 200), String(raw)).toBe(25)
    for (const raw of ['0', 0, '0.0']) expect(pageLimit(raw, 25, 200)).toBe(0)
    expect(pageLimit('7', 25, 200)).toBe(7)
    expect(pageLimit(7.9, 25, 200)).toBe(7)
    expect(pageLimit('99999', 25, 200)).toBe(200)
    expect(pageLimit('99999', 25)).toBe(99999)
  })
})

describe('the routes', () => {
  it('POST /api/conversations/parse', async () => {
    const n = async (limit: unknown) => ((await parseConversationFile(transcript, { limit })) as any).data.messages.length
    expect(await n('abc')).toBe(CONVERSATION_PAGE_SIZE)
    expect(await n('0abc')).toBe(CONVERSATION_PAGE_SIZE)
    expect(await n(-1)).toBe(CONVERSATION_PAGE_SIZE)
    expect(await n(0)).toBe(N)
    expect(await n('99999')).toBe(CONVERSATION_PAGE_MAX)
  })

  it('GET /api/conversations/:file/messages', async () => {
    const db = new CozoDb('mem')
    await db.run(':create messages { msg_id: String => conversation_file: String, role: String, ts: Int, text: String }')
    const rows = Array.from({ length: N }, (_, i) => [`m${String(i).padStart(5, '0')}`, '/c/a.jsonl', 'user', i, `t${i}`])
    await db.run(`?[msg_id, conversation_file, role, ts, text] <- ${JSON.stringify(rows)} :put messages {msg_id => conversation_file, role, ts, text}`)
    m.getDbAgent.mockResolvedValue({ getDatabase: async () => ({ run: (q: string) => db.run(q) }) })
    const n = async (limit: string | null) => ((await getConversationMessages(encodeURIComponent('/c/a.jsonl'), 'a1', { limit })) as any).data.messages.length
    expect(await n('abc')).toBe(CONVERSATION_PAGE_SIZE)
    expect(await n('-5')).toBe(CONVERSATION_PAGE_SIZE)
    expect(await n('0')).toBe(N)
    expect(await n('99999')).toBe(CONVERSATION_PAGE_MAX)
  })

  it('GET /api/agents/:id/chat', async () => {
    const n = async (limit: unknown) => ((await getChat('chat-a', { limit })) as any).data.messages.length
    expect(await n(null)).toBe(100)
    expect(await n('abc')).toBe(100)
    expect(await n('0abc')).toBe(100)
    expect(await n('-1')).toBe(100)
    expect(await n('0')).toBe(N)
    expect(await n('99999')).toBe(1000)
  })
})
