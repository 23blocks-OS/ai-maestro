'use client'

import { useEffect, useRef, useState } from 'react'
import { LogIn } from 'lucide-react'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

export interface LoginCodeResult { ok: boolean; signedIn?: boolean; error?: string; cardId?: string }

interface Props {
  /** hookState.login of a 'login_required' card; null once the sign-in screen is gone */
  login: { url: string; error?: string } | null
  cardId?: string
  /** The server's answer to the last chat:loginCode */
  result: LoginCodeResult | null
  /** Sends chat:loginCode; false when the chat socket is closed */
  onSubmit: (code: string) => boolean
  onDismiss: () => void
}

/**
 * Claude Code's sign-in screen (/login), read from the pane (lib/pane-login.mjs). The URL Ink wraps in the terminal is
 * a whole link here, and the code the browser shows is typed into the pane by the server (chat:loginCode).
 */
export default function LoginCard({ login, cardId, result, onSubmit, onDismiss }: Props) {
  const t = useT()
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const signedIn = !login && !!result?.ok

  useEffect(() => { setBusy(false) }, [result, login?.error])
  const dismiss = useRef(onDismiss)
  dismiss.current = onDismiss
  useEffect(() => {
    if (!signedIn) return
    const timer = setTimeout(() => dismiss.current(), 8000)
    return () => clearTimeout(timer)
  }, [signedIn])

  if (signedIn) {
    return (
      <div className="flex justify-start">
        <div className="rounded-2xl px-4 py-2 bg-emerald-900/30 border border-emerald-700/40 text-emerald-200 text-xs">{t('Signed in')}</div>
      </div>
    )
  }
  if (!login) return null

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(login.url)
    } catch {
      // Plain http on the local network has no clipboard API
      const area = document.createElement('textarea')
      area.value = login.url
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      document.execCommand('copy')
      document.body.removeChild(area)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const error = result && !result.ok && result.cardId === cardId ? serverText(result.error) : login.error

  return (
    <div className="flex justify-start" data-testid="login-card">
      <div className="max-w-[92%] min-w-0 w-full sm:w-[28rem]">
        <form
          className="rounded-2xl px-4 py-3 bg-sky-900/30 border border-sky-600/50 text-sky-100"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            const c = code.trim()
            if (busy || !c) return
            if (onSubmit(c)) { setBusy(true); setCode('') }
          }}
        >
          <div className="flex items-center gap-2 mb-2">
            <LogIn className="w-4 h-4 text-sky-300 flex-shrink-0" />
            <span className="text-xs font-medium text-sky-300">{t('Claude Code needs you to sign in')}</span>
          </div>
          <p className="text-xs text-sky-100/80 mb-2">{t('Open the sign-in page, sign in, then paste the code it shows.')}</p>
          <div className="flex flex-wrap gap-2 mb-3">
            <a
              href={login.url}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
            >
              {t('Open sign-in page')}
            </a>
            <button type="button" onClick={copy} className="px-3 py-1.5 rounded-md bg-gray-700/60 hover:bg-gray-600/60 text-gray-100 text-xs">
              {copied ? t('Copied') : t('Copy link')}
            </button>
          </div>
          <label className="block text-[11px] text-sky-300/80 mb-0.5" htmlFor={`login-code-${cardId ?? ''}`}>{t('Paste the code here')}</label>
          <div className="flex gap-2">
            <input
              id={`login-code-${cardId ?? ''}`}
              className="flex-1 min-w-0 rounded-md bg-gray-950/60 border border-gray-700 px-2 py-1.5 text-sm font-mono text-gray-100 focus:outline-none focus:ring-1 focus:ring-sky-500"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <button type="submit" disabled={busy || !code.trim()} className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-medium">
              {busy ? t('Sending...') : t('Send')}
            </button>
          </div>
          {error && <p className="mt-2 text-xs text-red-300 break-words">{error}</p>}
        </form>
      </div>
    </div>
  )
}
