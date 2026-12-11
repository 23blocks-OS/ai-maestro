/**
 * The interface in other languages (docs/SPEC-LANGUAGES.md). The English text is the key:
 *
 *   const t = useT()                  in a component or hook; getT() in a helper
 *   t('Wake {name}', { name })        a missing translation shows the English
 *   t.n(count, '{n} task', '{n} tasks')
 *   t('Open||verb')                   the note after || tells two meanings apart and is never shown
 *
 * Text in a table outside a component: msg('Ready') there, t(row.label) where it is shown.
 * This file has the React part; code the server also runs imports languages.ts.
 */
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react'
import { ENGLISH, getT, subscribe, type T } from './languages'

export { getT, languageChoice, languageReady, LANGUAGES, msg, setLanguageChoice, type T } from './languages'

/** The server and the first render are English, so the page hydrates cleanly; then the chosen language */
export const useT = (): T => useSyncExternalStore(subscribe, getT, () => ENGLISH)

/** Puts elements into a sentence: rich(t('Press {key} to send'), { key: <kbd>Enter</kbd> }) */
export function rich(text: string, parts: Record<string, ReactNode>): ReactNode {
  return createElement(Fragment, null, ...text.split(/\{(\w+)\}/).map((s, i) => (i % 2 ? parts[s] : s)))
}
