/**
 * The page the provider's redirect lands on (GET /api/email/oauth/callback, F170 phase 2). It says one thing and links
 * nowhere: the address bar holds the code, so the page sends no referrer and nothing of the request is shown back.
 */
import { LANGUAGES, FINISHED, makeT, pickLanguage, type T } from '@/lib/i18n/languages'

export type CallbackOutcome = 'signed-in' | 'failed' | 'declined' | 'unknown'

async function serverT(acceptLanguage: string | null): Promise<T> {
  const browser = (acceptLanguage || '').split(',').map(p => p.split(';')[0].trim()).filter(Boolean).slice(0, 10)
  const lang = pickLanguage(null, browser, Object.keys(LANGUAGES), FINISHED)
  const dict = lang === 'en' ? {} : (await LANGUAGES[lang].load()).default
  return makeT(lang, dict)
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

export async function callbackPage(outcome: CallbackOutcome, acceptLanguage: string | null): Promise<string> {
  const t = await serverT(acceptLanguage)
  const [title, text] = outcome === 'signed-in'
    ? [t('Signed in'), t('You can close this tab and go back to the Email page of AI Maestro. It continues by itself.')]
    : outcome === 'declined'
      ? [t('Sign-in cancelled'), t('Nothing was connected. Go back to the Email page of AI Maestro to try again.')]
      : outcome === 'failed'
        ? [t('Sign-in failed'), t('The provider did not give AI Maestro access. Go back to the Email page of AI Maestro and start again.')]
        : [t('This sign-in is not waiting here'), t('If you started it on another computer, copy the whole address from the address bar of this tab and paste it into the Email page where you started.')]
  return `<!DOCTYPE html><html lang="${esc(t.lang)}"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#111827;color:#e5e7eb;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}main{max-width:32rem;padding:2rem}h1{font-size:1.25rem}</style>
</head><body><main><h1>${esc(title)}</h1><p>${esc(text)}</p></main></body></html>`
}
