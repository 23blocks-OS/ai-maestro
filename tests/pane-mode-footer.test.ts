import { describe, it, expect } from 'vitest'
import { splitPaneAtInput, paneSubmitted, paneStaged } from '@/lib/notification-service'
import { paneInputEmpty } from '@/lib/pane-readback.mjs'

// Claude Code 2.1.x: the mode footer sits below the input box
const FOOTER = '  ⏵⏵ auto mode on (shift+tab to cycle)'
const box = (text: string) => ['  Earlier output.', '', '─────────────────────', `❯ ${text}`, '─────────────────────', FOOTER].join('\n')

describe('the ⏵⏵ mode footer is not the input box', () => {
  it('text stuck in the box reads as staged, not submitted', () => {
    const pane = box('deploy the fix')
    expect(splitPaneAtInput(pane).input).toContain('deploy the fix')
    expect(paneStaged(pane, 'deploy the fix')).toBe(true)
    expect(paneSubmitted(pane, 'deploy the fix')).toBe(false)
  })
  it('an empty box with the footer below reads as empty', () => {
    expect(paneInputEmpty(box(''))).toBe(true)
  })
  it('submitted text above an empty box still reads as submitted', () => {
    const pane = ['❯ deploy the fix', '', '● On it.', '', '─────────────────────', '❯ ', '─────────────────────', FOOTER].join('\n')
    expect(paneSubmitted(pane, 'deploy the fix')).toBe(true)
    expect(paneStaged(pane, 'deploy the fix')).toBe(false)
  })
})
