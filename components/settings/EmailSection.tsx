'use client'

/**
 * Settings > Email (F170, docs/design/email-page.md section 1): connect shared mailboxes (a password, or Sign in with
 * Google or Microsoft), pick an agent per address, and move each address Off → Trial → Live. Reads and writes this
 * host only, through /api/email/*. A password goes to the server once, in the Connect or Change password call, and is
 * never read back or shown; a sign-in's token never reaches the page at all.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Mail, RefreshCw, X } from 'lucide-react'
import { useT, getT, rich } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'
import { useAgents } from '@/hooks/useAgents'
import type { AgentView } from '@/types/agent'
import type { EmailStateView, MailboxCheck } from '@/services/email-gateway-service'
import MailboxView from './EmailMailbox'
import OAuthView, { type Provider } from './EmailOAuth'

// ---------- calling the API ----------

type Fetch = (url: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>
export interface ApiAnswer { ok: boolean; status: number; body: any }

export async function call(url: string, init?: RequestInit, fetchFn: Fetch = fetch): Promise<ApiAnswer> {
  try {
    const res = await fetchFn(url, init)
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) }
  } catch (e) {
    return { ok: false, status: 0, body: { message: (e as Error).message } }
  }
}
export const jsonInit = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
export const errorText = (a: ApiAnswer) => serverText(a.body?.message || a.body?.error || getT()('HTTP {status}', { status: a.status }))

// ---------- the agents a person can pick (spec 1.3) ----------

/**
 * far: attachments do not reach the agent: it lives in its own machine, or on another host while the gateway has no
 * AMP attachments (G10, "attachments-amp": the gateway fetches from the other hosts' AI Maestro)
 */
export interface AgentOption { name: string; host: string; far: boolean }

export function agentOptions(agents: AgentView[], attachmentsAmp = false): AgentOption[] {
  const seen = new Set<string>()
  const out: AgentOption[] = []
  for (const a of agents) {
    if (!a.name || a.kind === 'assistant' || a.registrationStatus === 'pending' || seen.has(a.name)) continue
    seen.add(a.name)
    out.push({ name: a.name, host: a.hostName || a.hostId || '', far: (a.isSelf === false && !attachmentsAmp) || a.deployment?.type === 'cloud' })
  }
  return out.sort((x, y) => x.name.localeCompare(y.name))
}

// ---------- connect (spec 1.2) ----------

export interface ConnectForm {
  address: string
  password: string
  username: string
  imapHost: string
  imapPort: string
  smtpHost: string
  smtpPort: string
  organization: string
  authservId?: string
  /** A finished Sign in with Google or Microsoft: the flow's handle, instead of a password */
  oauthFlow?: string
}

export type ConnectOutcome =
  | { kind: 'connected'; mailbox: string; check: MailboxCheck }
  | { kind: 'choose-authserv'; choices: string[] }
  | { kind: 'confirm-unreachable'; hosts: string[] }
  | { kind: 'needs-org'; message: string }
  | { kind: 'vault'; message: string }
  | { kind: 'error'; message: string; field?: string; code?: string }

/** What the page does with the answer of POST /api/email/mailboxes */
export function connectOutcome(a: ApiAnswer): ConnectOutcome {
  const b = a.body || {}
  if (a.ok) return { kind: 'connected', mailbox: b.mailbox, check: b.check }
  if (b.error === 'precondition_failed' && b.field === 'authservId' && Array.isArray(b.details?.choices)) return { kind: 'choose-authserv', choices: b.details.choices }
  if (b.error === 'precondition_failed' && b.field === 'ignoreUnreachableHosts') return { kind: 'confirm-unreachable', hosts: b.details?.unreachable ?? [] }
  if (b.error === 'organization_not_set') return { kind: 'needs-org', message: errorText(a) }
  if (b.details?.vault === true) return { kind: 'vault', message: errorText(a) }
  return { kind: 'error', message: errorText(a), field: b.field, code: b.details?.code }
}

export function connectBody(f: ConnectForm, needsOrg: boolean, once: { ignoreUnreachableHosts?: boolean } = {}): Record<string, unknown> {
  return {
    address: f.address.trim(), username: f.username.trim() || f.address.trim(),
    // A sign-in: the server knows the provider's servers
    ...(f.oauthFlow ? { oauthFlow: f.oauthFlow } : {
      password: f.password, imap: { host: f.imapHost.trim(), port: Number(f.imapPort) }, smtp: { host: f.smtpHost.trim(), port: Number(f.smtpPort) },
    }),
    ...(needsOrg ? { organization: f.organization.trim() } : {}),
    ...(f.authservId ? { authservId: f.authservId } : {}),
    ...(once.ignoreUnreachableHosts ? { ignoreUnreachableHosts: true } : {}),
  }
}

const emptyForm = (): ConnectForm => ({ address: '', password: '', username: '', imapHost: '', imapPort: '993', smtpHost: '', smtpPort: '465', organization: '' })
const GOOGLE_APP_PASSWORD_HELP = 'https://support.google.com/accounts/answer/185833'

export const card = 'bg-gray-800/50 rounded-xl border border-gray-700 p-5'
export const btn = 'px-3 py-1.5 text-sm rounded-lg transition-all disabled:opacity-50'
export const btnPrimary = `${btn} bg-blue-600 hover:bg-blue-500 text-white`
export const btnPlain = `${btn} bg-gray-700 hover:bg-gray-600 text-gray-200`
export const btnDanger = `${btn} bg-red-600 hover:bg-red-500 text-white`
export const input = 'px-3 py-1.5 text-sm rounded-lg bg-gray-900 border border-gray-700 text-gray-100 placeholder-gray-600 focus:outline-none focus:border-blue-500'

export function ErrorBanner({ text, onDismiss, children }: { text: string; onDismiss?: () => void; children?: React.ReactNode }) {
  const t = useT()
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 p-4 mb-6 bg-red-500/10 border border-red-500/30 rounded-lg text-red-300">
      <AlertCircle className="w-5 h-5 flex-shrink-0" />
      <span className="flex-1 min-w-0">{text}</span>
      {children}
      {onDismiss && (
        <button onClick={onDismiss} className="hover:text-red-200" aria-label={t('Dismiss')}>
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  )
}

// ---------- first visit (spec 1.1, "Which setup fits") ----------

interface ChoicesProps { view: EmailStateView; busy: string | null; onConnect: () => void; onInstall: () => void; onSignIn: (p: Provider) => void; onCancel?: () => void }

/** The ways to connect (spec 1.1): the sign-in buttons need a gateway with "oauth"; the password form is always there */
export function ConnectChoices({ view, busy, onConnect, onInstall, onSignIn, onCancel }: ChoicesProps) {
  const t = useT()
  const installed = view.gateway.state !== 'not-installed'
  const oauth = view.gateway.features?.oauth === true
  const signIn = (p: Provider, label: string, hint: string) => (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={!oauth || busy !== null} onClick={() => onSignIn(p)} className={oauth ? btnPrimary : btnPlain}>{label}</button>
      <span className="text-xs text-gray-500">{oauth ? hint : t('(needs a newer email service)')}</span>
    </div>
  )
  return (
    <div className={`${card} mb-6 space-y-3`}>
      {signIn('google', t('Sign in with Google'), t('Google Workspace. A one-time setup of your own Google app, about 10 minutes.'))}
      {signIn('microsoft', t('Sign in with Microsoft'), view.gateway.microsoftShared
        ? t('Microsoft 365 and Outlook.com. One click.')
        : t('Microsoft 365. A one-time setup of your own Microsoft app, about 10 minutes.'))}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={onConnect} disabled={busy !== null} className={btnPrimary}>
          {t('Other provider, or Google with an app password')}
        </button>
        {!installed && (
          <button type="button" onClick={onInstall} disabled={busy !== null} className={btnPlain}>
            {busy === 'install' ? t('Installing the email service…') : t('Install the email service')}
          </button>
        )}
        {onCancel && <button type="button" onClick={onCancel} className={`${btnPlain} ml-auto`}>{t('Cancel')}</button>}
      </div>
    </div>
  )
}

export function FirstVisit(props: Omit<ChoicesProps, 'onCancel'>) {
  const t = useT()
  return (
    <>
      <ConnectChoices {...props} />
      <p className="text-sm text-gray-300 mb-2">{t('Nothing reads your mail until you turn an address on. Every address starts in Trial: Trial shows what would arrive, and delivers nothing.')}</p>
      <p className="text-sm text-gray-300 mb-6">{t('This mailbox is for your agents. If a person must read an address, use a group or a separate account.')}</p>
      <section className={card} aria-labelledby="email-setup-fits">
        <h2 id="email-setup-fits" className="text-base font-semibold text-gray-100 mb-2">{t('Which setup fits')}</h2>
        <ul className="list-disc pl-5 space-y-1 text-sm text-gray-300">
          <li>{t('Agents write with people for one company, at human volume: one shared mailbox with an alias per agent. This page sets it up.')}</li>
          <li>{t('A person must also read or write the address: use a group or a separate account, not this mailbox.')}</li>
          <li>{t('Cold outreach: its own subdomain and its own mailbox, never your main domain.')}</li>
          <li>{t('Notifications, receipts and forms at volume: a transactional service on a subdomain (file setup for now).')}</li>
          <li>{t('Addresses that only receive (forms, alerts, intake): an inbound webhook on a subdomain (coming later).')}</li>
        </ul>
      </section>
    </>
  )
}

// ---------- the connect form (spec 1.2) ----------

export interface Servers { provider: string | null; microsoft: boolean; sendNeedsStartTls: boolean }

interface ConnectViewProps {
  form: ConnectForm
  servers: Servers | null
  needsOrg: boolean
  busy: boolean
  outcome: ConnectOutcome | null
  onChange: (f: Partial<ConnectForm>) => void
  /** Looks the servers up; answers what it filled in, or null when the address is not one yet */
  onAddressDone: () => Promise<{ servers: Servers; fill: Partial<ConnectForm> } | null>
  onSubmit: (extra?: Partial<ConnectForm>, once?: { ignoreUnreachableHosts?: boolean }) => void
  onCancel: () => void
  onFileVault: () => void
  /** The gateway signs in with Microsoft: a Microsoft address goes there instead */
  onMicrosoft?: () => void
}

export function ConnectView({ form, servers, needsOrg, busy, outcome, onChange, onAddressDone, onSubmit, onCancel, onFileVault, onMicrosoft }: ConnectViewProps) {
  const t = useT()
  // null: open by itself for a provider we do not know (the servers are the person's to type)
  const [showServers, setShowServers] = useState<boolean | null>(null)
  const [missingServers, setMissingServers] = useState(false)
  const open = showServers ?? (servers !== null && !servers.provider)
  const microsoft = servers?.microsoft === true
  const google = servers?.provider === 'google'
  const askOrg = needsOrg || outcome?.kind === 'needs-org'
  const field = (id: string, label: string, el: React.ReactNode, hint?: string) => (
    <div className="grid sm:grid-cols-[10rem_1fr] gap-x-3 gap-y-1 items-center">
      <label htmlFor={id} className="text-sm text-gray-300">{label}</label>
      <div>{el}{hint && <p id={`${id}-hint`} className="text-xs text-gray-500 mt-1">{hint}</p>}</div>
    </div>
  )
  return (
    <form
      className={`${card} space-y-4`}
      aria-labelledby="email-connect-title"
      onSubmit={async e => {
        e.preventDefault()
        // Enter before the address field lost focus: look the provider up first
        const looked = servers ? null : await onAddressDone()
        if ((servers ?? looked?.servers)?.microsoft) return
        const f = { ...form, ...looked?.fill }
        // An unknown provider: the person fills in the servers first
        if (!f.imapHost.trim() || !f.smtpHost.trim()) { setShowServers(true); setMissingServers(true); return }
        onSubmit(looked?.fill)
      }}
    >
      <h2 id="email-connect-title" className="text-base font-semibold text-gray-100">{t('Connect a mailbox')}</h2>
      {field('email-address', t('Email address'), (
        <input id="email-address" type="email" required autoComplete="off" spellCheck={false} className={`${input} w-full max-w-sm`}
          value={form.address} placeholder="desk@acme.example" onChange={e => onChange({ address: e.target.value })} onBlur={onAddressDone} />
      ))}
      {microsoft ? (
        <div role="status" className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-sm">
          <p className="font-medium">{t('Microsoft mailboxes need Sign in with Microsoft.')}</p>
          {onMicrosoft ? (
            <>
              <p>{t('Microsoft 365 and Outlook.com no longer accept passwords for mail programs.')}</p>
              <button type="button" onClick={onMicrosoft} className={`${btnPrimary} mt-2`}>{t('Sign in with Microsoft')}</button>
            </>
          ) : <p>{t('Microsoft 365 and Outlook.com no longer accept passwords for mail programs. Sign in with Microsoft needs a newer email service.')}</p>}
        </div>
      ) : (
        <>
          {field('email-password', t('Password'), (
            <input id="email-password" type="password" required autoComplete="new-password" className={`${input} w-full max-w-sm`}
              aria-describedby="email-password-hint" value={form.password} onChange={e => onChange({ password: e.target.value })} />
          ), t('An app password for Google, Yahoo, iCloud, Fastmail…'))}
          {google && (
            <p className="text-xs text-gray-400">
              {t('Google offers app passwords only with 2-Step Verification on, and many Workspace admins turn app passwords off.')}{' '}
              <a href={GOOGLE_APP_PASSWORD_HELP} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 underline">
                {t('How to make an app password for Google')}
              </a>
            </p>
          )}
          {askOrg && field('email-org', t('Organization name'), (
            <input id="email-org" required autoComplete="off" spellCheck={false} className={`${input} w-full max-w-sm`} aria-describedby="email-org-hint"
              value={form.organization} placeholder="acme" onChange={e => onChange({ organization: e.target.value })} />
          ), t('This AI Maestro has no organization name yet. Use lower-case letters, digits and hyphens.'))}
          <div>
            <button type="button" aria-expanded={open} aria-controls="email-servers" onClick={() => setShowServers(!open)} className="text-sm text-gray-300 hover:text-white">
              {open ? '▾' : '▸'} {t('Server settings')} <span className="text-xs text-gray-500">{t('(filled in for you when we know your provider)')}</span>
            </button>
            <div id="email-servers" hidden={!open} className="mt-3 space-y-3">
              {missingServers && (!form.imapHost.trim() || !form.smtpHost.trim()) && (
                <p role="alert" className="text-sm text-amber-300">{t('We do not know this provider. Enter its incoming and outgoing servers.')}</p>
              )}
              {field('email-imap-host', t('Incoming (IMAP)'), (
                <span className="flex flex-wrap gap-2">
                  <input id="email-imap-host" autoComplete="off" spellCheck={false} className={input} value={form.imapHost} onChange={e => onChange({ imapHost: e.target.value })} />
                  <input aria-label={t('Incoming port')} type="number" min={1} max={65535} className={`${input} w-24`} value={form.imapPort} onChange={e => onChange({ imapPort: e.target.value })} />
                </span>
              ))}
              {field('email-smtp-host', t('Outgoing (SMTP)'), (
                <span className="flex flex-wrap gap-2">
                  <input id="email-smtp-host" autoComplete="off" spellCheck={false} className={input} value={form.smtpHost} onChange={e => onChange({ smtpHost: e.target.value })} />
                  <input aria-label={t('Outgoing port')} type="number" min={1} max={65535} className={`${input} w-24`} value={form.smtpPort} onChange={e => onChange({ smtpPort: e.target.value })} />
                </span>
              ))}
              {field('email-username', t('User name'), (
                <input id="email-username" autoComplete="off" spellCheck={false} className={`${input} w-full max-w-sm`} aria-describedby="email-username-hint"
                  value={form.username} placeholder={form.address} onChange={e => onChange({ username: e.target.value })} />
              ), t('Usually the email address'))}
            </div>
          </div>
          {servers?.sendNeedsStartTls && !servers.microsoft && (
            <p className="text-xs text-amber-300">{t('This provider sends only on port 587, which the email service cannot use yet: your agents can receive mail, not send it.')}</p>
          )}
        </>
      )}

      <OutcomeView outcome={outcome} authservId={form.authservId} busy={busy} onAuthserv={c => onChange({ authservId: c })} onRetry={onSubmit} onFileVault={onFileVault} />

      <div className="flex flex-wrap items-center justify-end gap-2">
        {busy && <span role="status" className="text-sm text-gray-400 mr-auto">{t('Connecting… The first time also installs the email service, which can take a minute.')}</span>}
        <button type="button" onClick={onCancel} disabled={busy} className={btnPlain}>{t('Cancel')}</button>
        <button type="submit" disabled={busy || microsoft} className={btnPrimary}>{t('Connect')}</button>
      </div>
    </form>
  )
}

/** The connect call's answer when it is not "connected": a question for the person, or the error (password and sign-in alike) */
export function OutcomeView({ outcome, authservId, busy, onAuthserv, onRetry, onFileVault }: {
  outcome: ConnectOutcome | null; authservId?: string; busy: boolean; onAuthserv: (c: string) => void
  onRetry: (extra?: Partial<ConnectForm>, once?: { ignoreUnreachableHosts?: boolean }) => void; onFileVault: () => void
}) {
  const t = useT()
  if (!outcome) return null
  if (outcome.kind === 'error' || outcome.kind === 'needs-org') return <ErrorBanner text={outcome.message} />
  if (outcome.kind === 'vault') return (
    <ErrorBanner text={outcome.message}>
      <button type="button" onClick={onFileVault} disabled={busy} className={btnPlain}>{t('Use the encrypted file store')}</button>
    </ErrorBanner>
  )
  if (outcome.kind === 'choose-authserv') return (
    <fieldset className="p-3 rounded-lg bg-gray-900/60 border border-gray-700 space-y-2">
      <legend className="text-sm text-gray-200 px-1">{t('Which server checks your incoming mail?')}</legend>
      {outcome.choices.map(c => (
        <label key={c} className="flex items-center gap-2 text-sm text-gray-300">
          <input type="radio" name="email-authserv" value={c} checked={authservId === c} onChange={() => onAuthserv(c)} />
          <span className="font-mono">{c}</span>
        </label>
      ))}
      <button type="button" disabled={busy || !authservId} onClick={() => onRetry()} className={btnPrimary}>{t('Connect with this one')}</button>
    </fieldset>
  )
  if (outcome.kind === 'confirm-unreachable') return (
    <div role="alertdialog" aria-labelledby="email-unreachable" className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-2">
      <p id="email-unreachable" className="text-sm text-amber-200">
        {t('Could not ask {hosts} whether this mailbox is connected there. If it is, every mail would arrive twice.', { hosts: outcome.hosts.join(', ') })}
      </p>
      <button type="button" autoFocus disabled={busy} onClick={() => onRetry({}, { ignoreUnreachableHosts: true })} className={btnPrimary}>{t('Connect anyway')}</button>
    </div>
  )
  return null
}

// ---------- the check result (spec 1.2 step 4) ----------

interface CheckViewProps {
  address: string
  check: MailboxCheck
  agents: AgentOption[]
  picks: Record<string, string>
  defaultAgent: string
  busy: boolean
  onPick: (address: string, agent: string) => void
  onAdd: (address: string) => void
  onDefault: (agent: string) => void
  onContinue: () => void
}

export function CheckView({ address, check, agents, picks, defaultAgent, busy, onPick, onAdd, onDefault, onContinue }: CheckViewProps) {
  const t = useT()
  const [extra, setExtra] = useState('')
  const listed = new Set(check.addresses.map(a => a.address))
  const added = Object.keys(picks).filter(a => !listed.has(a))
  const rows = [...check.addresses, ...added.map(a => ({ address: a, count: 0 }))]
  return (
    <section className={`${card} space-y-4`} aria-labelledby="email-check-title">
      <div>
        <h2 id="email-check-title" className="flex items-center gap-2 text-base font-semibold text-green-300">
          <CheckCircle2 className="w-5 h-5" /> {t('Connected to {address}', { address })}
        </h2>
        <p className="text-sm text-gray-400 mt-1">
          {[
            check.inboxCount !== null ? t.n(check.inboxCount, 'Inbox: {n} message', 'Inbox: {n} messages') : null,
            check.spamFolder ? t('Spam folder found') : null,
            check.authservIds.length ? t("Your provider's mail check: {id}", { id: check.authservIds.join(', ') }) : null,
          ].filter(Boolean).join(' · ')}
        </p>
      </div>
      <p className="text-sm text-gray-200">{t('We found these addresses in your recent mail. Pick an agent for each one:')}</p>
      <ul className="space-y-2">
        {rows.map(r => (
          <li key={r.address} className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-gray-100 min-w-[14rem]">{r.address}</span>
            {r.count > 0 && <span className="text-xs text-gray-500">{t.n(r.count, '({n} mail)', '({n} mails)')}</span>}
            <AgentSelect label={t('Agent for {address}', { address: r.address })} value={picks[r.address] ?? ''} options={agents} empty={t('Not now')} onChange={v => onPick(r.address, v)} />
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-3 pt-2 border-t border-gray-700">
          <span className="text-sm text-gray-100 min-w-[14rem]">
            {t('All other mail')}
            <span className="block text-xs text-gray-500">{t('Mail to an address not listed above, and mail that reached you only by Bcc')}</span>
          </span>
          <AgentSelect label={t('Agent for all other mail')} value={defaultAgent} options={agents} empty={t('Pick an agent')} onChange={onDefault} />
        </li>
      </ul>
      <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (extra.trim()) { onAdd(extra.trim().toLowerCase()); setExtra('') } }}>
        <input aria-label={t('Address to add')} type="email" autoComplete="off" className={input} placeholder={`quotes@${address.split('@')[1] ?? 'acme.example'}`} value={extra} onChange={e => setExtra(e.target.value)} />
        <button type="submit" className={btnPlain}>{t('+ Add an address')}</button>
      </form>
      <p className="text-xs text-gray-500">{t('Mail that reaches an address only by Bcc names no address, so it always goes to All other mail.')}</p>
      <p className="text-xs text-gray-500">{t('Every address starts in Trial. The email service starts once All other mail has an agent; it stays Off until you turn it on.')}</p>
      <div className="flex justify-end">
        <button type="button" onClick={onContinue} disabled={busy} className={btnPrimary}>{busy ? t('Saving…') : t('Continue')}</button>
      </div>
    </section>
  )
}

// ---------- shared small controls ----------

export function AgentSelect({ label, value, options, empty, onChange, disabled }: {
  label: string; value: string; options: AgentOption[]; empty?: string; onChange: (v: string) => void; disabled?: boolean
}) {
  const t = useT()
  // Before the agent list arrives nothing is "not found"
  const known = !value || !options.length || options.some(o => o.name === value)
  return (
    <select aria-label={label} value={value} disabled={disabled} onChange={e => onChange(e.target.value)} className={`${input} max-w-xs`}>
      {(empty || !value) && <option value="">{empty ?? t('Pick an agent')}</option>}
      {value && !options.some(o => o.name === value) && <option value={value}>{known ? value : t('{name} (not found)', { name: value })}</option>}
      {options.map(o => (
        <option key={o.name} value={o.name}>
          {o.far ? t('{name} · {host}, no attachments yet', { name: o.name, host: o.host }) : o.host ? t('{name} · {host}', { name: o.name, host: o.host }) : o.name}
        </option>
      ))}
    </select>
  )
}

// ---------- the page ----------

export default function EmailSection() {
  const t = useT()
  const { agents: allAgents } = useAgents()
  const [view, setView] = useState<EmailStateView | null>(null)
  const agents = agentOptions(allAgents, view?.gateway.features?.attachmentsAmp === true)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [mode, setMode] = useState<'home' | 'choose' | 'connect' | 'oauth' | 'check'>('home')
  const [provider, setProvider] = useState<Provider>('google')
  const [form, setForm] = useState<ConnectForm>(emptyForm)
  const [servers, setServers] = useState<Servers | null>(null)
  const [outcome, setOutcome] = useState<ConnectOutcome | null>(null)
  const [checked, setChecked] = useState<{ mailbox: string; address: string; check: MailboxCheck } | null>(null)
  const [picks, setPicks] = useState<Record<string, string>>({})
  const [defaultAgent, setDefaultAgent] = useState('')
  const seq = useRef(0)
  // A load error is cleared by the next good load; an action's error stays until dismissed or the next action
  const loadFailed = useRef(false)
  // The servers the page filled in, and the address they are for (spec 1.2)
  const suggested = useRef<{ imapHost: string; smtpHost: string }>({ imapHost: '', smtpHost: '' })
  const addressNow = useRef('')

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    const a = await call('/api/email')
    if (mine !== seq.current) return
    setLoading(false)
    if (a.ok) {
      setView(a.body)
      if (loadFailed.current) { loadFailed.current = false; setError(null) }
    } else {
      loadFailed.current = true
      setError(errorText(a))
    }
  }, [])

  useEffect(() => {
    load()
    // Spec 2.7: the status every 30 s while the page is open
    const timer = setInterval(load, 30_000)
    return () => clearInterval(timer)
  }, [load])

  const run = async (key: string, job: () => Promise<ApiAnswer | null>): Promise<ApiAnswer | null> => {
    setBusy(key)
    seq.current++
    try {
      const a = await job()
      loadFailed.current = false
      if (a && !a.ok) setError(errorText(a))
      else setError(null)
      return a
    } finally {
      setBusy(null)
      load()
    }
  }

  // The servers for the address's domain (spec 1.2): filled in only while the person has not typed their own
  // A host the page filled in for an earlier address is replaced, so a password never goes to the old provider
  const lookupServers = async (): Promise<{ servers: Servers; fill: Partial<ConnectForm> } | null> => {
    const address = form.address.trim()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return null
    const a = await call(`/api/email/servers?address=${encodeURIComponent(address)}`)
    // An answer for an address that is no longer in the field is dropped
    if (!a.ok || addressNow.current !== address) return null
    const sv: Servers = { provider: a.body.provider, microsoft: a.body.microsoft === true, sendNeedsStartTls: a.body.sendNeedsStartTls === true }
    const ours = (typed: string, was: string) => !typed.trim() || typed === was
    const fill: Partial<ConnectForm> = {}
    if (ours(form.imapHost, suggested.current.imapHost)) Object.assign(fill, a.body.imap ? { imapHost: a.body.imap.host, imapPort: String(a.body.imap.port) } : { imapHost: '' })
    if (ours(form.smtpHost, suggested.current.smtpHost)) Object.assign(fill, a.body.smtp ? { smtpHost: a.body.smtp.host, smtpPort: String(a.body.smtp.port) } : { smtpHost: '' })
    suggested.current = { imapHost: a.body.imap?.host ?? '', smtpHost: a.body.smtp?.host ?? '' }
    setServers(sv)
    setForm(f => ({ ...f, ...fill }))
    return { servers: sv, fill }
  }

  const connect = async (extra: Partial<ConnectForm> = {}, once: { ignoreUnreachableHosts?: boolean } = {}) => {
    const f = { ...form, ...extra }
    setForm(f)
    setBusy('connect')
    seq.current++
    const a = await call('/api/email/mailboxes', jsonInit('POST', connectBody(f, !view?.organization, once)))
    const o = connectOutcome(a)
    setBusy(null)
    // A sign-in that the server dropped (expired, refused, used): sign in again from the start
    if (f.oauthFlow && o.kind === 'error') setForm(x => ({ ...x, oauthFlow: undefined }))
    if (o.kind === 'connected') {
      // The password is in the vault now: nothing of it stays in the page
      setForm(emptyForm())
      suggested.current = { imapHost: '', smtpHost: '' }
      setOutcome(null)
      setChecked({ mailbox: o.mailbox, address: f.address.trim().toLowerCase(), check: o.check })
      setPicks(Object.fromEntries(o.check.addresses.map(x => [x.address, ''])))
      setMode('check')
    } else {
      // A refused password is never good again: clear it so the next try takes a new one
      if (o.kind === 'error' && (o.code === 'login-refused' || o.field === 'password')) setForm(x => ({ ...x, password: '' }))
      setOutcome(o)
    }
    load()
  }

  const fileVault = async () => {
    const a = await run('vault', () => call('/api/email/vault-store', jsonInit('POST', { backend: 'file' })))
    if (a?.ok) connect()
  }

  const finishCheck = async () => {
    if (!checked) return
    const base = `/api/email/mailboxes/${encodeURIComponent(checked.mailbox)}/addresses`
    const a = await run('continue', async () => {
      for (const [address, agent] of Object.entries(picks)) {
        if (!agent) continue
        const a = await call(`${base}/${encodeURIComponent(address)}`, jsonInit('PUT', { agent }))
        if (!a.ok) return a
      }
      // Last: with All other mail set the mailbox is complete and the email service starts once
      return defaultAgent ? call(`${base}/default`, jsonInit('PUT', { agent: defaultAgent })) : null
    })
    // A refused save keeps the picks on screen, with the error above
    if (a && !a.ok) return
    setMode('home')
    setChecked(null)
  }

  const cancelConnect = () => { setForm(emptyForm()); setOutcome(null); setServers(null); suggested.current = { imapHost: '', smtpHost: '' }; addressNow.current = ''; setMode('home') }
  const signIn = (p: Provider) => { setProvider(p); setOutcome(null); setMode('oauth') }
  const choices = { view: view!, busy, onConnect: () => setMode('connect'), onInstall: () => run('install', () => call('/api/email/install', { method: 'POST' })), onSignIn: signIn }
  const mailboxes = view?.mailboxes ?? []
  return (
    <div className="p-8 max-w-5xl">
      <div className="flex items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-white mb-1"><Mail className="w-6 h-6" /> {t('Email')}</h1>
          <p className="text-gray-400">{t('Connect a mailbox so your agents can read and answer email.')}</p>
        </div>
        <div className="flex items-center gap-3">
          {view && <span className="text-sm text-gray-400">{t('Host: {host}', { host: view.host })}</span>}
          <button onClick={load} disabled={loading} className="flex items-center gap-2 px-3 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg transition-all disabled:opacity-50">
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            {t('Refresh')}
          </button>
        </div>
      </div>

      {error && <ErrorBanner text={error} onDismiss={() => setError(null)} />}

      {!view ? (
        <p className="text-gray-400">{loading ? t('Loading…') : null}</p>
      ) : mode === 'check' && checked ? (
        <CheckView
          address={checked.address} check={checked.check} agents={agents} picks={picks} defaultAgent={defaultAgent} busy={busy === 'continue'}
          onPick={(address, agent) => setPicks(p => ({ ...p, [address]: agent }))}
          onAdd={address => setPicks(p => ({ ...p, [address]: p[address] ?? '' }))}
          onDefault={setDefaultAgent}
          onContinue={finishCheck}
        />
      ) : mode === 'oauth' ? (
        <OAuthView
          key={provider} provider={provider} microsoftShared={view.gateway.microsoftShared === true} redirect={view.gateway.oauthRedirect} needsOrg={!view.organization}
          initialAddress={form.address} busy={busy === 'connect'}
          onSignedIn={(flow, address, organization) => connect({ address, organization, oauthFlow: flow, username: '', authservId: undefined })}
          onCancel={cancelConnect}
        >
          <OutcomeView outcome={outcome} authservId={form.authservId} busy={busy === 'connect'} onAuthserv={c => setForm(x => ({ ...x, authservId: c }))} onRetry={connect} onFileVault={fileVault} />
        </OAuthView>
      ) : mode === 'connect' ? (
        <ConnectView
          form={form} servers={servers} needsOrg={!view.organization} busy={busy === 'connect' || busy === 'vault'} outcome={outcome}
          onChange={f => {
            if (f.address === undefined) { setForm(x => ({ ...x, ...f })); return }
            // Another address: what was found or chosen for the old one does not hold
            addressNow.current = f.address.trim()
            setForm(x => ({ ...x, ...f, authservId: undefined }))
            setServers(null)
            setOutcome(null)
          }}
          onAddressDone={lookupServers}
          onSubmit={connect}
          onCancel={cancelConnect}
          onFileVault={fileVault}
          onMicrosoft={view.gateway.features?.oauth ? () => signIn('microsoft') : undefined}
        />
      ) : mode === 'choose' ? (
        <ConnectChoices {...choices} onCancel={() => setMode('home')} />
      ) : mailboxes.length ? (
        <div className="space-y-10">
          {mailboxes.map((mb, i) => <MailboxView key={mb.name} view={view} mailbox={mb} agents={agents} busy={busy} run={run} hostWide={i === 0} />)}
          <button type="button" onClick={() => setMode('choose')} disabled={busy !== null} className={btnPlain}>{t('+ Connect another mailbox')}</button>
        </div>
      ) : (
        <FirstVisit {...choices} />
      )}

      {view && !(mode === 'check' && checked) && (
        <div className="mt-6">
          <GatewayCard view={view} busy={busy} run={run} />
        </div>
      )}
      {view && (
        <p className="mt-4 text-xs text-gray-500">
          {rich(t('A mail gateway that runs on another computer asks to join in {link}; approve it there.'), {
            link: <a href="/settings?section=registrations" className="text-blue-400 hover:text-blue-300 underline">{t('Registrations')}</a>,
          })}
        </p>
      )}
    </div>
  )
}

// ---------- the email service card (spec 2.2) ----------

type Run = (key: string, job: () => Promise<ApiAnswer | null>) => Promise<ApiAnswer | null>

export function GatewayCard({ view, busy, run }: { view: EmailStateView; busy: string | null; run: Run }) {
  const t = useT()
  const g = view.gateway
  const [result, setResult] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const stateWords: Record<string, string> = {
    'not-installed': t('Not installed'), installing: t('Installing'), stopped: t('Stopped'), starting: t('Starting'), running: t('Running'), failing: t('Keeps stopping'),
  }
  const update = async () => {
    const a = await run('update', () => call('/api/email/update', { method: 'POST' }))
    if (a?.ok) setResult(a.body.rolledBack ? t('The update did not answer healthy, so {version} runs again.', { version: a.body.version }) : t('Updated to {version}.', { version: a.body.version }))
  }
  const installFile = async (file: File) => {
    const a = await run('install-file', () => call('/api/email/install/file', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }))
    if (a?.ok) setResult(t('Installed {version}.', { version: a.body.version }))
  }
  return (
    <section className={card} aria-labelledby="email-service-title">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="email-service-title" className="text-base font-semibold text-gray-100">{t('Email service')}</h2>
        <span className={`text-sm ${g.state === 'running' ? 'text-green-400' : g.state === 'failing' ? 'text-red-400' : 'text-gray-400'}`}>{stateWords[g.state] ?? g.state}</span>
        {g.version && <span className="text-xs text-gray-500">{t('Version {version}', { version: g.version })}</span>}
        <div className="ml-auto flex flex-wrap gap-2">
          {g.state !== 'not-installed' && view.mailboxes.length > 0 && (
            <button type="button" onClick={() => run('restart', () => call('/api/email/restart', jsonInit('POST', {})))} disabled={busy !== null} className={btnPlain}>
              {busy === 'restart' ? t('Restarting…') : t('Restart')}
            </button>
          )}
          <button type="button" onClick={() => fileRef.current?.click()} disabled={busy !== null} className={btnPlain}>
            {busy === 'install-file' ? t('Installing…') : t('Install from file')}
          </button>
          <input ref={fileRef} type="file" accept=".mjs,application/octet-stream" className="hidden" aria-label={t('Install from file')}
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) installFile(f) }} />
        </div>
      </div>
      {!g.nodeOk && <p className="mt-2 text-sm text-red-300">{t('The email service needs Node 22.23.4 or later (this is {version})', { version: g.nodeVersion })}</p>}
      {g.updateAvailable && g.pinned && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-gray-300">
          <span>{t('An update for the email service is ready: {version}', { version: g.pinned.version })}</span>
          <button type="button" onClick={update} disabled={busy !== null} className={btnPrimary}>{busy === 'update' ? t('Updating… up to 2 minutes') : t('Update')}</button>
          {g.pinned.stateFormatChange && <span className="text-xs text-amber-300">{t('This update changes how the email service keeps its records: if it fails, it cannot go back by itself.')}</span>}
        </div>
      )}
      {g.state === 'not-installed' && g.pinned && (
        <p className="mt-2 text-xs text-gray-500 [overflow-wrap:anywhere]">
          {t('No internet on this host? Download {url} on another computer (SHA-256 {sha}), then use Install from file.', { url: g.pinned.url, sha: g.pinned.sha256 })}
        </p>
      )}
      {g.state === 'failing' && g.lastLines?.length ? (
        <details className="mt-2">
          <summary className="text-xs text-gray-400 cursor-pointer">{t('Last lines of its log')}</summary>
          <pre className="mt-1 p-2 text-xs text-gray-400 bg-gray-900 rounded overflow-x-auto">{g.lastLines.join('\n')}</pre>
        </details>
      ) : null}
      {result && <p role="status" className="mt-2 text-sm text-gray-300">{result}</p>}
    </section>
  )
}
