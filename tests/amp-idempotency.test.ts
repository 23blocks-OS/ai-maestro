import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = vi.hoisted(() => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  return (process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'idem-'))) as string
})
import { sendOnce } from '@/lib/amp-idempotency'

const dir = path.join(home, '.aimaestro', 'amp', 'idempotency')
const send = vi.fn(async () => ({ status: 200, data: { id: `msg_${send.mock.calls.length}` } }))
beforeEach(() => { expect(os.homedir()).toBe(home); fs.rmSync(dir, { recursive: true, force: true }); send.mockClear(); vi.useRealTimers() })
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

describe('a retried send is one message (AMP 04 Idempotency)', () => {
  it('gives the first answer, also after a restart; the order of the fields does not matter', async () => {
    const first = await sendOnce('a1', 'idk_1', { to: 'x', subject: 's' }, send)
    vi.resetModules()
    const again = await (await import('@/lib/amp-idempotency')).sendOnce('a1', 'idk_1', { subject: 's', to: 'x' }, send)
    expect(again).toEqual(first)
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('twice at once is one message; another request with the key is a conflict', async () => {
    const [a, b] = await Promise.all([sendOnce('a1', 'k', { n: 1 }, send), sendOnce('a1', 'k', { n: 1 }, send)])
    expect(a).toEqual(b)
    expect(await sendOnce('a1', 'k', { n: 2 }, send)).toBe('conflict')
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('another agent using the same key sends its own message', async () => {
    const a = await sendOnce('a1', 'k', { n: 1 }, send), b = await sendOnce('b2', 'k', { n: 1 }, send)
    expect(a).not.toEqual(b)
  })
  it('a refused or failed send leaves nothing: the retry sends', async () => {
    expect(await sendOnce('a1', 'k', {}, async () => ({ status: 503 }))).toEqual({ status: 503 })
    await expect(sendOnce('a1', 'k', {}, async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(await sendOnce('a1', 'k', {}, send)).toMatchObject({ status: 200 })
  })
  it('a key is forgotten after 7 days', async () => {
    await sendOnce('a1', 'k', {}, send)
    vi.useFakeTimers({ now: Date.now() + 8 * 86_400_000, toFake: ['Date'] })
    await sendOnce('a1', 'k', {}, send)
    expect(send).toHaveBeenCalledTimes(2)
  })
})
