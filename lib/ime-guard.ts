/**
 * Japanese, Chinese and Korean are typed through an input method: Enter, Escape and the arrows first choose the
 * characters. Those keys must not reach our handlers, or Enter sends a half-written message. Stopped here once, before
 * any handler; the input method and the text box still get them, and so does xterm, which handles them itself.
 */
export function keepFromHandlers(e: KeyboardEvent): void {
  // 229: Safari says "not composing" for the Enter that confirms
  if (!e.isComposing && e.keyCode !== 229) return
  if ((e.target as Element | null)?.closest?.('.xterm')) return
  e.stopPropagation()
}

export function installImeGuard(): void {
  if (typeof window !== 'undefined') window.addEventListener('keydown', keepFromHandlers, true)
}

/** A shortcut's letter: what was typed or, on a layout without Latin letters (Korean: Ctrl+K types ㅏ), where the key is */
export const isKey = (e: Pick<KeyboardEvent, 'key' | 'code'>, letter: string): boolean =>
  e.key === letter || (/^[^\x00-\x7f]$/.test(e.key) && e.code === `Key${letter.toUpperCase()}`)
