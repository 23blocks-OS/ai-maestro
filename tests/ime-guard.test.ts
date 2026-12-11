/** Enter that confirms a Japanese, Chinese or Korean word must not send the message (lib/ime-guard.ts) */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { installImeGuard, isKey, keepFromHandlers } from '@/lib/ime-guard'

const stopped = (e: { isComposing?: boolean; keyCode?: number; inTerminal?: boolean }) => {
  const stopPropagation = vi.fn()
  const preventDefault = vi.fn()
  keepFromHandlers({ isComposing: false, keyCode: 13, key: 'Enter', stopPropagation, preventDefault, target: { closest: () => (e.inTerminal ? {} : null) }, ...e } as unknown as KeyboardEvent)
  expect(preventDefault).not.toHaveBeenCalled() // the input method still needs the key
  return stopPropagation.mock.calls.length > 0
}

describe('keys of an input method', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('do not reach our handlers while it composes', () => expect(stopped({ isComposing: true })).toBe(true))
  it('nor the Enter that confirms in Safari', () => expect(stopped({ keyCode: 229 })).toBe(true))
  it('a plain Enter does', () => expect(stopped({})).toBe(false))
  it('the terminal gets them: xterm handles input methods itself', () => expect(stopped({ isComposing: true, inTerminal: true })).toBe(false))
  it('is installed for every page, before any other handler (capture)', () => {
    const addEventListener = vi.fn()
    vi.stubGlobal('window', { addEventListener })
    installImeGuard()
    expect(addEventListener).toHaveBeenCalledWith('keydown', keepFromHandlers, true)
  })
})

it('a shortcut works on a Korean layout, and follows the letter on a Latin one', () => {
  expect(isKey({ key: 'k', code: 'KeyK' }, 'k')).toBe(true)
  expect(isKey({ key: 'ㅏ', code: 'KeyK' }, 'k')).toBe(true)
  expect(isKey({ key: 'k', code: 'KeyV' }, 'k')).toBe(true) // Dvorak
  expect(isKey({ key: 't', code: 'KeyK' }, 'k')).toBe(false)
})
