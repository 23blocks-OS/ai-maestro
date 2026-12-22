import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acceptOnce } from '@/lib/amp-replay'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-21T12:00:00Z')

describe('federated mail: accepted once, however late it comes (AMP 06 Retried Deliver Requests)', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-'))
    process.env.AIMAESTRO_REPLAY_DIR = dir
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    delete process.env.AIMAESTRO_REPLAY_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const msg = (over: object = {}) => ({ id: 'msg_1_a', to: 'kai@acme.example.com', timestamp: new Date(NOW).toISOString(), ...over })
  const ok = vi.fn(async () => ({ status: 200 }))
  beforeEach(() => ok.mockClear())

  it('a message that is hours old is accepted; after 7 days, or its own expires_at, it is not', async () => {
    vi.setSystemTime(NOW + 6 * DAY)
    expect(await acceptOnce(msg(), ok)).toEqual({ status: 200 })
    expect(await acceptOnce(msg({ id: 'msg_1_b', expires_at: new Date(NOW + DAY).toISOString() }), ok)).toEqual({ refused: 'message_expired' })
    vi.setSystemTime(NOW + 7 * DAY)
    expect(await acceptOnce(msg({ id: 'msg_1_c' }), ok)).toEqual({ refused: 'message_expired' })
  })

  it('an accepted id is refused until the lifetime ends, for that recipient only', async () => {
    await acceptOnce(msg(), ok)
    vi.setSystemTime(NOW + 6 * DAY)
    expect(await acceptOnce(msg({ to: 'KAI@acme.example.com' }), ok)).toEqual({ refused: 'duplicate_message' })
    expect(await acceptOnce(msg({ to: 'luma@acme.example.com' }), ok)).toEqual({ status: 200 })
  })

  it('a refused or failed message is not remembered: its retry succeeds', async () => {
    expect(await acceptOnce(msg(), async () => ({ status: 503 }))).toEqual({ status: 503 })
    await expect(acceptOnce(msg(), async () => { throw new Error('disk') })).rejects.toThrow('disk')
    expect(await acceptOnce(msg(), ok)).toEqual({ status: 200 })
  })

  it('the same message twice at once is handed over once', async () => {
    const both = await Promise.all([acceptOnce(msg(), ok), acceptOnce(msg(), ok)])
    expect(both).toEqual([{ status: 200 }, { refused: 'duplicate_message' }])
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it('a time in the future, or none, is refused', async () => {
    expect(await acceptOnce(msg({ timestamp: new Date(NOW + 90_000).toISOString() }), ok)).toEqual({ refused: 'timestamp_expired' })
    expect(await acceptOnce(msg({ timestamp: new Date(NOW + 30_000).toISOString() }), ok)).toEqual({ status: 200 })
    expect(await acceptOnce(msg({ id: 'msg_1_d', timestamp: 'x' }), ok)).toEqual({ refused: 'invalid_field' })
  })

  it('ids stored by an older version still count', async () => {
    fs.writeFileSync(path.join(dir, 'seen-messages.json'), JSON.stringify({ msg_1_a: NOW - 1000 }))
    expect(await acceptOnce(msg(), ok)).toEqual({ refused: 'duplicate_message' })
  })
})
