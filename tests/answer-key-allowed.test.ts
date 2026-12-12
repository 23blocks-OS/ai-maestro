/**
 * A card's answer key is pressed only while a dialog is on screen: with none, a digit is typed into the
 * agent's input box and Esc interrupts a running turn (reviews of the fallback Yes/No, 2026-12-12).
 * Panes from Claude Code 2.1.346 in a private tmux server.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { answerKeyAllowed } from '@/lib/chat-verify.mjs'

const TALL = fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/claude-2.1.346/tall-dialog.txt'), 'utf8')
// The tall dialog with its options scrolled out of view: only the footer says a dialog is up
const FOOTER_ONLY = TALL.split('\n').filter((l) => !/^\s*(❯\s*)?\d\. /.test(l)).join('\n')
const WORKING = [
  '⏺ Bash(aws iam create-role …)',
  '  ⎿  Running…',
  '✳ Orchestrating… (7m 56s · ↓ 18.6k tokens)',
  '─────────────────────────',
  '❯ ',
  '─────────────────────────',
  '  ⏵⏵ bypass permissions on · 1 shell · esc to interrupt',
].join('\n')
const IDLE = ['⏺ Done.', '─────────────────────────', '❯ ', '─────────────────────────', '  ? for shortcuts'].join('\n')

const USAGE_WAIT = ['⏺ Done.', 'Usage limit reached · continuing automatically at 5:20pm · esc to cancel', '─────', '❯ ', '─────', '  ? for shortcuts'].join('\n')
const QUOTED = ['⏺ The footer reads "esc to cancel" when a dialog is up.', '', '  More text.', '  And more.', '  And more.', '─────', '❯ ', '─────', '  ? for shortcuts'].join('\n')
const fixture = (name: string) => fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/approval', name), 'utf8')

describe('answerKeyAllowed', () => {
  it('takes every option key of the Codex and Copilot approval panes, and Esc', () => {
    for (const [file, program] of [['codex-approval.txt', 'codex'], ['copilot-run-command.txt', 'copilot'], ['copilot-create-file.txt', 'copilot'], ['grok-approval.txt', 'grok']]) {
      for (const k of ['1', '2', '3']) expect(answerKeyAllowed(fixture(file), k, program), `${file} ${k}`).toBe(true)
    }
    for (const file of ['codex-approval.txt', 'copilot-run-command.txt']) expect(answerKeyAllowed(fixture(file), 'Escape', 'codex')).toBe(true)
  })
  it('does not take the usage-limit wait or a quoted footer for a dialog', () => {
    for (const pane of [USAGE_WAIT, QUOTED]) {
      expect(answerKeyAllowed(pane, '1', 'claude-code')).toBe(false)
      expect(answerKeyAllowed(pane, 'Escape', 'claude-code')).toBe(false)
    }
  })
  it('takes a digit or Esc while a dialog is on screen, read or only shown by its footer', () => {
    expect(FOOTER_ONLY).not.toMatch(/1\. Yes/)
    for (const pane of [TALL, FOOTER_ONLY]) {
      expect(answerKeyAllowed(pane, '1', 'claude-code')).toBe(true)
      expect(answerKeyAllowed(pane, 'Escape', 'claude-code')).toBe(true)
    }
  })
  it('never presses Esc into a running turn, nor anything at an idle prompt', () => {
    expect(answerKeyAllowed(WORKING, 'Escape', 'claude-code')).toBe(false)
    expect(answerKeyAllowed(WORKING, '1', 'claude-code')).toBe(false)
    expect(answerKeyAllowed(IDLE, 'Escape', 'claude-code')).toBe(false)
    expect(answerKeyAllowed(IDLE, '1', 'claude-code')).toBe(false)
    expect(answerKeyAllowed('', 'Escape', 'claude-code')).toBe(false)
  })
})

describe('the mode button (Shift+Tab)', () => {
  it('checks the pane for a dialog under the pane lock before it presses Shift+Tab', () => {
    const server = fs.readFileSync(path.join(process.cwd(), 'server.mjs'), 'utf8')
    const branch = server.slice(server.indexOf("parsed.type === 'chat:cycleMode'"), server.indexOf("parsed.type === 'call:said'"))
    const guard = branch.indexOf("answerKeyAllowed(pane, '1', sessionState._program)) return PERMISSION_PENDING_MESSAGE")
    expect(branch).toContain('withPaneLock(sessionName')
    expect(guard).toBeGreaterThan(0)
    expect(branch.indexOf("'BTab'")).toBeGreaterThan(guard)
  })
})
