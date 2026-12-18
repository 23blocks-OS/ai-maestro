/**
 * Claude Code menus with no numbers, answered with Up/Down and Enter (the worktree trust dialog, 2026-12-18).
 * The card must carry the real labels and answerBy: 'arrows'; the answer moves the selector and never types a digit.
 */
import { describe, it, expect } from 'vitest'
import { parsePermissionMenu } from '@/lib/pane-permission.mjs'
import { answerArrowMenu, paneShowsPermission, chatPreflight, PERMISSION_PENDING_MESSAGE, ARROW_MENU_NOT_ANSWERED, ARROW_MENU_STILL_SHOWN, CARD_CHANGED_MESSAGE } from '@/lib/chat-verify.mjs'

// As captured from a live 48-column pane (Claude Code wraps the path and the question)
const TRUST = [
  '⏺ Bash(git checkout -q main && git pull -q)',
  '  ⎿  Waiting…',
  '',
  '────────────────────────────────────────────────',
  ' Claude Code wants to use a worktree of:',
  '',
  ' /Users/acme/agents/sam/repos/crabm',
  ' ail-platform',
  '',
  " You haven't trusted this repository. Is this a",
  ' directory you created or one you trust?',
  " Claude Code'll be able to read, edit, and",
  ' execute files here.',
  '',
  ' Security guide',
  '',
  " ❯ No, don't use it",
  '   Yes, trust this repository',
  '',
  ' enter to confirm · esc to cancel',
  '',
].join('\n')

const three = (sel: number) => [
  ' Pick a theme',
  '',
  ...['Dark mode', 'Light mode', 'Light mode (colorblind-friendly)'].map((l, i) => (i === sel ? ` ❯ ${l}` : `   ${l}`)),
  '',
  ' Enter to select · ↑/↓ to navigate · Esc to cancel',
].join('\n')

const INPUT_BOX = ['────────────────', '❯ hello there', '────────────────', '  ? for shortcuts'].join('\n')

describe('parsePermissionMenu: menus without numbers', () => {
  it('reads the trust dialog with its labels, the selected index and the question', () => {
    const card = parsePermissionMenu(TRUST)!
    expect(card.answerBy).toBe('arrows')
    expect(card.selectedIndex).toBe(0)
    expect(card.options).toEqual([
      { key: '1', label: "No, don't use it", value: 'no' },
      { key: '2', label: 'Yes, trust this repository', value: 'yes' },
    ])
    expect(card.message).toBe('Is this a directory you created or one you trust?')
    expect(card.screen.header).toBe('Claude Code wants to use a worktree of:')
  })

  it('reads a 3-option menu and the selector in the middle', () => {
    const top = parsePermissionMenu(three(0))!
    expect(top.options.map((o: any) => o.label)).toEqual(['Dark mode', 'Light mode', 'Light mode (colorblind-friendly)'])
    expect(parsePermissionMenu(three(1))!.selectedIndex).toBe(1)
    expect(parsePermissionMenu(three(2))!.selectedIndex).toBe(2)
  })

  it('is no card once the agent spoke below it, or the input box is back', () => {
    expect(parsePermissionMenu(TRUST.replace(' enter to confirm · esc to cancel', '⏺ Done.\n enter to confirm · esc to cancel'))).toBeNull()
    expect(parsePermissionMenu(`${TRUST}\n${INPUT_BOX}`)).toBeNull()
  })

  it('does not take a bulleted list, a ❯ line in the conversation or the input box for a menu', () => {
    expect(parsePermissionMenu(['⏺ Two ways:', '  ❯ Refactor X', '    Rewrite Y', '', INPUT_BOX].join('\n'))).toBeNull()
    expect(parsePermissionMenu(['⏺ Options:', '  - a', '  - b', '', ' enter to confirm · esc to cancel'].join('\n'))).toBeNull()
    expect(parsePermissionMenu(INPUT_BOX)).toBeNull()
    // a multi-select list: Enter there submits instead of picking the row
    expect(parsePermissionMenu([' ❯ [ ] Alpha', '   [x] Beta', '', ' Enter to select · Esc to cancel'].join('\n'))).toBeNull()
    expect(parsePermissionMenu(['❯ hello', '  there', '', '  continuing automatically at 3:45pm · esc to cancel'].join('\n'))).toBeNull()
  })

  it('leaves numbered menus to the numbered parser', () => {
    const card = parsePermissionMenu(['Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'].join('\n'))!
    expect(card.answerBy).toBeUndefined()
    expect(card.options.map((o: any) => o.key)).toEqual(['1', '2'])
  })

  it('holds chat text back: Enter would answer the menu', () => {
    expect(paneShowsPermission(TRUST, 'claude')).toBe(true)
    expect(chatPreflight({ atShell: false, paneText: TRUST, program: 'claude', answering: true })).toBe(PERMISSION_PENDING_MESSAGE)
  })
})

/** A fake pane: the selector moves on Up/Down, Enter closes the menu. Records every key pressed. */
function fakePane(start: number, opts: { stuck?: boolean, enterIgnored?: boolean, swapAfterFirstMove?: boolean } = {}) {
  let sel = start
  let open = true
  let swapped = false
  const pressed: string[] = []
  return {
    pressed,
    capture: () => (!open ? INPUT_BOX : swapped ? TRUST : three(sel)),
    press: (key: string) => {
      pressed.push(key)
      if (key === 'Enter') { if (!opts.enterIgnored) open = false; return }
      if (opts.stuck) return
      sel = Math.max(0, Math.min(2, sel + (key === 'Down' ? 1 : -1)))
      if (opts.swapAfterFirstMove) swapped = true
    },
  }
}

describe('answerArrowMenu', () => {
  it('moves down to the choice, then presses Enter; never a digit', async () => {
    const pane = fakePane(0)
    expect(await answerArrowMenu('3', pane)).toEqual({ ok: true })
    expect(pane.pressed).toEqual(['Down', 'Down', 'Enter'])
  })

  it('moves up from the middle', async () => {
    const pane = fakePane(1)
    expect(await answerArrowMenu('1', pane)).toEqual({ ok: true })
    expect(pane.pressed).toEqual(['Up', 'Enter'])
  })

  it('presses only Enter when the choice is already selected', async () => {
    const pane = fakePane(1)
    expect(await answerArrowMenu('2', pane)).toEqual({ ok: true })
    expect(pane.pressed).toEqual(['Enter'])
  })

  it('presses no Enter when the selector did not reach the choice', async () => {
    const pane = fakePane(0, { stuck: true })
    expect(await answerArrowMenu('2', pane)).toEqual({ ok: false, error: ARROW_MENU_NOT_ANSWERED })
    expect(pane.pressed).toEqual(['Down'])
  })

  it('refuses a key that is not an option, or a pane without such a menu', async () => {
    const pane = fakePane(0)
    expect((await answerArrowMenu('4', pane)).ok).toBe(false)
    expect((await answerArrowMenu('y', pane)).ok).toBe(false)
    expect((await answerArrowMenu('1', { capture: () => INPUT_BOX, press: () => { throw new Error('no key') } })).ok).toBe(false)
    expect(pane.pressed).toEqual([])
  })

  it('reports a menu still on screen after Enter, and presses Enter once only', async () => {
    const pane = fakePane(0, { enterIgnored: true })
    expect(await answerArrowMenu('1', pane)).toEqual({ ok: false, error: ARROW_MENU_STILL_SHOWN })
    expect(pane.pressed).toEqual(['Enter'])
  }, 10_000)

  it('stops when another menu replaces the one checked, before any further key', async () => {
    const pane = fakePane(0, { swapAfterFirstMove: true })
    expect(await answerArrowMenu('3', pane)).toEqual({ ok: false, error: CARD_CHANGED_MESSAGE })
    expect(pane.pressed).toEqual(['Down'])
  })

  it('stops after one key when the live screen is not the menu the caller checked', async () => {
    const pane = fakePane(0)
    expect(await answerArrowMenu('2', pane, TRUST)).toEqual({ ok: false, error: CARD_CHANGED_MESSAGE })
    expect(pane.pressed).toEqual(['Down'])
  })
})
