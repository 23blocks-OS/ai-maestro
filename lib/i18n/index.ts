/**
 * The interface in other languages (docs/SPEC-LANGUAGES.md). The English text is the key:
 *
 *   const t = useT()
 *   t('Wake {name}', { name })        a missing translation shows the English
 *   t.n(count, '{n} task', '{n} tasks')
 *   t('Open||verb')                   the note after || tells two meanings apart and is never shown
 *
 * Text in a table outside a component: msg('Ready') there, t(row.label) where it is shown.
 */
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from 'react'
import { LANGUAGES, LANGUAGE_KEY, pickLanguage, type Dictionary } from './languages'

type Vars = Record<string, string | number | boolean | null | undefined>

export interface T {
  (key: string, vars?: Vars): string
  /** A count: `one` for 1, `many` for the rest. {n} is the count. */
  n: (n: number, one: string, many: string, vars?: Vars) => string
  lang: string
  /** For dates and numbers: what English always used here (default: the browser's own), or this language */
  locale: (english?: string) => string | undefined
}

export function makeT(lang: string, dict: Dictionary): T {
  // Like JSX, a null or a boolean shows nothing
  const fill = (text: string, vars?: Vars) =>
    vars ? text.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? (vars[k] == null || typeof vars[k] === 'boolean' ? '' : String(vars[k])) : m)) : text
  const english = (key: string) => key.split('||')[0]
  const plural = new Intl.PluralRules(lang)
  const t = ((key, vars) => {
    const found = dict[key]
    return fill(typeof found === 'string' ? found : english(key), vars)
  }) as T
  t.n = (n, one, many, vars) => {
    const found = dict[many]
    const text = typeof found === 'object' ? found[plural.select(n)] ?? found.other : found
    return fill(text ?? english(n === 1 ? one : many), { n, ...vars })
  }
  t.lang = lang
  t.locale = (en) => (lang === 'en' ? en : (typeof navigator !== 'undefined' && navigator.languages?.find(l => l.split('-')[0] === lang)) || lang)
  return t
}

/** Marks text that t() shows later */
export const msg = <K extends string>(key: K): K => key

/** Puts elements into a sentence: rich(t('Press {key} to send'), { key: <kbd>Enter</kbd> }) */
export function rich(text: string, parts: Record<string, ReactNode>): ReactNode {
  return createElement(Fragment, null, ...text.split(/\{(\w+)\}/).map((s, i) => (i % 2 ? parts[s] : s)))
}

const ENGLISH = makeT('en', {})
let current = ENGLISH
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

/** In a component or hook. The server and the first render are English, so the page hydrates cleanly. */
export const useT = (): T => useSyncExternalStore(subscribe, () => current, () => ENGLISH)

/** Outside React (an event handler in lib/). Never while rendering. */
export const getT = (): T => current

export type LanguageChoice = 'auto' | 'en' | string

export function languageChoice(): LanguageChoice {
  try { return localStorage.getItem(LANGUAGE_KEY) || 'auto' } catch { return 'auto' }
}

async function apply(): Promise<void> {
  const choice = languageChoice()
  const lang = pickLanguage(choice, navigator.languages || [], Object.keys(LANGUAGES))
  if (lang === current.lang) return
  try {
    const next = lang === 'en' ? ENGLISH : makeT(lang, (await LANGUAGES[lang].load()).default)
    if (languageChoice() !== choice) return // changed again while this one loaded
    current = next
    document.documentElement.lang = lang
    listeners.forEach(fn => fn())
  } catch { /* the file did not load: stay in the language shown */ }
}

export function setLanguageChoice(choice: LanguageChoice): void {
  try { localStorage.setItem(LANGUAGE_KEY, choice) } catch { /* private mode */ }
  void apply()
}

/** Resolves when the saved language is on */
export const languageReady: Promise<void> = typeof window === 'undefined' || typeof localStorage === 'undefined' ? Promise.resolve() : apply()
if (typeof window !== 'undefined' && window.addEventListener) {
  // Another tab changed it
  window.addEventListener('storage', e => { if (e.key === LANGUAGE_KEY) void apply() })
}
