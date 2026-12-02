/**
 * B014: old indexed messages from consolidated conversations are pruned with everything keyed on them;
 * recent ones and unconsolidated conversations stay. Real Cozo (mem engine), no live agent database.
 */
import { describe, it, expect, vi } from 'vitest'
import { CozoDb } from 'cozo-node'
import { pruneShortTermMemory } from '@/lib/memory/consolidate'

const DAY = 86_400_000

async function setup() {
  const db = new CozoDb('mem')
  for (const q of [
    ':create messages { msg_id: String => conversation_file: String, role: String, ts: Int, text: String }',
    ':create msg_vec { msg_id: String => vec: Bytes }',
    ':create msg_terms { msg_id: String, term: String }',
    ':create code_symbols { msg_id: String, symbol: String }',
    ':create consolidated_conversations { conversation_file: String => agent_id: String, run_id: String, consolidated_at: Int, message_count: Int, memories_extracted: Int }',
  ]) await db.run(q)
  const old = Date.now() - 40 * DAY, recent = Date.now() - DAY
  const msgs: [string, string, number][] = [['m-old-done', 'a.jsonl', old], ['m-old-done-2', 'a.jsonl', old], ['m-new-done', 'a.jsonl', recent], ['m-old-open', 'b.jsonl', old]]
  for (const [id, conv, ts] of msgs) {
    await db.run(`?[msg_id, conversation_file, role, ts, text] <- [["${id}", "${conv}", "user", ${ts}, "hello"]] :put messages {msg_id => conversation_file, role, ts, text}`)
    await db.run(`?[msg_id, vec] <- [["${id}", ""]] :put msg_vec {msg_id => vec}`)
    await db.run(`?[msg_id, term] <- [["${id}", "alpha"], ["${id}", "beta"]] :put msg_terms {msg_id, term}`)
    await db.run(`?[msg_id, symbol] <- [["${id}", "fooBar"]] :put code_symbols {msg_id, symbol}`)
  }
  await db.run(`?[conversation_file, agent_id, run_id, consolidated_at, message_count, memories_extracted] <- [["a.jsonl", "agent-1", "r1", 0, 3, 1]] :put consolidated_conversations {conversation_file => agent_id, run_id, consolidated_at, message_count, memories_extracted}`)
  return db
}

const ids = async (db: CozoDb, rel: string) => ((await db.run(`?[msg_id] := *${rel}{msg_id}`)).rows as string[][]).map((r) => r[0]).sort()

describe('pruneShortTermMemory (B014)', () => {
  it('removes old consolidated messages and their vectors, terms and symbols; keeps the rest', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const db = await setup()
    expect(await pruneShortTermMemory(db as any, 'agent-1', { dryRun: true })).toEqual({ pruned: 2 })
    expect(await ids(db, 'messages')).toHaveLength(4)
    expect(await pruneShortTermMemory(db as any, 'agent-1')).toEqual({ pruned: 2 })
    const keep = ['m-new-done', 'm-old-open']
    for (const rel of ['messages', 'msg_vec', 'msg_terms', 'code_symbols']) expect([...new Set(await ids(db, rel))]).toEqual(keep)
  })

  it('stops at the per-run limit and finishes on the next run', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const db = await setup()
    expect(await pruneShortTermMemory(db as any, 'agent-1', { limit: 1 })).toEqual({ pruned: 1 })
    expect(await pruneShortTermMemory(db as any, 'agent-1', { limit: 1 })).toEqual({ pruned: 1 })
    expect(await pruneShortTermMemory(db as any, 'agent-1', { limit: 1 })).toEqual({ pruned: 0 })
  })

  it('does nothing for another agent, or with retention 0', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const db = await setup()
    expect(await pruneShortTermMemory(db as any, 'agent-2')).toEqual({ pruned: 0 })
    expect(await pruneShortTermMemory(db as any, 'agent-1', { retentionDays: 0 })).toEqual({ pruned: 0 })
    expect(await ids(db, 'messages')).toHaveLength(4)
  })
})
