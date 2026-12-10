/**
 * One check before any chat line is typed into a pane, shared by the dashboard chat (server.mjs) and the REST chat
 * (services/agents-chat-service.ts). Each used to guard one danger only: a shell runs the text (#426), and Enter on
 * a live permission menu answers it.
 */
import { describe, it, expect } from 'vitest'
import { chatPreflight, paneShowsPermission, paneShowsQuestion, BARE_SHELL_MESSAGE, PERMISSION_PENDING_MESSAGE, QUESTION_PENDING_MESSAGE } from '@/lib/chat-verify.mjs'

const claudeMenu = [
  'Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel',
].join('\n')

describe('chatPreflight', () => {
  it('refuses a pane at a shell', () => {
    expect(chatPreflight({ atShell: true, paneText: '', program: 'claude' })).toBe(BARE_SHELL_MESSAGE)
  })

  it('refuses a pane that shows a live permission menu', () => {
    expect(chatPreflight({ atShell: false, paneText: claudeMenu, program: 'claude' })).toBe(PERMISSION_PENDING_MESSAGE)
  })

  it('lets a normal prompt through', () => {
    expect(chatPreflight({ atShell: false, paneText: '> \n  ? for shortcuts', program: 'claude' })).toBeNull()
  })

  it('an unreadable pane is not a prompt', () => {
    expect(paneShowsPermission('', 'claude')).toBe(false)
    expect(paneShowsPermission(undefined as unknown as string, 'claude')).toBe(false)
  })
})

describe('both chat paths use it', () => {
  it('server.mjs and the chat service call chatPreflight', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const root = path.join(__dirname, '..')
    expect(fs.readFileSync(path.join(root, 'server.mjs'), 'utf8')).toContain('chatPreflight({')
    expect(fs.readFileSync(path.join(root, 'services', 'agents-chat-service.ts'), 'utf8')).toContain('chatPreflight({')
  })
})

/** B053. The screens are from Claude Code 2.1.341. */
describe('a question the agent asks', () => {
  const rule = '─'.repeat(60)
  const single = [rule, '  Ask · Colour', '  Which colour?', '', '  ❯ 1. Red', '       A warm red.', '    2. Green', '       A calm green.', '    3. Type something else', '', '  ↑/↓ to navigate · enter to select · esc to cancel', ''].join('\n')
  const several = [rule, '  Ask  Size ✔   Toppings   Submit', '  Which toppings?', '  ❯ 1. [ ] Ham', '    2. [ ] Olives', '    3. [ ] Type something else', '       Next', '  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel'].join('\n')
  const ownWords = [rule, '  Ask · Colour', '  Which colour?', '    1. Red', '    2. Green', '  ❯ 3. purple', '  enter to submit · ctrl+g to edit in VS', '  Code · esc to cancel'].join('\n')
  const picker = ['  ❯ 5.  Haiku', '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel'].join('\n')
  const check = (paneText: string, answering = false) => chatPreflight({ atShell: false, paneText, program: 'claude', answering })

  it('refuses a text that no person typed in the chat: the question would take it as the answer', () => {
    for (const pane of [single, several, ownWords, picker]) expect(check(pane)).toBe(QUESTION_PENDING_MESSAGE)
  })

  it('lets what a person types in the chat through: it is their answer', () => {
    for (const pane of [single, several, ownWords]) expect(check(pane, true)).toBeNull()
  })

  it('a permission menu stays a permission, also for a person in the chat', () => {
    expect(check(claudeMenu, true)).toBe(PERMISSION_PENDING_MESSAGE)
  })

  it('is over when the prompt is back below it, and the same words in the conversation are not one', () => {
    const prompt = [rule, '❯ ', rule, '  ⏸ manual mode on · ? for shortcuts'].join('\n')
    expect(paneShowsQuestion(`${single}\n⏺ Answered: Red\n${prompt}`)).toBe(false)
    expect(paneShowsQuestion(`⏺ Press esc to cancel.\n${prompt}`)).toBe(false)
    expect(paneShowsQuestion('✶ Working… (20s · esc to interrupt)')).toBe(false)
  })
})
