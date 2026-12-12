/**
 * An agent's ordinary reply with a numbered list and "Would you like to proceed" is not a menu: a live Claude Code
 * dialog ends with its footer. Before the fix the reply showed a question card and the mode button refused.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { parsePermissionMenu } from '@/lib/pane-permission.mjs'
import { answerKeyAllowed } from '@/lib/chat-verify.mjs'

const INPUT_BOX = ['', '─────────────────────────', '❯ ', '─────────────────────────', '  ⏵⏵ accept edits on (shift+tab to cycle)']

const REPLY = [
  '⏺ Two options:',
  '  1. Refactor X',
  '  2. Rewrite Y',
  '  Would you like to proceed with 1 or 2?',
  ...INPUT_BOX,
].join('\n')

const TALL = fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/claude-2.1.346/tall-dialog.txt'), 'utf8')

// AskUserQuestion, Claude Code 2.1.346
const QUESTION = [
  '⏺ I need one decision first.',
  '',
  '─────────────────────────',
  ' ☐ Approach',
  '',
  'Which approach should we take?',
  '',
  '❯ 1. Refactor X',
  '     Keep the public API',
  '  2. Rewrite Y',
  '     Start over',
  '  3. Type something.',
  '─────────────────────────',
  '  4. Chat about this',
  '',
  '↑/↓ to navigate · enter to select · esc to cancel',
].join('\n')

// Plan approval, Claude Code 2.1.346
const PLAN = [
  ' Claude has written up a plan and is ready to execute. Would you like to proceed?',
  '',
  ' ❯ 1. Yes, and use auto mode',
  '   2. Yes, manually approve edits',
  '   3. No, keep planning',
  '',
  ' ctrl+g to edit in Vim · ~/.claude/plans/acme-plan.md · esc to cancel',
  '──────────────────────────────── Next steps ─',
].join('\n')

describe('a reply is not a menu', () => {
  it('rejects a numbered reply that asks "Would you like to proceed"', () => {
    expect(parsePermissionMenu(REPLY)).toBeNull()
  })

  it('lets the mode button through on that reply', () => {
    expect(answerKeyAllowed(REPLY, '1', 'claude')).toBe(false)
  })

  it('still reads the real dialogs: tool approval, question, plan', () => {
    for (const pane of [TALL, QUESTION, PLAN]) {
      const card = parsePermissionMenu(pane)
      expect(card).not.toBeNull()
      expect(card!.options[0].key).toBe('1')
    }
    expect(parsePermissionMenu(QUESTION)!.options.map((o: any) => o.label)).toEqual(['Refactor X', 'Rewrite Y', 'Type something.', 'Chat about this'])
    expect(parsePermissionMenu(PLAN)!.options).toHaveLength(3)
  })

  it('reads a dialog by its footer alone, with no ❯ selector in view', () => {
    const noSelector = QUESTION.replace('❯ 1.', '  1.')
    expect(parsePermissionMenu(noSelector)).not.toBeNull()
  })
})
