/**
 * Every path that wakes an agent for a message obeys one hand-over record, and module state that two copies of a
 * module share (server.mjs loads .ts through tsx, Next bundles its own) lives on globalThis.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

describe('the 5-minute poll obeys the shared hand-over record', () => {
  beforeEach(async () => {
    const { __resetWakeState } = await import('@/lib/wake-state')
    __resetWakeState()
  })

  it('a message is due once, then only after its backoff, and never past the cap', async () => {
    const { handOverDue, recordWake, REHAND_BACKOFF_MS, MAX_HANDOFFS } = await import('@/lib/wake-state')
    const t0 = 1_000_000_000_000
    expect(handOverDue('agent-a', 'msg-1', t0)).toBe(true)
    recordWake('agent-a', 'msg-1', t0)
    expect(handOverDue('agent-a', 'msg-1', t0 + 5 * 60_000)).toBe(false)  // the next poll, 5 minutes later
    expect(handOverDue('agent-a', 'msg-1', t0 + REHAND_BACKOFF_MS[0])).toBe(true)
    let t = t0
    for (let i = 1; i < MAX_HANDOFFS; i++) { t += 24 * 60 * 60_000; recordWake('agent-a', 'msg-1', t) }
    expect(handOverDue('agent-a', 'msg-1', t + 24 * 60 * 60_000)).toBe(false)
  })

  it('the poll filters its messages through handOverDue before typing', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agent.ts'), 'utf8')
    expect(src).toMatch(/handOverDue\(this\.agentId, m\.id\)/)
    expect(src).toContain('await this.triggerMessageCheck(due)')
  })
})

describe('state shared across module copies', () => {
  it('two copies of wake-state see the same hand-offs', async () => {
    const a = await import('@/lib/wake-state')
    a.__resetWakeState()
    a.recordWake('agent-b', 'msg-9', 5)
    vi.resetModules()
    const b = await import('@/lib/wake-state')
    expect(b).not.toBe(a)
    expect(b.getWakeRecord('agent-b', 'msg-9')?.count).toBe(1)
    b.__resetWakeState()
  })

  it('two copies of wake-queue see the same queue', async () => {
    const a = await import('@/lib/wake-queue')
    a.__resetWakeQueue()
    a.enqueueWake({ agentId: 'agent-c', agentName: 'agent-c', sessionName: 'agent-c', messageId: 'msg-1' } as never)
    vi.resetModules()
    const b = await import('@/lib/wake-queue')
    expect(b.pendingWakeCount('agent-c')).toBe(1)
    b.__resetWakeQueue()
  })
})

describe('every pane typer takes the pane lock', () => {
  const read = (...p: string[]) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8')
  it.each([
    ['lib', 'notification-service.ts'],
    ['services', 'sessions-service.ts'],
    ['services', 'agents-chat-service.ts'],
    ['services', 'agents-core-service.ts'],
    ['services', 'agents-canvas-service.ts'],
  ])('%s/%s', (...p) => {
    expect(read(...p)).toContain('withPaneLock(sessionName')
  })

  it('the lock serialises two typers on one pane', async () => {
    const { withPaneLock } = await import('@/lib/chat-verify.mjs')
    const order: string[] = []
    const slow = withPaneLock('pane-x', async () => { order.push('a-start'); await new Promise(r => setTimeout(r, 30)); order.push('a-end') })
    const fast = withPaneLock('pane-x', async () => { order.push('b') })
    await Promise.all([slow, fast])
    expect(order).toEqual(['a-start', 'a-end', 'b'])
  })
})
