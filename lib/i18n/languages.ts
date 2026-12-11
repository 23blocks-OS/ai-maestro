/** Languages beside English. To add one: a JSON file here and a line below (docs/SPEC-LANGUAGES.md). */

/** English text → its translation, or the plural forms (Intl.PluralRules names) for text that counts something */
export type Dictionary = Record<string, string | Record<string, string>>

export const LANGUAGES: Record<string, { name: string; load: () => Promise<{ default: Dictionary }> }> = {
  es: { name: 'Español', load: () => import('./es.json') as Promise<{ default: Dictionary }> },
}

export const LANGUAGE_KEY = 'aimaestro-language'

/** The language to show. Plain old JavaScript: it also runs as text, in the page's first script (LANGUAGE_SCRIPT). */
export function pickLanguage(saved: string | null, browser: readonly string[], available: string[]): string {
  if (saved === 'en' || (saved && available.indexOf(saved) >= 0)) return saved
  for (let i = 0; i < browser.length; i++) {
    const code = browser[i].split('-')[0].toLowerCase()
    if (code === 'en' || available.indexOf(code) >= 0) return code
  }
  return 'en'
}

/**
 * Runs before the first paint. The server always renders English, so in another language the page stays hidden until
 * its text is ready (LanguageReady in components/Providers.tsx), or for 3 seconds if something fails.
 */
export const LANGUAGE_SCRIPT = `try{var h=document.documentElement,l=(${pickLanguage})(localStorage.getItem('${LANGUAGE_KEY}'),navigator.languages||[],${JSON.stringify(Object.keys(LANGUAGES))});if(l!=='en'){h.lang=l;h.setAttribute('data-language-wait','');setTimeout(function(){h.removeAttribute('data-language-wait')},3000)}}catch(e){}`
