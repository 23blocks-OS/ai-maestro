import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { slashMenuItems } from '@/lib/chat-slash-commands'
// @ts-expect-error plain .mjs
import { deliverAndVerify, MAX_SENDS } from '@/lib/chat-verify.mjs'
// @ts-expect-error plain .mjs
import { reconcilePending } from '@/lib/pending-reconcile.mjs'

const names = (input: string, program = 'claude-code') => slashMenuItems(input, program).map(c => c.name)

describe('slash menu', () => {
  it('opens on "/" with every command, and filters as the person types', () => {
    expect(names('/')).toEqual(['/compact', '/context', '/clear', '/model', '/login'])
    expect(names('/co')).toEqual(['/compact', '/context'])
    expect(names('/CL')).toEqual(['/clear'])
    expect(names('/zz')).toEqual([])
  })

  it('closes on a complete name, so the next Enter sends it', () => {
    expect(names('/clear')).toEqual([])
  })

  it('is only for a "/" at the start of a single word', () => {
    expect(names('')).toEqual([])
    expect(names('hi /co')).toEqual([])
    expect(names('/compact keep the tests')).toEqual([])
  })

  it('is only for Claude Code', () => {
    expect(names('/', 'Claude Code')).toHaveLength(5)
    for (const program of ['codex', 'grok', 'copilot', 'pi', '', undefined as unknown as string]) {
      expect(slashMenuItems('/', program)).toEqual([])
    }
  })
})

// Pane shapes seen on Claude Code 2.1.347 (docs/CHAT-ARCHITECTURE.md, "Slash commands")
const PICKER = [
  '  Select model',
  '    1.  Default (recommended)  Opus · For complex work',
  '  ❯ 2.  Opus ✔                For complex work',
  '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel',
].join('\n')
const run = async (message: string, panes: string[]) => {
  const io = {
    deliver: vi.fn().mockResolvedValue(undefined),
    clear: vi.fn().mockResolvedValue(undefined),
    enter: vi.fn().mockResolvedValue(undefined),
    capture: vi.fn().mockImplementation(async () => (panes.length > 1 ? panes.shift()! : panes[0])),
  }
  const p = deliverAndVerify(message, io)
  await vi.runAllTimersAsync()
  return { result: await p, io }
}

describe('sending a slash command that opens a picker', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('does not type it again into the picker', async () => {
    const { result, io } = await run('/model', [PICKER])
    expect(io.deliver).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ submitted: true, inferred: true })
  })

  it('still retries a slash command staged in the box', async () => {
    const { result, io } = await run('/model', ['● earlier\n\n────────────\n❯ /model\n────────────'])
    expect(io.deliver).toHaveBeenCalledTimes(MAX_SENDS)
    expect(result.submitted).toBe(false)
  })

  it('still retries text that only starts with a path', async () => {
    const { io } = await run('/tmp/build.log is empty', [PICKER])
    expect(io.deliver).toHaveBeenCalledTimes(MAX_SENDS)
  })
})

describe('a slash command bubble clears when the transcript records it', () => {
  const text = (m: { message: { content: string } }) => m.message.content
  const record = (name: string, args = '') => ({
    type: 'user',
    message: { content: `<command-name>${name}</command-name>\n            <command-message>${name.slice(1)}</command-message>\n            <command-args>${args}</command-args>` },
  })

  it('matches the command and its arguments', () => {
    const pending = [{ text: '/context' }, { text: '/compact keep the tests' }, { text: 'hello' }]
    expect(reconcilePending(pending, [record('/context'), record('/compact', 'keep the tests')], text)).toEqual([{ text: 'hello' }])
  })
})
