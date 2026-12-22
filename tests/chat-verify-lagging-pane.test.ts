import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// @ts-expect-error plain .mjs
import { deliverAndVerify } from '@/lib/chat-verify.mjs'

// 2026-12-20: an agent whose screen lagged still showed the text in its box 250 ms after Enter. The check
// cleared and retyped at once, behind the unread Enter: the first copy was submitted, the retype stayed in
// the box and went out at the start of the person's next message, and the chat showed a red Retry.
const MSG = 'fix the registration issue.'
const box = (text: string) => `────────────\n❯ ${text}\n────────────\n  ⏵⏵ auto mode on`
const echoed = `❯ ${MSG}\n\n⏺ Working…\n\n${box('')}`

const run = async (panes: string[]) => {
  const io = {
    deliver: vi.fn().mockResolvedValue(undefined),
    clear: vi.fn().mockResolvedValue(undefined),
    enter: vi.fn().mockResolvedValue(undefined),
    capture: vi.fn().mockImplementation(async () => (panes.length > 1 ? panes.shift()! : panes[0])),
  }
  const p = deliverAndVerify(MSG, io)
  await vi.runAllTimersAsync()
  return { result: await p, io }
}

describe('a lagging pane is not retyped', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('waits for the echo while the text still shows in the box', async () => {
    const { result, io } = await run([box(MSG), box(MSG), box(MSG), box(MSG), echoed])
    expect(io.clear).not.toHaveBeenCalled()
    expect(io.deliver).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ submitted: true, attempts: 1 })
  })

  it('an Enter read as a line break: Enter alone, nothing cleared or typed again', async () => {
    const { result, io } = await run([...Array(12).fill(box(`${MSG}\n  `)), echoed])
    expect(io.enter).toHaveBeenCalledTimes(1)
    expect(io.clear).not.toHaveBeenCalled()
    expect(io.deliver).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ submitted: true, attempts: 1 })
  })

  it('presses no Enter when a person\'s text is in the box too', async () => {
    const { io } = await run([box(`wait, ${MSG}`)])
    expect(io.enter).not.toHaveBeenCalled()
  })

  it('still clears and retypes text that stays in the box for the whole window', async () => {
    const { io } = await run([box(MSG)])
    expect(io.clear).toHaveBeenCalledTimes(1)
    expect(io.deliver).toHaveBeenCalledTimes(2)
  })
})
