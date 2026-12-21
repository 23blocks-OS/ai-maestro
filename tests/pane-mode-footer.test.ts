import { describe, it, expect } from 'vitest'
import { splitPaneAtInput, paneSubmitted, paneStaged } from '@/lib/notification-service'
import { paneInputEmpty, clearInputPlan } from '@/lib/pane-readback.mjs'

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

// What a TUI draws under its box was counted as input: clearInputPlan then saw "a person's text" next to ours
describe('clearing staged text looks only at the box, not at what is drawn under it', () => {
  const RULE = '─'.repeat(40)
  const STATUS = '  my-agent  ~/work  ctx 12%'
  const pane = (boxLines: string[], under: string[] = [STATUS, FOOTER]) => ['● Ready.', '', RULE, ...boxLines, RULE, ...under].join('\n')

  it('a staged line is all ours: cleared with the usual margin', () => {
    const msg = 'deploy the fix'
    expect(clearInputPlan(pane([`❯ ${msg}`]), msg)).toEqual({ key: 'BSpace', repeat: msg.length + 16, preexisting: false })
    expect(clearInputPlan(pane([`❯ ${msg}`], [FOOTER]), msg)).toMatchObject({ preexisting: false })
  })

  it('a staged message of several lines is cleared, not left in the box', () => {
    const msg = 'first line of the message\nsecond line'
    const plan = clearInputPlan(pane(['❯ first line of the message', '  second line']), msg)
    expect(plan.preexisting).toBe(false)
    expect(plan.repeat).toBeGreaterThan(0)
  })

  it("a person's text in the box before ours is still seen (B015)", () => {
    const msg = 'deploy the fix'
    expect(clearInputPlan(pane([`❯ half a thought ${msg}`]), msg)).toEqual({ key: 'BSpace', repeat: msg.length, preexisting: true })
    const two = 'first line\nsecond line'
    expect(clearInputPlan(pane(['❯ half a thought first line', '  second line']), two)).toMatchObject({ repeat: 0, preexisting: true })
  })

  it('the older boxed input ends at its bottom border', () => {
    const msg = 'deploy the fix'
    const p = ['╭' + RULE + '╮', `│ > ${msg}`, '╰' + RULE + '╯', '  ? for shortcuts'].join('\n')
    expect(clearInputPlan(p, msg)).toMatchObject({ preexisting: false })
  })

  it('a box drawn without a closing rule ends at the mode footer', () => {
    const msg = 'deploy the fix'
    expect(clearInputPlan(['● Ready.', RULE, `❯ ${msg}`, FOOTER].join('\n'), msg)).toMatchObject({ preexisting: false })
  })

  it('a shell has no box: text after ours on the pane still counts, as before', () => {
    const msg = 'echo hi'
    expect(clearInputPlan(['$ ls', 'a.txt', `$ ${msg}`, 'more'].join('\n'), msg)).toMatchObject({ preexisting: true })
  })

  it('the readback itself is unchanged: staged is staged, with a status line and the footer under the box', () => {
    const p = pane(['❯ [#3bk2096t] [MESSAGE] a long subject that wraps', '  onto a second line'])
    expect(paneStaged(p, 'that wraps onto a second line')).toBe(true)
    expect(paneSubmitted(p, '[#3bk2096t]')).toBe(false)
    expect(splitPaneAtInput(p).input).toContain(STATUS)
  })
})
