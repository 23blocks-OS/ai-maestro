/** Languages beside English. To add one: a JSON file here and a line below (docs/SPEC-LANGUAGES.md). */

/** English text → its translation, or the plural forms (Intl.PluralRules names) for text that counts something */
export type Dictionary = Record<string, string | Record<string, string>>

/** draft: not finished. Missing texts show in English and fail no test, and only a person who picks it sees it */
export const LANGUAGES: Record<string, { name: string; draft?: boolean; load: () => Promise<{ default: Dictionary }> }> = {
  es: { name: 'Español', load: () => import('./es.json') as Promise<{ default: Dictionary }> },
  ja: { name: '日本語', draft: true, load: () => import('./ja.json') as Promise<{ default: Dictionary }> },
  ko: { name: '한국어', draft: true, load: () => import('./ko.json') as Promise<{ default: Dictionary }> },
}

export const LANGUAGE_KEY = 'aimaestro-language'
const ALL = Object.keys(LANGUAGES)
export const FINISHED = ALL.filter(code => !LANGUAGES[code].draft)

/** The language to show: one of `available` if a person chose it, one of `finished` from the browser. Plain old JavaScript: it also runs as text, in the page's first script (LANGUAGE_SCRIPT). */
export function pickLanguage(saved: string | null, browser: readonly string[], available: string[], finished: string[]): string {
  if (saved === 'en' || (saved && available.indexOf(saved) >= 0)) return saved
  for (let i = 0; i < browser.length; i++) {
    const code = browser[i].split('-')[0].toLowerCase()
    if (code === 'en' || finished.indexOf(code) >= 0) return code
  }
  return 'en'
}

/**
 * Runs before the first paint. The server always renders English, so in another language the page stays hidden until
 * its text is ready (LanguageReady in components/Providers.tsx), or for 3 seconds if something fails.
 */
export const LANGUAGE_SCRIPT = `try{var h=document.documentElement,l=(${pickLanguage})(localStorage.getItem('${LANGUAGE_KEY}'),navigator.languages||[],${JSON.stringify(ALL)},${JSON.stringify(FINISHED)});if(l!=='en'){h.lang=l;h.setAttribute('data-language-wait','');setTimeout(function(){h.removeAttribute('data-language-wait')},3000)}}catch(e){}`

/** Marks English text that t() shows somewhere else. Here, so that code the server also runs can import it. */
export const msg = <K extends string>(key: K): K => key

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

export const ENGLISH = makeT('en', {})
let current = ENGLISH
const listeners = new Set<() => void>()
export const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }

/** Outside a component: a helper function, an event handler in lib/ */
export const getT = (): T => current

export type LanguageChoice = 'auto' | 'en' | string

export function languageChoice(): LanguageChoice {
  try { return localStorage.getItem(LANGUAGE_KEY) || 'auto' } catch { return 'auto' }
}

async function apply(): Promise<void> {
  const choice = languageChoice()
  const lang = pickLanguage(choice, navigator.languages || [], ALL, FINISHED)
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
