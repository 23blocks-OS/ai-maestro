'use client'

/**
 * Settings > Email, phase 2: Sign in with Google and Microsoft (docs/design/email-page.md 9.1, services/email-oauth-service.ts).
 *
 * - Google: the person's own app (a guided setup in Google Cloud, values pasted here), then the code flow. The provider
 *   sends the browser back to AI Maestro on 127.0.0.1; a browser on another computer cannot load that, so the person
 *   pastes the address of that tab here.
 * - Microsoft: the project's shared app when it is set (one click), else the person's own (a guided Entra setup). The
 *   device code first; when the organization blocks it, the code flow with the same paste-back.
 *
 * The page never sees a token: it holds the flow's handle, and the connect call turns it into a mailbox.
 */
import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useT, type T } from '@/lib/i18n'
import { call, errorText, jsonInit, card, btnPlain, btnPrimary, input, ErrorBanner } from './EmailSection'
import { copyText } from '@/lib/copy-text'

export type Provider = 'google' | 'microsoft'

/** The flow as the server shows it (never the state, the verifier or a token) */
export interface FlowView {
  flow: string; provider: Provider; method: 'code' | 'device'; status: 'waiting' | 'signed-in' | 'failed'; error?: string
  userCode?: string; verificationUri?: string; interval?: number; authUrl?: string
}

/** Is the browser on the AI Maestro computer? Then the provider's redirect to loopback loads by itself. */
export const browserIsLocal = (hostname: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(hostname)

/** A flow's failure in words */
export function flowErrorText(t: T, error: string | undefined, provider: Provider): string {
  switch (error) {
    case 'declined': return t('The sign-in was cancelled. Nothing was connected.')
    case 'expired': return t('The code expired before the sign-in finished. Start again.')
    case 'blocked': return t('Your organization does not allow sign-in with a code here. Sign in another way.')
    case 'admin-consent': return t('An administrator of your organization must allow this app once (Grant admin consent).')
    case 'client-refused': return provider === 'google'
      ? t('Google does not accept this client ID and secret. Check them, and that the client type is Desktop app.')
      : t('Microsoft does not know this app, or "Allow public client flows" is off. Check the app registration.')
    case 'no-refresh-token': return t('The provider gave no lasting access. Start again and allow access when it asks.')
    case 'network': return t('Could not reach the provider. Check the internet connection of this computer.')
    default: return t('The provider refused the sign-in. Start again.')
  }
}

const GOOGLE_CONSOLE = 'https://console.cloud.google.com/'
const ENTRA = 'https://entra.microsoft.com/'
const M365_ADMIN = 'https://admin.microsoft.com/'
const link = (href: string, text: string) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 underline">
    {text}<ExternalLink className="w-3 h-3" aria-hidden="true" />
  </a>
)

/** The guided setup of the person's own Google app (Google Cloud console, as of 2026) */
export function GoogleSetupGuide({ redirect }: { redirect: string }) {
  const t = useT()
  return (
    <ol className="list-decimal pl-5 space-y-1.5 text-sm text-gray-300">
      <li>{t('Open the Google Cloud console and sign in with an administrator of your Google Workspace:')} {link(GOOGLE_CONSOLE, 'console.cloud.google.com')}</li>
      <li>{t('In the project picker at the top, click New project. Name it (for example "AI Maestro mail") and click Create. Select it.')}</li>
      <li>{t('Open APIs & Services → Library, search for Gmail API, and click Enable.')}</li>
      <li>{t('Open Google Auth Platform → Branding and click Get started. Enter an app name and your email, choose Internal as the audience, and click Create.')}</li>
      <li>{t('Open Data Access → Add or remove scopes. Under Manually add scopes, enter https://mail.google.com/ , click Add to table, then Update and Save.')}</li>
      <li>{t('Open Clients → Create client. Choose the application type Desktop app, name it, and click Create.')}</li>
      <li>{t('Copy the Client ID and the Client secret into the fields below.')}</li>
      <li className="text-gray-400">{t('Google sends you back to {redirect}. A Desktop app allows it; there is nothing to add.', { redirect })}</li>
      <li className="text-gray-400">{t('An Internal app works only for accounts of your own Google Workspace. For a personal gmail.com address, use an app password.')}</li>
    </ol>
  )
}

/** The guided setup of the person's own Microsoft app (Entra admin center, as of 2026) */
export function EntraSetupGuide() {
  const t = useT()
  return (
    <ol className="list-decimal pl-5 space-y-1.5 text-sm text-gray-300">
      <li>{t('Open the Microsoft Entra admin center and sign in as an administrator:')} {link(ENTRA, 'entra.microsoft.com')}</li>
      <li>{t('Open Entra ID → App registrations and click New registration.')}</li>
      <li>{t('Name it (for example "AI Maestro mail"). Supported account types: Accounts in this organizational directory only (Single tenant).')}</li>
      <li>{t('Redirect URI: choose Public client/native (mobile & desktop) and enter http://localhost/api/email/oauth/callback . Click Register.')}</li>
      <li>{t('On the Overview page, copy the Application (client) ID and the Directory (tenant) ID into the fields below.')}</li>
      <li>{t('Open Authentication. Under Advanced settings, set Allow public client flows to Yes, and click Save.')}</li>
      <li>{t('Open API permissions → Add a permission → Microsoft Graph → Delegated permissions. Add IMAP.AccessAsUser.All, SMTP.Send and offline_access. Then click Grant admin consent.')}</li>
    </ol>
  )
}

/** What a Microsoft 365 mailbox needs besides the sign-in */
export function MicrosoftHints() {
  const t = useT()
  return (
    <ul className="list-disc pl-5 space-y-1 text-xs text-gray-400">
      <li>{t('Sending needs SMTP AUTH on for the mailbox, which many organizations turn off. In the Microsoft 365 admin center, open Users → Active users → the mailbox → Mail → Manage email apps, check Authenticated SMTP and IMAP, and click Save.')} {link(M365_ADMIN, 'admin.microsoft.com')}</li>
      <li>{t('If Microsoft says the app needs approval, an administrator signs in once and checks Consent on behalf of your organization, or grants admin consent in Entra.')}</li>
    </ul>
  )
}

interface Props {
  provider: Provider
  /** The project's shared Microsoft app is set: no setup */
  microsoftShared: boolean
  /** The redirect address Google sends back to (shown in the guide) */
  redirect: string
  needsOrg: boolean
  /** Sign in again: the mailbox's address and name; its app is reused */
  mailbox?: { name: string; address: string; sameApp: boolean }
  initialAddress?: string
  /** The connect (or sign in again) call is running */
  busy: boolean
  onSignedIn: (flow: string, address: string, organization: string) => void
  onCancel: () => void
  /** Below the sign-in: the connect call's questions and errors */
  children?: React.ReactNode
  /** Tests start at a step */
  initial?: { flow?: FlowView; local?: boolean }
}

export default function OAuthView({ provider, microsoftShared, redirect, needsOrg, mailbox, initialAddress, busy, onSignedIn, onCancel, children, initial }: Props) {
  const t = useT()
  const [address, setAddress] = useState(mailbox?.address ?? initialAddress ?? '')
  const [org, setOrg] = useState('')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [tenant, setTenant] = useState('')
  const [flow, setFlow] = useState<FlowView | null>(initial?.flow ?? null)
  const [paste, setPaste] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const [local] = useState(() => initial?.local ?? (typeof window !== 'undefined' && browserIsLocal(window.location.hostname)))
  const done = useRef<string | null>(null)
  const name = provider === 'google' ? 'Google' : 'Microsoft'
  // No setup: the shared Microsoft app, or sign in again with the mailbox's own app
  const ownApp = !(mailbox?.sameApp || (provider === 'microsoft' && microsoftShared))

  const start = async (method?: 'code' | 'device') => {
    setError(null)
    setWorking(true)
    const a = await call('/api/email/oauth/start', jsonInit('POST', {
      provider, address: address.trim(), ...(method ? { method } : {}), ...(mailbox ? { mailbox: mailbox.name } : {}),
      ...(ownApp ? { clientId: clientId.trim(), ...(provider === 'google' ? { clientSecret: clientSecret.trim() } : { tenant: tenant.trim() }) } : {}),
    }))
    setWorking(false)
    if (!a.ok) {
      // The organization blocks the device code: the code flow with paste-back instead
      if (a.body?.details?.fallback === 'code' && method !== 'code') { setError(errorText(a)); return start('code') }
      setError(errorText(a))
      return
    }
    // The secret went to the server once; the page keeps nothing of it
    setClientSecret('')
    setFlow(a.body)
    if (a.body.authUrl) window.open(a.body.authUrl, '_blank', 'noopener')
  }

  // Ask the server how the flow is doing: every 2 s for the code flow (the loopback callback finishes it), the device interval for Microsoft
  useEffect(() => {
    if (!flow || flow.status !== 'waiting') return
    const every = flow.method === 'device' ? Math.max(flow.interval ?? 5, 1) * 1000 : 2000
    const timer = setInterval(async () => {
      const a = await call('/api/email/oauth/poll', jsonInit('POST', { flow: flow.flow }))
      if (a.ok) setFlow(f => (f && f.flow === a.body.flow ? { ...f, ...a.body } : f))
      else if (a.status === 404) { setFlow(null); setError(errorText(a)) }
    }, every)
    return () => clearInterval(timer)
  }, [flow?.flow, flow?.status, flow?.method, flow?.interval]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (flow?.status === 'signed-in' && done.current !== flow.flow) {
      done.current = flow.flow
      onSignedIn(flow.flow, address.trim().toLowerCase(), org.trim())
    }
  }, [flow?.status, flow?.flow]) // eslint-disable-line react-hooks/exhaustive-deps

  const sendPaste = async () => {
    if (!flow) return
    setError(null)
    setWorking(true)
    const a = await call('/api/email/oauth/paste', jsonInit('POST', { flow: flow.flow, url: paste }))
    setWorking(false)
    // The pasted address holds a code: it leaves the page with the call
    setPaste('')
    if (a.ok) setFlow(f => (f ? { ...f, ...a.body } : f))
    else setError(errorText(a))
  }

  const ready = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address.trim()) && (!needsOrg || org.trim()) &&
    (!ownApp || (clientId.trim() && (provider === 'google' ? clientSecret.trim() : tenant.trim())))
  const id = (k: string) => `email-oauth-${k}`
  const row = (k: string, label: string, el: React.ReactNode) => (
    <div className="grid sm:grid-cols-[12rem_1fr] gap-x-3 gap-y-1 items-center">
      <label htmlFor={id(k)} className="text-sm text-gray-300">{label}</label>
      <div>{el}</div>
    </div>
  )

  return (
    <section className={`${card} space-y-4`} aria-labelledby={id('title')}>
      <h2 id={id('title')} className="text-base font-semibold text-gray-100">
        {mailbox ? t('Sign in again with {provider}', { provider: name }) : t('Sign in with {provider}', { provider: name })}
      </h2>

      {!flow && (
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (ready) start() }}>
          {row('address', t('Email address'), (
            <input id={id('address')} type="email" required autoComplete="off" spellCheck={false} readOnly={!!mailbox} className={`${input} w-full max-w-sm`}
              value={address} placeholder="desk@acme.example" onChange={e => setAddress(e.target.value)} />
          ))}
          {needsOrg && row('org', t('Organization name'), (
            <input id={id('org')} required autoComplete="off" spellCheck={false} className={`${input} w-full max-w-sm`} value={org} placeholder="acme" onChange={e => setOrg(e.target.value)} />
          ))}
          {ownApp && (
            <>
              <details className="p-3 rounded-lg bg-gray-900/60 border border-gray-700" open>
                <summary className="cursor-pointer text-sm font-medium text-gray-200">
                  {provider === 'google' ? t('Set up your Google app once (about 10 minutes)') : t('Set up your Microsoft app once (about 10 minutes)')}
                </summary>
                <div className="mt-3">{provider === 'google' ? <GoogleSetupGuide redirect={redirect} /> : <EntraSetupGuide />}</div>
              </details>
              {row('client-id', provider === 'google' ? t('Client ID') : t('Application (client) ID'), (
                <input id={id('client-id')} autoComplete="off" spellCheck={false} className={`${input} w-full max-w-md font-mono`} value={clientId} onChange={e => setClientId(e.target.value)}
                  placeholder={provider === 'google' ? '1234567890-abc.apps.googleusercontent.com' : '00000000-0000-0000-0000-000000000000'} />
              ))}
              {provider === 'google'
                ? row('client-secret', t('Client secret'), (
                  <input id={id('client-secret')} type="password" autoComplete="new-password" className={`${input} w-full max-w-md`} value={clientSecret} onChange={e => setClientSecret(e.target.value)} />
                ))
                : row('tenant', t('Directory (tenant) ID'), (
                  <input id={id('tenant')} autoComplete="off" spellCheck={false} className={`${input} w-full max-w-md font-mono`} value={tenant} onChange={e => setTenant(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
                ))}
              {provider === 'google' && <p className="text-xs text-gray-500">{t('The client secret goes to the vault of this computer and is never shown again.')}</p>}
            </>
          )}
          {provider === 'microsoft' && <MicrosoftHints />}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={onCancel} className={btnPlain}>{t('Cancel')}</button>
            <button type="submit" disabled={!ready || working} className={btnPrimary}>{working ? t('Starting…') : t('Sign in with {provider}', { provider: name })}</button>
          </div>
        </form>
      )}

      {flow?.status === 'waiting' && flow.method === 'device' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-200">{t('On any computer or phone, open {url} and type this code:', { url: flow.verificationUri ?? 'https://microsoft.com/devicelogin' })}</p>
          <p className="text-3xl font-mono tracking-widest text-white select-all" aria-label={t('Code to type')}>{flow.userCode}</p>
          <div className="flex flex-wrap items-center gap-3">
            {link(flow.verificationUri ?? 'https://microsoft.com/devicelogin', t('Open the Microsoft sign-in page'))}
            <button type="button" onClick={() => copyText(flow.userCode ?? '').catch(() => {})} className={btnPlain}>{t('Copy the code')}</button>
          </div>
          <p role="status" className="text-sm text-gray-400">{t('Waiting for you to sign in and allow access…')}</p>
          <button type="button" onClick={() => { setFlow(null); start('code') }} className="text-sm text-blue-400 hover:text-blue-300 underline">
            {t('The code does not work? Sign in another way')}
          </button>
        </div>
      )}

      {flow?.status === 'waiting' && flow.method === 'code' && (
        <div className="space-y-3">
          <p className="text-sm text-gray-200">
            {t('A {provider} sign-in tab opened. Sign in as {address} and allow access.', { provider: name, address: address.trim() })}{' '}
            {flow.authUrl && link(flow.authUrl, t('Open it again'))}
          </p>
          {local && <p role="status" className="text-sm text-gray-400">{t('Waiting for {provider} to send you back here…', { provider: name })}</p>}
          <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (paste.trim()) sendPaste() }}>
            <label htmlFor={id('paste')} className={`block text-sm ${local ? 'text-gray-400' : 'text-gray-200'}`}>
              {local
                ? t('If the tab ends on a page that cannot be reached, copy the whole address from its address bar and paste it here:')
                : t('After you allow access, the tab ends on a page that cannot be reached (it points to the AI Maestro computer). Copy the whole address from its address bar and paste it here:')}
            </label>
            <div className="flex flex-wrap gap-2">
              <input id={id('paste')} autoComplete="off" spellCheck={false} className={`${input} flex-1 min-w-[16rem] font-mono`} value={paste}
                placeholder={`${redirect}?code=…&state=…`} onChange={e => setPaste(e.target.value)} />
              <button type="submit" disabled={working || !paste.trim()} className={btnPrimary}>{working ? t('Checking…') : t('Continue')}</button>
            </div>
          </form>
        </div>
      )}

      {flow?.status === 'signed-in' && (
        <p role="status" className="text-sm text-green-300">
          {busy ? t('Signed in. Checking the mailbox… The first time also installs the email service, which can take a minute.') : t('Signed in.')}
        </p>
      )}

      {flow?.status === 'failed' && (
        <div role="alert" className="space-y-2">
          <p className="text-sm text-red-300">{flowErrorText(t, flow.error, provider)}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { setFlow(null); setError(null) }} className={btnPlain}>{t('Start again')}</button>
            {provider === 'microsoft' && flow.method === 'device' && (
              <button type="button" onClick={() => { setFlow(null); start('code') }} className={btnPrimary}>{t('Sign in another way')}</button>
            )}
          </div>
        </div>
      )}

      {error && <ErrorBanner text={error} onDismiss={() => setError(null)} />}
      {children}
      {flow && flow.status !== 'failed' && (
        <div className="flex justify-end"><button type="button" onClick={onCancel} disabled={busy} className={btnPlain}>{t('Cancel')}</button></div>
      )}
    </section>
  )
}
