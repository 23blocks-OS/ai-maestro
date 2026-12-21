/** The shared pull cycle (lib/amp-pending-pull.mjs): docs/design/full-host-external-pull.md section 4.1 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pullPending, joinInFlight, writeNewFile, PullError, retryAfterMs } from '@/lib/amp-pending-pull.mjs'

const KEY = 'amp_live_sk_secret_123'
const msg = (id: unknown) => ({ envelope: { id, from: 'bob@contractor.provider.example', to: 'support@acme.provider.example' }, payload: { message: 'hi' } })

/** A stub provider: pages of `queue`, records GETs */
function provider(queue: any[], opts: { status?: number; headers?: Record<string, string>; throws?: boolean; body?: string } = {}) {
  const calls: Array<{ url: string; init: any }> = []
  const fetchImpl = async (url: string, init: any) => {
    calls.push({ url, init })
    if (opts.throws) throw new TypeError('fetch failed')
    if (opts.status && opts.status !== 200) return new Response('{}', { status: opts.status, headers: opts.headers })
    if (opts.body !== undefined) return new Response(opts.body, { status: 200 })
    const limit = Number(new URL(url).searchParams.get('limit'))
    const messages = queue.slice(0, limit)
    return new Response(JSON.stringify({ messages, remaining: queue.length - messages.length }), { status: 200 })
  }
  return { calls, fetchImpl: fetchImpl as any }
}

describe('pullPending', () => {
  it('acks only written, present and refused ids; retry stays at the provider', async () => {
    const queue = [msg('w1'), msg('p1'), msg('r1'), msg('t1')]
    const outcome: Record<string, string> = { w1: 'written', p1: 'present', r1: 'refused', t1: 'retry' }
    const acked: string[][] = []
    const { fetchImpl, calls } = provider(queue)
    const r = await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, intake: async (m: any) => outcome[m.envelope.id], ack: async (ids: string[]) => { acked.push(ids) } })
    expect(acked).toEqual([['w1', 'p1', 'r1']])
    expect(r).toMatchObject({ written: 1, present: 1, refused: 1, retry: 1, acknowledged: 3 })
    expect(calls[0].url).toBe('https://p.example/v1/messages/pending?limit=50')
    expect(calls[0].init.redirect).toBe('error')
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${KEY}`)
  })

  it('an intake that throws or answers nonsense is retry', async () => {
    const acked: string[] = []
    const { fetchImpl } = provider([msg('a'), msg('b')])
    const r = await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, intake: async (m: any) => { if (m.envelope.id === 'a') throw new Error('disk full'); return 'maybe' }, ack: async (ids: string[]) => { acked.push(...ids) } })
    expect(r.retry).toBe(2)
    expect(acked).toEqual([])
  })

  it('a non-string or oversized id is never acked', async () => {
    const acked: string[] = []
    const { fetchImpl } = provider([msg(42), msg('x'.repeat(300)), msg('ok')])
    await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, intake: async () => 'refused', ack: async (ids: string[]) => { acked.push(...ids) } })
    expect(acked).toEqual(['ok'])
  })

  it('ids that cannot be acked are stuck; a whole stuck page ends the pull and logs once', async () => {
    const acked: string[] = []
    const logs: string[] = []
    const ack = async (ids: string[]) => { acked.push(...ids) }
    const intake = async () => 'refused'
    const mixed = provider([msg('.'), msg('..'), msg(''), msg(null), msg('y'.repeat(257)), msg('z'.repeat(256)), msg('a.b')])
    const r = await pullPending({ base: 'https://mixed.example/v1', apiKey: KEY, fetchImpl: mixed.fetchImpl, intake, ack, log: (l: string) => logs.push(l) })
    expect(acked).toEqual(['z'.repeat(256), 'a.b'])
    expect(r.stuck).toBe(5)
    expect(logs).toEqual([])

    const head = Array.from({ length: 5 }, () => msg('x'.repeat(300)))
    const stalled = provider([...head, msg('later')])
    for (let i = 0; i < 2; i++) {
      const s = await pullPending({ base: `https://u:${KEY}@stuck.example/v1`, apiKey: KEY, fetchImpl: stalled.fetchImpl, limit: 5, rounds: 4, intake, ack, log: (l: string) => logs.push(l) })
      expect(s).toMatchObject({ stuck: 5, acknowledged: 0 })
    }
    expect(stalled.calls.length).toBe(2) // one GET per pull, not one per round
    expect(logs.length).toBe(1)
    expect(logs[0]).toContain('https://stuck.example')
    expect(logs[0]).not.toContain(KEY)
  })

  it('rounds stop on remaining 0, on an empty ack, and at the round cap', async () => {
    const queue = Array.from({ length: 12 }, (_, i) => msg(`m${i}`))
    const live = [...queue]
    const { fetchImpl, calls } = provider(live)
    const ack = async (ids: string[]) => { for (const id of ids) live.splice(live.findIndex((m) => m.envelope.id === id), 1) }
    await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, limit: 5, rounds: 4, intake: async () => 'written', ack })
    expect(calls.length).toBe(3) // 5 + 5 + 2, then remaining 0
    expect(live.length).toBe(0)

    const again = provider(Array.from({ length: 30 }, (_, i) => msg(`n${i}`)))
    await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl: again.fetchImpl, limit: 5, rounds: 4, intake: async () => 'retry', ack: async () => {} })
    expect(again.calls.length).toBe(1) // nothing acked: stop

    const capped = provider(Array.from({ length: 30 }, (_, i) => msg(`c${i}`)))
    await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl: capped.fetchImpl, limit: 5, rounds: 4, intake: async () => 'written', ack: async () => {} })
    expect(capped.calls.length).toBe(4)
  })

  it('a GET or ack error rejects; what was taken in stays unacked', async () => {
    const taken: string[] = []
    const { fetchImpl } = provider([msg('a'), msg('b')])
    await expect(pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, intake: async (m: any) => { taken.push(m.envelope.id); return 'written' }, ack: async () => { throw new Error('ack: HTTP 500') } })).rejects.toThrow('ack')
    expect(taken).toEqual(['a', 'b'])

    const down = provider([], { throws: true })
    await expect(pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl: down.fetchImpl, intake: async () => 'written', ack: async () => {} })).rejects.toMatchObject({ phase: 'pending', status: undefined })
  })

  it('HTTP errors carry status and Retry-After, never the key', async () => {
    const { fetchImpl } = provider([], { status: 429, headers: { 'Retry-After': '120' } })
    const err = await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, intake: async () => 'written', ack: async () => {} }).catch((e) => e)
    expect(err).toBeInstanceOf(PullError)
    expect(err).toMatchObject({ status: 429, retryAfterMs: 120_000 })
    expect(JSON.stringify({ m: err.message, s: err.stack })).not.toContain(KEY)
  })

  it('an answer over maxBytes is refused, an unreadable one is an error', async () => {
    const big = provider([], { body: JSON.stringify({ messages: [{ x: 'a'.repeat(2000) }] }) })
    await expect(pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl: big.fetchImpl, maxBytes: 1000, intake: async () => 'written', ack: async () => {} })).rejects.toThrow('too large')
    const bad = provider([], { body: 'not json' })
    await expect(pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl: bad.fetchImpl, intake: async () => 'written', ack: async () => {} })).rejects.toThrow('unreadable')
  })

  it('retryAfterMs reads seconds and dates', () => {
    expect(retryAfterMs('5')).toBe(5000)
    expect(retryAfterMs(new Date(Date.now() + 10_000).toUTCString())).toBeGreaterThan(8000)
    expect(retryAfterMs(null)).toBeUndefined()
  })
})

describe('joinInFlight', () => {
  it('joins a pull in flight and starts a new one after', async () => {
    const m = new Map()
    let runs = 0
    let release!: () => void
    const run = () => { runs++; return new Promise<number>((r) => { release = () => r(runs) }) }
    const a = joinInFlight(m, 'x', run)
    const b = joinInFlight(m, 'x', run)
    expect(a).toBe(b)
    await Promise.resolve()
    release()
    expect(await a).toBe(1)
    expect(m.size).toBe(0)
    const c = joinInFlight(m, 'x', async () => { runs++; return runs })
    expect(await c).toBe(2)
  })

  it('a failed run frees the key', async () => {
    const m = new Map()
    await expect(joinInFlight(m, 'x', async () => { throw new Error('no') })).rejects.toThrow('no')
    expect(m.size).toBe(0)
  })
})

describe('writeNewFile', () => {
  it('writes once, never replaces, leaves no temp file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-wnf-'))
    try {
      const f = path.join(dir, 'm.json')
      expect(await writeNewFile(f, 'first')).toBe(true)
      expect(await writeNewFile(f, 'second')).toBe(false)
      expect(fs.readFileSync(f, 'utf8')).toBe('first')
      expect((fs.statSync(f).mode & 0o777).toString(8)).toBe('600')
      expect(fs.readdirSync(dir)).toEqual(['m.json'])
      // Two writers at once: exactly one wins
      const g = path.join(dir, 'race.json')
      const results = await Promise.all([writeNewFile(g, 'a'), writeNewFile(g, 'b'), writeNewFile(g, 'c')])
      expect(results.filter(Boolean).length).toBe(1)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('a missing folder is an error, not a silent success', async () => {
    await expect(writeNewFile(path.join(os.tmpdir(), 'aim-none-' + Date.now(), 'x', 'm.json'), 'x')).rejects.toThrow()
  })
})

describe('ack errors', () => {
  it('become PullError with phase ack and only the status', async () => {
    const { fetchImpl } = provider([msg('a')])
    const err = await pullPending({ base: 'https://p.example/v1', apiKey: KEY, fetchImpl, intake: async () => 'written', ack: async () => { throw Object.assign(new Error(`boom Bearer ${KEY}`), { status: 503 }) } }).catch((e) => e)
    expect(err).toBeInstanceOf(PullError)
    expect(err).toMatchObject({ phase: 'ack', status: 503, message: 'ack: HTTP 503' })
    expect(err.message).not.toContain(KEY)
  })
})
