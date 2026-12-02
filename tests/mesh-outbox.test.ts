/** F089 step 2, B034: a message for a host that does not answer is kept and forwarded when it does */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { enqueue, listOutbox, retryOutbox, backoffMs, type ForwardOutcome } from '@/lib/mesh-outbox'

let home = ''
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'))
  vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {})
})
const T = 1_800_000_000_000
const item = (id = 'msg_1') => ({ id, hostId: 'mini', recipient: 'lola', envelope: { id }, body: { to: 'lola' } })
const files = (sub = '') => { try { return fs.readdirSync(path.join(home, '.aimaestro', 'outbox', sub)).filter((f) => f.endsWith('.json')) } catch { return [] } }

describe('mesh outbox (B034)', () => {
  it('backs off 1, 2, 4 ... minutes, at most 30', () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([60_000, 120_000, 240_000, 480_000])
    expect(backoffMs(20)).toBe(30 * 60_000)
  })

  it('waits while the host sleeps, then delivers once it answers', async () => {
    enqueue(item(), T, home)
    let up = false
    const fwd = vi.fn(async (): Promise<ForwardOutcome> => up ? { ok: true } : { ok: false, error: 'ECONNREFUSED' })
    expect(await retryOutbox(fwd, T + 1000, home)).toMatchObject({ waiting: 1 })          // not due yet
    expect(fwd).not.toHaveBeenCalled()
    expect(await retryOutbox(fwd, T + 61_000, home)).toMatchObject({ waiting: 1 })         // due, host down
    expect(listOutbox(home)[0]).toMatchObject({ attempts: 1, lastError: 'ECONNREFUSED' })
    up = true
    expect(await retryOutbox(fwd, T + 61_000 + backoffMs(2), home)).toMatchObject({ delivered: 1 })
    expect(files()).toEqual([])
    expect(fwd.mock.calls[1][0]).toMatchObject({ id: 'msg_1', hostId: 'mini', recipient: 'lola', envelope: { id: 'msg_1' } })
  })

  it('a refusal (4xx) ends it in failed/; a 5xx keeps trying', async () => {
    enqueue(item('a'), T, home); enqueue(item('b'), T, home)
    const fwd = async (i: any): Promise<ForwardOutcome> => i.id === 'a' ? { ok: false, status: 404, error: 'gone' } : { ok: false, status: 503, error: 'busy' }
    expect(await retryOutbox(fwd, T + 61_000, home)).toMatchObject({ failed: 1, waiting: 1 })
    expect(files('failed')).toEqual(['a.json'])
    expect(files()).toEqual(['b.json'])
  })

  it('moves what is too old to expired/, so "never arrived" stays visible', async () => {
    enqueue(item(), T, home)
    const fwd = vi.fn(async () => ({ ok: true }))
    expect(await retryOutbox(fwd, T + 8 * 86_400_000, home)).toMatchObject({ expired: 1 })
    expect(fwd).not.toHaveBeenCalled()
    expect(files('expired')).toEqual(['msg_1.json'])
  })

  it('never runs two passes at once', async () => {
    enqueue(item(), T, home)
    let release!: () => void
    const fwd = vi.fn(() => new Promise<ForwardOutcome>((r) => { release = () => r({ ok: true }) }))
    const first = retryOutbox(fwd, T + 61_000, home)
    await new Promise((r) => setTimeout(r, 10))
    expect(await retryOutbox(fwd, T + 61_000, home)).toEqual({ delivered: 0, failed: 0, expired: 0, waiting: 0 })
    release(); await first
    expect(fwd).toHaveBeenCalledOnce()
  })
})
