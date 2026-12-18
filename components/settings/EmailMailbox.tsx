'use client'

/**
 * Settings > Email, the mailbox page (docs/design/email-page.md 1.3 to 1.6, 1.9, 2.7): status, limits, the address
 * table (agent, Receive Off/Trial/Live, Send after the From test), one address's sender name and copies, the
 * mailbox-wide rules phase 1 writes, password change, Disconnect, and the change log.
 */
import { Fragment, useState } from 'react'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'
import type { EmailStateView } from '@/services/email-gateway-service'
import type { EmailAddressSettings, EmailChange, ReceiveMode, SendMode } from '@/types/email'
import { AgentSelect, call, errorText, jsonInit, card, btnPlain, btnPrimary, btnDanger, input, type AgentOption, type ApiAnswer } from './EmailSection'
import OAuthView from './EmailOAuth'

export type MailboxData = EmailStateView['mailboxes'][number]
type Run = (key: string, job: () => Promise<ApiAnswer | null>) => Promise<ApiAnswer | null>

// ---------- pure helpers (tested) ----------

/** The limits line (spec 1.3): each part with its warning at 80 % of a known daily cap */
export function limitParts(l: MailboxData['limits']): { key: 'sends' | 'recipients' | 'read' | 'connections'; n: number; cap: number | null; warn: boolean }[] {
  const out: ReturnType<typeof limitParts> = []
  const at80 = (n: number, cap: number | null) => cap !== null && cap > 0 && n >= cap * 0.8
  if (l.sendsToday !== null) out.push({ key: 'sends', n: l.sendsToday, cap: l.sendCap, warn: at80(l.sendsToday, l.sendCap) })
  if (l.recipientsToday !== null) out.push({ key: 'recipients', n: l.recipientsToday, cap: l.recipientsCap, warn: at80(l.recipientsToday, l.recipientsCap) })
  if (l.mbReadToday !== null) out.push({ key: 'read', n: l.mbReadToday, cap: l.mbReadCap, warn: at80(l.mbReadToday, l.mbReadCap) })
  out.push({ key: 'connections', n: l.connectionsUsed, cap: l.connectionsCap, warn: false })
  return out
}

export type SendTest = { state: 'testing' } | { state: 'done'; passed: boolean; from: string | null; sentCopy: string | null } | { state: 'error'; message: string }

/** Why the Send switch cannot be turned on now, or null. With gateway G5 (sendMode) Send no longer needs Receive Live. */
export function sendBlocked(a: EmailAddressSettings, mb: MailboxData, sendMode = false): 'receive' | 'starttls' | null {
  if (mb.sendNeedsStartTls) return 'starttls'
  if (a.receive !== 'live' && !sendMode) return 'receive'
  return null
}

/** The Send switch's position: G5's mode, else phase 1's On/Off */
export const sendModeOf = (a: EmailAddressSettings): SendMode => a.sendMode ?? (a.send ? 'live' : 'off')

// ---------- the view ----------

interface Props {
  view: EmailStateView
  mailbox: MailboxData
  agents: AgentOption[]
  busy: string | null
  run: Run
  /** The host-wide rules (who may receive mail) show once, under the first mailbox */
  hostWide?: boolean
  /** Tests start with a panel open */
  initial?: { open?: string | null; tests?: Record<string, SendTest>; confirm?: Confirm | null; changes?: EmailChange[] | null; signIn?: boolean }
}

interface Confirm { at: string; text: string; yes: string; danger?: boolean; go: () => void }

export default function MailboxView({ view, mailbox: mb, agents, busy, run, hostWide = true, initial }: Props) {
  const t = useT()
  const base = `/api/email/mailboxes/${encodeURIComponent(mb.name)}`
  const [open, setOpen] = useState<string | null>(initial?.open ?? null)
  const [tests, setTests] = useState<Record<string, SendTest>>(initial?.tests ?? {})
  const [confirm, setConfirm] = useState<Confirm | null>(initial?.confirm ?? null)
  const [warnings, setWarnings] = useState<Record<string, string[]>>({})
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [newAddress, setNewAddress] = useState('')
  const [newAgent, setNewAgent] = useState('')
  const [checkResult, setCheckResult] = useState<string | null>(null)
  const [changes, setChanges] = useState<EmailChange[] | null>(initial?.changes ?? null)
  const [signIn, setSignIn] = useState(initial?.signIn ?? false)
  const loaded = agents.length > 0
  const oauth = mb.auth?.kind === 'oauth'
  const sendModes = view.gateway.features?.sendMode === true
  // Ids are per mailbox: the page shows several
  const uid = (k: string) => `email-${mb.name}-${k}`

  const putAddress = (address: string, body: Record<string, unknown>) =>
    run(`addr:${address}`, async () => {
      const a = await call(`${base}/addresses/${encodeURIComponent(address)}`, jsonInit('PUT', body))
      if (a.ok) setWarnings(w => ({ ...w, [address]: a.body.warnings ?? [] }))
      return a
    })
  const putSettings = (body: Record<string, unknown>) => run('settings', () => call(`${base}/settings`, jsonInit('PUT', body)))
  const ask = (c: Confirm) => setConfirm(c)
  // A plain function, not a component: a component made in render would remount, and lose focus, at every poll
  const confirmBar = (at: string) => confirm?.at !== at ? null : (
    <div role="alertdialog" aria-labelledby={uid(`confirm-${at}`)} className="mt-2 flex flex-wrap items-center gap-2 p-3 rounded-lg bg-gray-900/70 border border-gray-600"
      onKeyDown={e => { if (e.key === 'Escape') setConfirm(null) }}>
      <span id={uid(`confirm-${at}`)} className="text-sm text-gray-200 flex-1 min-w-0">{confirm.text}</span>
      <button type="button" onClick={() => { setConfirm(null); confirm.go() }} disabled={busy !== null} className={confirm.danger ? btnDanger : btnPrimary}>{confirm.yes}</button>
      <button type="button" autoFocus onClick={() => setConfirm(null)} className={btnPlain}>{t('Cancel')}</button>
    </div>
  )

  const setReceive = (address: string, agent: string, to: ReceiveMode) => {
    if (to !== 'live') { putAddress(address, { receive: to }); return }
    ask({
      at: `row:${address}`, yes: t('Turn on'),
      text: address === 'default'
        ? t('From now on, new mail to any other address goes to {agent}. Mail that is already in the mailbox is not sent. Turn on?', { agent })
        : t('From now on, new mail to {address} goes to {agent}. Mail that is already in the mailbox is not sent. Turn on?', { address, agent }),
      go: () => putAddress(address, { receive: 'live' }),
    })
  }

  const sendTest = async (address: string) => {
    setTests(x => ({ ...x, [address]: { state: 'testing' } }))
    const a = await run(`send:${address}`, () => call(`${base}/addresses/${encodeURIComponent(address)}/send-test`, { method: 'POST' }))
    setTests(x => ({ ...x, [address]: a?.ok ? { state: 'done', passed: a.body.passed === true, from: a.body.from ?? null, sentCopy: a.body.sentCopy ?? null } : { state: 'error', message: a ? errorText(a) : '' } }))
  }

  const checkNow = async () => {
    const a = await run('check', () => call(`${base}/check`, { method: 'POST' }))
    if (!a?.ok) { setCheckResult(null); return }
    const known = new Set(mb.addresses.map(x => x.address))
    const fresh = (a.body.addresses ?? []).filter((x: { address: string }) => !known.has(x.address)).map((x: { address: string; count: number }) => `${x.address} (${x.count})`)
    setCheckResult([
      a.body.inboxCount !== null && a.body.inboxCount !== undefined ? t.n(a.body.inboxCount, 'Checked. Inbox: {n} message', 'Checked. Inbox: {n} messages') : t('Checked.'),
      fresh.length ? t('Also in recent mail, not in your list: {list}', { list: fresh.join(', ') }) : null,
    ].filter(Boolean).join(' '))
  }

  const loadChanges = async () => {
    const a = await call('/api/email/changes')
    setChanges(a.ok ? a.body.changes ?? [] : [])
  }

  const st = mb.status
  const dot = st.level === 'ok' ? 'bg-green-500' : st.level === 'warn' ? 'bg-amber-500' : st.level === 'error' ? 'bg-red-500' : 'bg-gray-500'
  const recipients = view.settings.allowedRecipients
  const ownDomain = `@${mb.domain}`
  const time = (iso: string) => new Date(iso).toLocaleTimeString(t.locale(), { hour: '2-digit', minute: '2-digit' })

  const liveText = (receive: ReceiveMode, live: EmailAddressSettings['live']) => {
    if (receive !== 'live' && live?.state === 'ending') return t('Ending Live at the next check')
    if (receive !== 'live') return null
    if (live?.state === 'accepted') return live.since ? t('Live since {time}', { time: time(live.since) }) : t('Live')
    return t('Going live at the next check (within 5 minutes)')
  }

  const receiveSwitch = (address: string, agent: string, value: ReceiveMode, label: string) => (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg overflow-hidden border border-gray-600">
      {(['off', 'trial', 'live'] as const).map(m => (
        <button key={m} type="button" role="radio" aria-checked={value === m} disabled={busy !== null || (m === 'live' && (!agent || !mb.defaultAgent))}
          onClick={() => value !== m && setReceive(address, agent, m)}
          className={`px-2.5 py-1 text-xs disabled:opacity-50 ${value === m ? (m === 'live' ? 'bg-green-600 text-white' : m === 'trial' ? 'bg-blue-600 text-white' : 'bg-gray-600 text-white') : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
          {m === 'off' ? t('Off') : m === 'trial' ? t('Trial') : t('Live')}
        </button>
      ))}
    </div>
  )

  return (
    <div className="space-y-6">
      {/* The mailbox and its status in plain words (spec 2.7) */}
      <section className={card} aria-labelledby={uid('title')}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 id={uid('title')} className="text-lg font-semibold text-gray-100 break-all">{mb.address}</h2>
          {oauth && <span className="text-xs text-gray-400">{mb.auth!.provider === 'google' ? t('Signed in with Google') : t('Signed in with Microsoft')}</span>}
          <span className="flex items-center gap-2 text-sm text-gray-300">
            <span className={`w-2.5 h-2.5 rounded-full ${dot}`} aria-hidden="true" />
            {serverText(st.text)}
          </span>
          <div className="ml-auto flex flex-wrap gap-2">
            <button type="button" onClick={checkNow} disabled={busy !== null} className={btnPlain}>{busy === 'check' ? t('Checking…') : t('Check now')}</button>
            {oauth
              ? <button type="button" onClick={() => setSignIn(v => !v)} aria-expanded={signIn} className={btnPlain}>{t('Sign in again')}</button>
              : <button type="button" onClick={() => setPasswordOpen(v => !v)} aria-expanded={passwordOpen} className={btnPlain}>{t('Change password')}</button>}
            <button type="button" disabled={busy !== null} className={btnPlain} onClick={() => ask({
              at: 'disconnect', yes: t('Yes, disconnect'), danger: true,
              text: oauth
                ? t('Disconnect {address}? Your agents stop getting its mail, and its sign-in is deleted from the vault. The mailbox itself is not changed.', { address: mb.address })
                : t('Disconnect {address}? Your agents stop getting its mail, and its password is deleted from the vault. The mailbox itself is not changed.', { address: mb.address }),
              go: () => run('disconnect', () => call(base, { method: 'DELETE' })),
            })}>{t('Disconnect')}</button>
          </div>
        </div>
        {confirmBar('disconnect')}
        {st.action && (
          <div className="mt-2 flex flex-wrap gap-2">
            {st.action === 'change-password' && !oauth && <button type="button" onClick={() => setPasswordOpen(true)} className={btnPrimary}>{t('Change password')}</button>}
            {(st.action === 'sign-in-again' || (st.action === 'change-password' && oauth)) && <button type="button" onClick={() => setSignIn(true)} className={btnPrimary}>{t('Sign in again')}</button>}
            {st.action === 'restart' && <button type="button" disabled={busy !== null} onClick={() => run('restart', () => call('/api/email/restart', jsonInit('POST', {})))} className={btnPrimary}>{t('Restart')}</button>}
            {st.action === 'start-from-now' && (
              <button type="button" disabled={busy !== null} className={btnPrimary} onClick={() => ask({
                at: 'from-now', yes: t('Start from now'),
                text: t('Start from now skips the mail that came while the email service was stopped. Its old records are kept aside. Start?'),
                go: () => run('restart', () => call('/api/email/restart', jsonInit('POST', { fromNow: true }))),
              })}>{t('Start from now')}</button>
            )}
          </div>
        )}
        {confirmBar('from-now')}
        {st.notes.length > 0 && (
          <ul className="mt-2 text-sm text-amber-200 space-y-0.5">{st.notes.map(n => <li key={n}>{serverText(n)}</li>)}</ul>
        )}
        <p className="mt-2 text-sm text-gray-400">
          {limitParts(mb.limits).map((p, i) => (
            <Fragment key={p.key}>
              {i > 0 && ' · '}
              <span className={p.warn ? 'text-amber-300 font-medium' : undefined}>
                {p.key === 'sends' ? (p.cap ? t('Today: {n} of {cap} sends', { n: p.n.toLocaleString(), cap: p.cap.toLocaleString() }) : t('Today: {n} sends', { n: p.n.toLocaleString() }))
                  : p.key === 'recipients' ? (p.cap ? t('{n} of {cap} recipients', { n: p.n.toLocaleString(), cap: p.cap.toLocaleString() }) : t('{n} recipients', { n: p.n.toLocaleString() }))
                  : p.key === 'read' ? (p.cap ? t('{n} MB of {cap} MB read', { n: p.n.toLocaleString(), cap: p.cap.toLocaleString() }) : t('{n} MB read', { n: p.n.toLocaleString() }))
                    : p.cap ? t('AI Maestro uses {n} of {cap} connections', { n: p.n, cap: p.cap }) : t('AI Maestro uses {n} connections', { n: p.n })}
              </span>
            </Fragment>
          ))}
          {limitParts(mb.limits).some(p => p.warn) && <span className="text-amber-300"> · {t('Near a daily limit of your provider')}</span>}
        </p>
        {checkResult && <p role="status" className="mt-2 text-sm text-gray-300">{checkResult}</p>}
        {passwordOpen && <PasswordForm mailbox={mb} busy={busy} run={run} base={base} onDone={msg => { setPasswordOpen(false); if (msg) setCheckResult(msg) }} />}
        {signIn && oauth && (
          <div className="mt-4">
            <OAuthView provider={mb.auth!.provider} microsoftShared={view.gateway.microsoftShared === true} redirect={view.gateway.oauthRedirect} needsOrg={false}
              mailbox={{ name: mb.name, address: mb.address, sameApp: true }} busy={busy === 'password'}
              onSignedIn={async flow => {
                const a = await run('password', () => call(`${base}/password`, jsonInit('PUT', { oauthFlow: flow })))
                if (a?.ok) { setSignIn(false); setCheckResult(t('Signed in again.')) }
              }}
              onCancel={() => setSignIn(false)} />
          </div>
        )}
      </section>

      {/* The addresses (spec 1.3) */}
      <section className={card} aria-labelledby={uid('addresses')}>
        <h2 id={uid('addresses')} className="sr-only">{t('Addresses of {address}', { address: mb.address })}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-400 border-b border-gray-700">
                <th scope="col" className="py-2 pr-3 font-medium">{t('Address')}</th>
                <th scope="col" className="py-2 pr-3 font-medium">{t('Agent')}</th>
                <th scope="col" className="py-2 pr-3 font-medium">{t('Receive')}</th>
                <th scope="col" className="py-2 pr-3 font-medium">{t('Send')}</th>
                <th scope="col" className="py-2 font-medium whitespace-nowrap">{t('Trial, last 24 h')}</th>
              </tr>
            </thead>
            <tbody>
              {mb.addresses.map(a => {
                const blocked = sendBlocked(a, mb, sendModes)
                const mode = sendModeOf(a)
                const test = tests[a.address]
                const missing = loaded && !agents.some(o => o.name === a.agent)
                const lt = liveText(a.receive, a.live)
                return (
                  <Fragment key={a.address}>
                    <tr className="border-b border-gray-800 align-top">
                      <td className="py-2 pr-3">
                        <button type="button" aria-expanded={open === a.address} onClick={() => setOpen(open === a.address ? null : a.address)}
                          className="text-left text-gray-100 hover:text-blue-300 break-all" title={t('Rules of this address')}>
                          {open === a.address ? '▾' : '▸'} {a.address}
                        </button>
                        {a.urgent && <span className="ml-1 text-amber-300" title={t('Urgent')}><span aria-hidden="true">⚡</span><span className="sr-only">{t('Urgent')}</span></span>}
                        {a.note && <p className="text-xs text-amber-300 mt-0.5">{serverText(a.note)}</p>}
                      </td>
                      <td className="py-2 pr-3">
                        <AgentSelect label={t('Agent for {address}', { address: a.address })} value={a.agent} options={agents} disabled={busy !== null}
                          onChange={v => v && putAddress(a.address, { agent: v })} />
                        {missing && <p role="alert" className="text-xs text-red-300 mt-0.5">{t('{agent} does not exist any more. Pick an agent.', { agent: a.agent })}</p>}
                      </td>
                      <td className="py-2 pr-3">
                        {receiveSwitch(a.address, a.agent, a.receive, t('Receive for {address}', { address: a.address }))}
                        {lt && <p className="text-xs text-gray-400 mt-0.5">{lt}</p>}
                        {!mb.defaultAgent && a.receive !== 'live' && <p className="text-xs text-gray-500 mt-0.5">{t('Pick the agent for all other mail first')}</p>}
                      </td>
                      <td className="py-2 pr-3">
                        {sendModes ? (
                          <div role="radiogroup" aria-label={t('Send as {address}', { address: a.address })} className="inline-flex rounded-lg overflow-hidden border border-gray-600">
                            {(['off', 'shadow', 'live'] as const).map(m => (
                              <button key={m} type="button" role="radio" aria-checked={mode === m} disabled={busy !== null || test?.state === 'testing' || (m === 'live' && mode !== 'live' && blocked !== null)}
                                onClick={() => mode !== m && (m === 'live' ? ask({
                                  at: `row:${a.address}`, yes: t('Send the test'),
                                  text: t('Send a test mail from {address} to this mailbox? If it arrives from {address}, {agent} can send mail as it.', { address: a.address, agent: a.agent }),
                                  go: () => sendTest(a.address),
                                }) : putAddress(a.address, { sendMode: m }))}
                                title={m === 'shadow' ? t('Trial: what the agent sends is recorded, and nothing goes out') : undefined}
                                className={`px-2.5 py-1 text-xs disabled:opacity-50 ${mode === m ? (m === 'live' ? 'bg-green-600 text-white' : m === 'shadow' ? 'bg-blue-600 text-white' : 'bg-gray-600 text-white') : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
                                {test?.state === 'testing' && m === 'live' ? t('Testing…') : m === 'off' ? t('Off') : m === 'shadow' ? t('Trial') : t('Live')}
                              </button>
                            ))}
                          </div>
                        ) : (
                        <button type="button" role="switch" aria-checked={a.send} aria-label={t('Send as {address}', { address: a.address })}
                          disabled={busy !== null || (!a.send && blocked !== null) || test?.state === 'testing'}
                          onClick={() => (a.send ? putAddress(a.address, { send: false }) : ask({
                            at: `row:${a.address}`, yes: t('Send the test'),
                            text: t('Send a test mail from {address} to this mailbox? If it arrives from {address}, {agent} can send mail as it.', { address: a.address, agent: a.agent }),
                            go: () => sendTest(a.address),
                          }))}
                          className={`px-2.5 py-1 text-xs rounded-lg disabled:opacity-50 ${a.send ? 'bg-green-600 text-white' : 'bg-gray-800 border border-gray-600 text-gray-300 hover:bg-gray-700'}`}>
                          {test?.state === 'testing' ? t('Testing…') : a.send ? t('On') : t('Off')}
                        </button>
                        )}
                        {sendModes && mode === 'shadow' && <p className="text-xs text-gray-400 mt-0.5 max-w-[12rem]">{t('Trial: recorded, nothing goes out')}</p>}
                        {!a.send && blocked && (
                          <p className="text-xs text-gray-500 mt-0.5 max-w-[12rem]">
                            {blocked === 'starttls' ? t('Your provider sends only on port 587; the email service cannot use it yet') : t('Turn Receive Live first')}
                          </p>
                        )}
                      </td>
                      <td className="py-2 text-gray-300 whitespace-nowrap">
                        {a.receive === 'trial' ? t('{n} would arrive', { n: mb.trial[a.address] ?? 0 }) : a.receive === 'live' ? t('Live') : '—'}
                        {sendModes && mode === 'shadow' && <p className="text-xs text-blue-300 mt-0.5">{t('{n} would be sent', { n: mb.shadowSends?.[a.address] ?? 0 })}</p>}
                      </td>
                    </tr>
                    {(test || confirm?.at === `row:${a.address}`) && (
                      <tr><td colSpan={5} className="pb-2">
                        {confirmBar(`row:${a.address}`)}
                        {test && <SendTestResult address={a.address} test={test} onAgain={() => sendTest(a.address)} busy={busy !== null} />}
                      </td></tr>
                    )}
                    {open === a.address && (
                      <tr><td colSpan={5} className="pb-3">
                        <AddressRules key={`${a.address}:${a.agent}`} address={a} agents={agents} busy={busy} warnings={warnings[a.address] ?? []} onSave={body => putAddress(a.address, body)}
                          onRemove={() => ask({
                            at: `rules:${a.address}`, yes: t('Remove'), danger: true,
                            text: t('Remove {address}? Its mail goes to All other mail.', { address: a.address }),
                            go: () => run(`addr:${a.address}`, () => call(`${base}/addresses/${encodeURIComponent(a.address)}`, { method: 'DELETE' })),
                          })} />
                        {confirmBar(`rules:${a.address}`)}
                      </td></tr>
                    )}
                  </Fragment>
                )
              })}
              <tr className="align-top">
                <td className="py-2 pr-3 text-gray-100">
                  {t('All other mail')}
                  <span className="block text-xs text-gray-500">{t('Mail to an address not listed above, and mail that reached you only by Bcc')}</span>
                </td>
                <td className="py-2 pr-3">
                  <AgentSelect label={t('Agent for all other mail')} value={mb.defaultAgent} options={agents} disabled={busy !== null}
                    onChange={v => v && putAddress('default', { agent: v })} />
                  {loaded && mb.defaultAgent && !agents.some(o => o.name === mb.defaultAgent) && (
                    <p role="alert" className="text-xs text-red-300 mt-0.5">{t('{agent} does not exist any more. Pick an agent.', { agent: mb.defaultAgent })}</p>
                  )}
                </td>
                <td className="py-2 pr-3">
                  {receiveSwitch('default', mb.defaultAgent, mb.defaultReceive, t('Receive for all other mail'))}
                  {liveText(mb.defaultReceive, mb.defaultLive) && <p className="text-xs text-gray-400 mt-0.5">{liveText(mb.defaultReceive, mb.defaultLive)}</p>}
                </td>
                <td className="py-2 pr-3 text-gray-500">—</td>
                <td className="py-2 text-gray-300 whitespace-nowrap">{mb.defaultReceive === 'trial' ? t('{n} would arrive', { n: mb.trial.default ?? 0 }) : '—'}</td>
              </tr>
              {confirm?.at === 'row:default' && <tr><td colSpan={5}>{confirmBar('row:default')}</td></tr>}
            </tbody>
          </table>
        </div>
        <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={e => {
          e.preventDefault()
          if (!newAddress.trim() || !newAgent) return
          putAddress(newAddress.trim().toLowerCase(), { agent: newAgent }).then(a => { if (a?.ok) { setNewAddress(''); setNewAgent('') } })
        }}>
          <input aria-label={t('Address to add')} type="email" autoComplete="off" className={input} placeholder={`sales${ownDomain}`} value={newAddress} onChange={e => setNewAddress(e.target.value)} />
          <AgentSelect label={t('Agent for the new address')} value={newAgent} options={agents} empty={t('Pick an agent')} onChange={setNewAgent} />
          <button type="submit" disabled={busy !== null || !newAddress.trim() || !newAgent} className={btnPlain}>{t('+ Add an address')}</button>
        </form>
        <p className="mt-3 text-xs text-gray-500">{t('Click an address for its rules. ⚡ = urgent.')}</p>
        <p className="mt-1 text-xs text-gray-500">{t('Mail that reaches an address only by Bcc names no address, so it always goes to All other mail.')}</p>
      </section>

      {/* Who may receive mail (spec 1.6) and the plain rules of the page: host-wide, shown once */}
      {hostWide && <section className={`${card} space-y-1 text-sm`} aria-label={t('Who may receive mail from your agents')}>
        <div className="flex flex-wrap items-center gap-2 text-gray-200">
          {recipients === null
            ? <span>{t('Your agents may write to anyone.')}</span>
            : <span>{t('Your agents can write only to {list}.', { list: recipients.join(', ') })}</span>}
          {recipients === null ? (
            <button type="button" disabled={busy !== null} onClick={() => putSettings({ allowedRecipients: [ownDomain] })} className={btnPlain}>{t('Only {domain}', { domain: ownDomain })}</button>
          ) : (
            <button type="button" disabled={busy !== null} className={btnPlain} onClick={() => ask({
              at: 'anyone', yes: t('Let them write to anyone'),
              text: t('Your agents will be able to send mail to anyone, customers and strangers included. Allow it?'),
              go: () => putSettings({ allowedRecipients: null }),
            })}>{t('Let them write to anyone')}</button>
          )}
        </div>
        {confirmBar('anyone')}
        <ul className="pt-2 text-xs text-gray-400 space-y-1">
          <li>{t('This mailbox is for your agents. If a person must read an address, use a group or a separate account.')}</li>
          <li>{t('Notifications and forms at volume: use a transactional service on a subdomain (file setup).')}</li>
          <li>{t('Addresses that only receive (forms, alerts, intake): an inbound webhook on a subdomain (coming later).')}</li>
          <li>{t('Cold outreach: not from this mailbox. Use its own subdomain and its own mailbox.')}</li>
        </ul>
      </section>}

      <details className={card}>
        <summary className="cursor-pointer text-sm font-medium text-gray-200">{t('Rules for the whole mailbox')}</summary>
        <MailboxRules view={view} mailbox={mb} agents={agents} busy={busy} onSave={putSettings} />
      </details>

      <details className={card} onToggle={e => { if ((e.target as HTMLDetailsElement).open && changes === null) loadChanges() }}>
        <summary className="cursor-pointer text-sm font-medium text-gray-200">{t('Recent changes (who changed what, and when)')}</summary>
        {changes === null ? <p className="mt-2 text-sm text-gray-400">{t('Loading…')}</p>
          : changes.length === 0 ? <p className="mt-2 text-sm text-gray-400">{t('No changes yet.')}</p>
            : (
              <ul className="mt-2 space-y-1 text-xs text-gray-300">
                {changes.map((c, i) => (
                  <li key={`${c.at}-${i}`}>
                    <span className="text-gray-500">{new Date(c.at).toLocaleString(t.locale())}</span> · {c.what} · <span className="text-gray-500">{t('from {address}', { address: c.by })}</span>
                  </li>
                ))}
              </ul>
            )}
        {changes !== null && <button type="button" onClick={loadChanges} className={`${btnPlain} mt-2`}>{t('Refresh')}</button>}
      </details>
    </div>
  )
}

// ---------- the send test (spec 1.3) ----------

export function SendTestResult({ address, test, onAgain, busy }: { address: string; test: SendTest; onAgain: () => void; busy: boolean }) {
  const t = useT()
  if (test.state === 'testing') return <p role="status" className="text-xs text-gray-400">{t('Sending a test mail from {address} to the mailbox and waiting for it (up to a minute)…', { address })}</p>
  const again = <button type="button" onClick={onAgain} disabled={busy} className={btnPlain}>{t('Test again')}</button>
  if (test.state === 'error') return <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-300">✗ {test.message} {again}</div>
  const copy = test.sentCopy === 'provider' || test.sentCopy === 'appended' ? t('copy in Sent')
    : test.sentCopy === 'no-sent-folder' ? t('no copy in Sent: no Sent folder found') : test.sentCopy === 'failed' ? t('no copy in Sent') : null
  if (test.passed) return <p role="status" className="text-xs text-green-300">✓ {t('Arrived from {from}', { from: test.from ?? address })}{copy ? ` · ${copy}` : ''} · {t('Send is on')}</p>
  return (
    <div role="alert" className="text-xs text-red-300 space-y-1">
      <p>✗ {test.from ? t('The mail arrived from {from}, not from {address}.', { from: test.from, address }) : t('The test mail did not arrive within a minute.')}</p>
      {test.from && <p className="text-gray-300">{t('In Gmail, open Settings → Accounts → Send mail as, add {address}, and leave "Treat as an alias" checked. Then test again.', { address })}</p>}
      {again}
    </div>
  )
}

// ---------- one address's rules (spec 1.4, the phase 1 part) ----------

function AgentListEditor({ label, value, options, onChange, disabled }: { label: string; value: string[]; options: AgentOption[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const t = useT()
  return (
    <div className="flex flex-wrap items-center gap-2">
      {value.map(name => (
        <span key={name} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-700 text-xs text-gray-200">
          {name}
          <button type="button" disabled={disabled} onClick={() => onChange(value.filter(v => v !== name))} aria-label={t('Remove {name}', { name })} className="hover:text-red-300">×</button>
        </span>
      ))}
      <AgentSelect label={label} value="" options={options.filter(o => !value.includes(o.name))} empty={t('+ Add an agent')} disabled={disabled}
        onChange={v => v && onChange([...value, v])} />
    </div>
  )
}

export function AddressRules({ address: a, agents, busy, warnings, onSave, onRemove }: {
  address: EmailAddressSettings; agents: AgentOption[]; busy: string | null; warnings: string[]
  onSave: (body: Record<string, unknown>) => void; onRemove: () => void
}) {
  const t = useT()
  const [fromName, setFromName] = useState(a.fromName)
  const [sign, setSign] = useState(a.signature !== '')
  const [signature, setSignature] = useState(a.signature)
  const [copies, setCopies] = useState(a.copies)
  const [sendAgents, setSendAgents] = useState(a.sendAgents)
  const [askSignOff, setAskSignOff] = useState(false)
  const id = (k: string) => `rules-${a.address}-${k}`
  const others = agents.filter(o => o.name !== a.agent)
  return (
    <form className="mt-1 p-4 rounded-lg bg-gray-900/60 border border-gray-700 space-y-3" aria-label={t('Rules of {address}', { address: a.address })}
      onSubmit={e => { e.preventDefault(); onSave({ fromName, signature: sign ? signature : '', copies, sendAgents }) }}>
      <p className="text-sm text-gray-200">{t('{address} → {agent}', { address: a.address, agent: a.agent })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id('name')} className="text-sm text-gray-300 w-40">{t('Sender name')}</label>
        <input id={id('name')} className={`${input} w-64`} maxLength={100} value={fromName} onChange={e => setFromName(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm text-gray-300 w-40">
          <input type="checkbox" checked={sign} onChange={e => { if (e.target.checked) setSign(true); else setAskSignOff(true) }} />
          {t('Sign each mail as an AI team member')}
        </label>
        {sign && <input aria-label={t('Signature')} className={`${input} w-80`} maxLength={200} value={signature} placeholder={t('Ana · AI team member, Acme')} onChange={e => setSignature(e.target.value)} />}
      </div>
      {askSignOff && (
        <div role="alertdialog" aria-labelledby={id('signoff')} className="flex flex-wrap items-center gap-2 p-2 rounded bg-amber-500/10 border border-amber-500/30">
          <span id={id('signoff')} className="text-sm text-amber-200">{t('People who get these mails will not be told an AI wrote them. Turn off?')}</span>
          <button type="button" onClick={() => { setSign(false); setAskSignOff(false) }} className={btnDanger}>{t('Turn off')}</button>
          <button type="button" autoFocus onClick={() => setAskSignOff(false)} className={btnPlain}>{t('Cancel')}</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-300 w-40">{t('Also send a copy to')}</span>
        <AgentListEditor label={t('Add an agent that gets a copy')} value={copies} options={others} onChange={setCopies} disabled={busy !== null} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-300 w-40">{t('Agents that may send as this address')}</span>
        <span className="text-sm text-gray-400">{a.agent}</span>
        <AgentListEditor label={t('Add an agent that may send as this address')} value={sendAgents} options={others} onChange={setSendAgents} disabled={busy !== null} />
      </div>
      {(sendAgents.length > 0 || warnings.includes('second-sender')) && (
        <p role="alert" className="text-xs text-amber-300">
          {t('Two agents writing as {address} means two voices in one thread. To keep another agent informed, use Also send a copy.', { address: a.address })}
        </p>
      )}
      <p className="text-xs text-gray-500">{t('Sender rules, urgent mail and check times come in a later version of this page.')}</p>
      <div className="flex flex-wrap gap-2 justify-end">
        <button type="button" onClick={onRemove} disabled={busy !== null} className={btnPlain}>{t('Remove this address')}</button>
        <button type="submit" disabled={busy !== null || askSignOff || (sign && !signature.trim())} className={btnPrimary}>{t('Save')}</button>
      </div>
    </form>
  )
}

// ---------- the mailbox-wide rules (spec 1.5, 1.6: what phase 1 writes) ----------

function MailboxRules({ view, mailbox: mb, agents, busy, onSave }: { view: EmailStateView; mailbox: MailboxData; agents: AgentOption[]; busy: string | null; onSave: (b: Record<string, unknown>) => void }) {
  const t = useT()
  const [pattern, setPattern] = useState('')
  const list = view.settings.allowedRecipients
  return (
    <div className="mt-3 space-y-4 text-sm">
      <fieldset>
        <legend className="text-gray-300 mb-1">{t('Spam folder')}</legend>
        <div role="radiogroup" aria-label={t('Spam folder')} className="inline-flex rounded-lg overflow-hidden border border-gray-600">
          {(['ignore', 'count', 'deliver'] as const).map(m => (
            <button key={m} type="button" role="radio" aria-checked={mb.spam === m} disabled={busy !== null} onClick={() => mb.spam !== m && onSave({ spam: m })}
              className={`px-2.5 py-1 text-xs disabled:opacity-50 ${mb.spam === m ? 'bg-blue-600 text-white' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
              {m === 'ignore' ? t('Ignore') : m === 'count' ? t('Count only') : t('Deliver')}
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500 mt-1">{t('Count only shows how many mails land in spam, and delivers none. Real customers do land there sometimes.')}</p>
      </fieldset>
      <div>
        <p className="text-gray-300 mb-1">{t('Pause these agents (their mail waits)')}</p>
        <AgentListEditor label={t('Add an agent to pause')} value={view.settings.hold} options={agents} disabled={busy !== null} onChange={hold => onSave({ hold })} />
      </div>
      <fieldset>
        <legend className="text-gray-300 mb-1">{t('Who may receive mail from your agents')}</legend>
        <div className="flex flex-wrap items-center gap-2">
          {list === null ? <span className="text-gray-200">{t('Anyone')}</span> : list.map(p => (
            <span key={p} className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-700 text-xs text-gray-200">
              {p}
              {list.length > 1 && <button type="button" disabled={busy !== null} aria-label={t('Remove {name}', { name: p })} onClick={() => onSave({ allowedRecipients: list.filter(x => x !== p) })} className="hover:text-red-300">×</button>}
            </span>
          ))}
          <form className="flex gap-2" onSubmit={e => {
            e.preventDefault()
            const v = pattern.trim().toLowerCase()
            if (!v) return
            // From Anyone, a first entry keeps the team's own domain
            onSave({ allowedRecipients: [...new Set([...(list ?? [`@${mb.domain}`]), v])] })
            setPattern('')
          }}>
            <input aria-label={t('Address or @domain that may receive mail')} className={`${input} w-56`} placeholder="@partner.example" value={pattern} onChange={e => setPattern(e.target.value)} />
            <button type="submit" disabled={busy !== null || !pattern.trim()} className={btnPlain}>{t('Add')}</button>
          </form>
        </div>
        <p className="text-xs text-gray-500 mt-1">{t('A mail to anyone else is refused, and the agent is told why.')}</p>
      </fieldset>
    </div>
  )
}

// ---------- password change (spec 4.1: a new server asks for the password again) ----------

function PasswordForm({ mailbox: mb, busy, run, base, onDone }: { mailbox: MailboxData; busy: string | null; run: Run; base: string; onDone: (msg?: string) => void }) {
  const t = useT()
  const [password, setPassword] = useState('')
  const [username, setUsername] = useState(mb.username)
  const [imapHost, setImapHost] = useState(mb.imap.host)
  const [imapPort, setImapPort] = useState(String(mb.imap.port))
  const [smtpHost, setSmtpHost] = useState(mb.smtp.host)
  const [smtpPort, setSmtpPort] = useState(String(mb.smtp.port))
  const smtpChanged = smtpHost.trim().toLowerCase() !== mb.smtp.host || Number(smtpPort) !== mb.smtp.port
  const imapChanged = imapHost.trim().toLowerCase() !== mb.imap.host || Number(imapPort) !== mb.imap.port || username.trim() !== mb.username
  return (
    <form className="mt-4 p-4 rounded-lg bg-gray-900/60 border border-gray-700 space-y-3" aria-label={t('Change password')}
      onSubmit={async e => {
        e.preventDefault()
        const a = await run('password', () => call(`${base}/password`, jsonInit('PUT', {
          password, username: username.trim(), imap: { host: imapHost.trim(), port: Number(imapPort) }, smtp: { host: smtpHost.trim(), port: Number(smtpPort) },
        })))
        // The password left the page with the call, whatever the answer
        setPassword('')
        if (a?.ok) onDone(a.body.backToTrial ? t('Password saved. The server changed, so every address is back in Trial.') : t('Password saved.'))
      }}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`email-${mb.name}-new-password`} className="text-sm text-gray-300 w-40">{t('New password')}</label>
        <input id={`email-${mb.name}-new-password`} type="password" required autoComplete="new-password" className={`${input} w-64`} value={password} onChange={e => setPassword(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`email-${mb.name}-pw-imap`} className="text-sm text-gray-300 w-40">{t('Incoming (IMAP)')}</label>
        <input id={`email-${mb.name}-pw-imap`} autoComplete="off" spellCheck={false} className={input} value={imapHost} onChange={e => setImapHost(e.target.value)} />
        <input aria-label={t('Incoming port')} type="number" min={1} max={65535} className={`${input} w-24`} value={imapPort} onChange={e => setImapPort(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`email-${mb.name}-pw-smtp`} className="text-sm text-gray-300 w-40">{t('Outgoing (SMTP)')}</label>
        <input id={`email-${mb.name}-pw-smtp`} autoComplete="off" spellCheck={false} className={input} value={smtpHost} onChange={e => setSmtpHost(e.target.value)} />
        <input aria-label={t('Outgoing port')} type="number" min={1} max={65535} className={`${input} w-24`} value={smtpPort} onChange={e => setSmtpPort(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`email-${mb.name}-pw-user`} className="text-sm text-gray-300 w-40">{t('User name')}</label>
        <input id={`email-${mb.name}-pw-user`} autoComplete="off" spellCheck={false} className={`${input} w-64`} value={username} onChange={e => setUsername(e.target.value)} />
      </div>
      <p className={`text-xs ${imapChanged || smtpChanged ? 'text-amber-300' : 'text-gray-500'}`}>
        {imapChanged ? t('The incoming server or user name changed: every address goes back to Trial, and Send turns off.')
          : smtpChanged ? t('The outgoing server changed: Send turns off for every address until its send test passes again.')
            : t('A stored password is never sent to a new server: a server change always needs the password typed here.')}
      </p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => onDone()} className={btnPlain}>{t('Cancel')}</button>
        <button type="submit" disabled={busy !== null || !password} className={btnPrimary}>{busy === 'password' ? t('Checking…') : t('Save')}</button>
      </div>
    </form>
  )
}
