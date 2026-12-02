import { describe, it, expect, vi } from 'vitest'

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn(() => ({ [Symbol.asyncIterator]: async function* () {} })) }))

const { Session } = await import('@/lib/streaming-runtime.mjs')

// Every restart logged "unhandledRejection: Query closed before response received": close() called interrupt() and
// return(), which answer with promises, inside try/catch, which does not catch a rejected promise.
describe('closing a stream whose query is already closing', () => {
  it('leaves no unhandled rejection', async () => {
    const s = Object.create(Session.prototype)
    s.pending = new Map()
    // Plain functions: a vi.fn() handles the promise it returns itself, which would hide the bug
    const calls: string[] = []
    const closed = (name: string) => () => { calls.push(name); return Promise.reject(new Error('Query closed before response received')) }
    s._query = { interrupt: closed('interrupt'), return: closed('return') }
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      s.close()
      await new Promise((r) => setTimeout(r, 20))
      expect(calls).toEqual(['interrupt', 'return'])
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
