import { describe, it, expect } from 'vitest'
import { typingHold, inputBoxHoldsText, DRAFT_REASON, QUESTION_REASON } from '@/lib/typing-guard'

const rule = '─'.repeat(40)
const pane = (box: string, footer = '  ⏸ manual mode on · ? for shortcuts', above = '⏺ Done.\n') => `${above}${rule}\n${box}\n${rule}\n${footer}\n\n`

// Shapes captured from Claude Code 2.1.341
describe('typing guard', () => {
  it.each([
    ['an empty box', pane('\x1b[39m❯ ')],
    ['the dim hint', pane('\x1b[39m❯ \x1b[2mTry "create a util logging.py"\x1b[0m')],
    ['the dim hint under the cursor', pane('❯ \x1b[7mT\x1b[0m\x1b[2mry "create a util"\x1b[0m')],
    ['an earlier prompt above an empty box', pane('❯ ', undefined, '❯ fix the login page\n\n⏺ Done.\n')],
    ['a markdown quote or rule in the answer', pane('❯ ', undefined, `${rule}\n> quoted\n${rule}\n`)],
    ['a shell', 'user@host ~ % git sta'],
    ['another program', '│ > half a line │'],
    ['nothing', ''],
  ])('lets text through: %s', (_n, p) => expect(typingHold(p, 'claude-code')).toBeNull())

  it.each([
    ['a line', pane('❯ please do not del')],
    ['several lines', pane('❯ l1\n  l2\n  l3')],
    ['a shell command', pane('! git sta')],
    ['a line while the agent works', pane('❯ my draft', '  esc to interrupt')],
  ])('holds for a person typing: %s', (_n, p) => expect(typingHold(p, 'claude-code')).toBe(DRAFT_REASON))

  it('holds for an open question', () => {
    expect(typingHold('Which one?\n❯ 1. A\n  2. B\n\nEnter to select · ↑/↓ to navigate · Esc to cancel', 'claude-code')).toBe(QUESTION_REASON)
  })
  it('cannot tell without a box', () => expect(inputBoxHoldsText(`❯ hello\n${rule}`)).toBe(false))
})
