import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  CheckView, ConnectView, FirstVisit, GatewayCard, agentOptions, connectBody, connectOutcome, type ConnectForm, type AgentOption,
} from '@/components/settings/EmailSection'
import MailboxView, { AddressRules, SendTestResult, limitParts, sendBlocked, type MailboxData } from '@/components/settings/EmailMailbox'
import type { EmailStateView } from '@/services/email-gateway-service'
import type { EmailAddressSettings } from '@/types/email'

const noop = () => {}
const run = async () => null

const gateway = (o: Partial<EmailStateView['gateway']> = {}): EmailStateView['gateway'] => ({
  state: 'running', version: '0.2.19', pinned: { version: '0.2.19', url: 'https://example.test/gw.mjs', sha256: 'ab'.repeat(32), stateFormatChange: false },
  updateAvailable: false, nodeOk: true, nodeVersion: '22.23.4', identity: null, restartsInWindow: 0, ...o,
})
const settings: EmailStateView['settings'] = { timezone: 'UTC', businessHours: null, hold: [], allowedRecipients: ['@acme.example'], digest: null, sentReport: null }
const empty: EmailStateView = { host: 'office-mac', organization: 'acme', gateway: gateway({ state: 'not-installed', version: null }), settings, mailboxes: [] }

const address = (o: Partial<EmailAddressSettings>): EmailAddressSettings => ({
  address: 'sales@acme.example', agent: 'acme-sales', copies: [], receive: 'trial', send: false, sendAgents: [], fromName: 'Ana from Acme',
  signature: 'Ana · AI team member, Acme', urgent: false, fromRules: [], urgentRules: [], schedule: { every: '5m', businessHours: false }, ...o,
})
const mailbox = (o: Partial<MailboxData> = {}): MailboxData => ({
  name: 'desk-acme-example', address: 'desk@acme.example', domain: 'acme.example', username: 'desk@acme.example',
  imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 }, authservId: 'mx.google.com', folder: 'INBOX', spam: 'count',
  defaultAgent: 'acme-desk', defaultReceive: 'off', operatorSenders: [], fullBodySenders: [], alerts: { bounce: [], complaint: [] }, maxSendsPerDay: 1800, caps: {},
  connectedAt: '2026-12-01T00:00:00Z',
  addresses: [
    address({}),
    address({ address: 'support@acme.example', agent: 'acme-support', receive: 'live', live: { fromUid: 10, state: 'pending', tries: 1, requestedAt: '2026-12-01T00:00:00Z' } }),
    address({ address: 'quotes@acme.example', agent: 'gone-agent' }),
  ],
  status: { level: 'ok', text: 'Connected · checked 2 min ago', notes: ['Mail waiting: 3'] },
  trial: { 'sales@acme.example': 9, default: 3 }, shadowSends: {}, quarantined: 0,
  limits: { sendsToday: 1700, sendCap: 2000, recipientsToday: 3, recipientsCap: 10000, mbReadToday: 120, mbReadCap: 2500, connectionsUsed: 2, connectionsCap: 15 },
  sendNeedsStartTls: false,
  ...o,
})
const agents: AgentOption[] = [
  { name: 'acme-desk', host: 'office-mac', far: false },
  { name: 'acme-sales', host: 'office-mac', far: false },
  { name: 'acme-support', host: 'laptop', far: true },
]
const form: ConnectForm = { address: 'desk@acme.example', password: '', username: '', imapHost: 'imap.gmail.com', imapPort: '993', smtpHost: 'smtp.gmail.com', smtpPort: '465', organization: '' }
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, body })

describe('first visit (spec 1.1)', () => {
  const out = html(createElement(FirstVisit, { view: empty, busy: null, onConnect: noop, onInstall: noop }))
  it('offers the password path now, the sign-in buttons as phase 2, and the install button', () => {
    expect(out).toMatch(/<button type="button" disabled="".*?>Sign in with Google<\/button>/)
    expect(out).toContain('Other provider, or Google with an app password')
    expect(out).toContain('Install the email service')
    expect(out).toContain('Every address starts in Trial')
    expect(out).toContain('This mailbox is for your agents.')
    expect(out).toContain('Which setup fits')
  })
  it('hides the install button once the service is installed', () => {
    expect(html(createElement(FirstVisit, { view: { ...empty, gateway: gateway() }, busy: null, onConnect: noop, onInstall: noop }))).not.toContain('Install the email service')
  })
})

describe('the connect form (spec 1.2)', () => {
  const props = { form, servers: { provider: 'google', microsoft: false, sendNeedsStartTls: false }, needsOrg: false, busy: false, outcome: null, onChange: noop, onAddressDone: async () => null, onSubmit: noop, onCancel: noop, onFileVault: noop }
  it('has a masked password field with the browser fill turned off, and the Google help', () => {
    const out = html(createElement(ConnectView, props))
    expect(out).toMatch(/<input id="email-password" type="password" required="" autoComplete="new-password"/)
    expect(out).toContain('How to make an app password for Google')
    expect(out).not.toContain('Organization name')
  })
  it('asks for the organization name when there is none', () => {
    expect(html(createElement(ConnectView, { ...props, needsOrg: true }))).toContain('Organization name')
  })
  it('a Microsoft mailbox gets the note and no password form', () => {
    const out = html(createElement(ConnectView, { ...props, servers: { provider: 'microsoft', microsoft: true, sendNeedsStartTls: false } }))
    expect(out).toContain('Microsoft mailboxes need Sign in with Microsoft.')
    expect(out).not.toContain('type="password"')
    expect(out).toMatch(/<button type="submit" disabled="".*?>Connect<\/button>/)
  })
  it('shows the authserv choice, the unreachable-host confirm, the vault button and a provider refusal', () => {
    expect(html(createElement(ConnectView, { ...props, outcome: { kind: 'choose-authserv', choices: ['mx.google.com', 'spam.acme.example'] } })))
      .toMatch(/value="mx.google.com".*value="spam.acme.example"/s)
    expect(html(createElement(ConnectView, { ...props, outcome: { kind: 'confirm-unreachable', hosts: ['laptop'] } }))).toContain('Could not ask laptop whether')
    expect(html(createElement(ConnectView, { ...props, outcome: { kind: 'vault', message: 'The keychain is locked' } }))).toContain('Use the encrypted file store')
    const refused = html(createElement(ConnectView, { ...props, outcome: { kind: 'error', message: 'Your provider refused the password. Make a new app password and paste it here.', code: 'login-refused' } }))
    expect(refused).toContain('role="alert"')
    expect(refused).toContain('Make a new app password')
  })
})

describe('what the page does with the connect answer', () => {
  it('maps each answer of POST /api/email/mailboxes', () => {
    const check = { inboxCount: 5, spamFolder: null, sentFolder: null, uidNext: 6, authservIds: [], ownDomainAuthenticated: true, addresses: [] }
    // ignoreUnreachableHosts is never kept in the form: it holds for the one call
    expect(connectBody(form, false)).not.toHaveProperty('ignoreUnreachableHosts')
    expect(connectOutcome(answer(201, { mailbox: 'm', check }))).toEqual({ kind: 'connected', mailbox: 'm', check })
    expect(connectOutcome(answer(409, { error: 'precondition_failed', field: 'authservId', details: { choices: ['a', 'b'] } }))).toEqual({ kind: 'choose-authserv', choices: ['a', 'b'] })
    expect(connectOutcome(answer(409, { error: 'precondition_failed', field: 'ignoreUnreachableHosts', details: { unreachable: ['laptop'] } }))).toEqual({ kind: 'confirm-unreachable', hosts: ['laptop'] })
    expect(connectOutcome(answer(400, { error: 'organization_not_set', message: 'This AI Maestro has no organization name yet' })).kind).toBe('needs-org')
    expect(connectOutcome(answer(503, { error: 'operation_failed', message: 'Keychain locked', details: { vault: true } }))).toEqual({ kind: 'vault', message: 'Keychain locked' })
    expect(connectOutcome(answer(409, { error: 'already_exists', message: 'This mailbox is already connected on laptop' }))).toMatchObject({ kind: 'error', message: 'This mailbox is already connected on laptop' })
    expect(connectOutcome(answer(502, { error: 'external_provider', message: 'refused', details: { code: 'login-refused' } }))).toMatchObject({ kind: 'error', code: 'login-refused' })
  })
  it('sends the organization only when asked, the user name defaults to the address, ports as numbers', () => {
    const b = connectBody({ ...form, password: 'app-pass', organization: 'acme' }, false)
    expect(b).toEqual({ address: 'desk@acme.example', password: 'app-pass', username: 'desk@acme.example', imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 } })
    expect(connectBody({ ...form, organization: 'acme', authservId: 'mx.google.com' }, true, { ignoreUnreachableHosts: true }))
      .toMatchObject({ organization: 'acme', authservId: 'mx.google.com', ignoreUnreachableHosts: true })
  })
})

describe('the check result (spec 1.2 step 4)', () => {
  it('lists the addresses with counts, an agent picker each, and All other mail', () => {
    const check = { inboxCount: 12408, spamFolder: '[Gmail]/Spam', sentFolder: null, uidNext: 1, authservIds: ['mx.google.com'], ownDomainAuthenticated: true,
      addresses: [{ address: 'sales@acme.example', count: 31 }, { address: 'quotes@acme.example', count: 1 }] }
    const out = html(createElement(CheckView, { address: 'desk@acme.example', check, agents, picks: {}, defaultAgent: '', busy: false, onPick: noop, onAdd: noop, onDefault: noop, onContinue: noop }))
    expect(out).toContain('Connected to desk@acme.example')
    expect(out).toContain('Inbox: 12408 messages')
    expect(out).toContain('Spam folder found')
    expect(out).toContain('(31 mails)')
    expect(out).toContain('(1 mail)')
    expect(out).toContain('All other mail')
    expect(out).toContain('only by Bcc')
    expect(out).toContain('acme-support · laptop, no attachments yet')
  })
})

describe('the mailbox page (spec 1.3)', () => {
  const view: EmailStateView = { ...empty, gateway: gateway(), mailboxes: [mailbox()] }
  const render = (initial?: Parameters<typeof MailboxView>[0]['initial'], mb = mailbox()) =>
    html(createElement(MailboxView, { view: { ...view, mailboxes: [mb] }, mailbox: mb, agents, busy: null, run, initial }))
  const out = render()

  it('shows the status in words, the notes and the limits line with the 80 % warning', () => {
    expect(out).toContain('Connected · checked 2 min ago')
    expect(out).toContain('Mail waiting: 3')
    expect(out).toContain('Today: 1,700 of 2,000 sends')
    expect(out).toContain('3 of 10,000 recipients')
    expect(out).toContain('120 MB of 2,500 MB read')
    expect(out).toContain('AI Maestro uses 2 of 15 connections')
    expect(out).toContain('Near a daily limit of your provider')
  })
  it('shows each address: trial counts, going live, Send off until Receive is Live, a missing agent in red', () => {
    expect(out).toContain('9 would arrive')
    expect(out).toContain('Going live at the next check (within 5 minutes)')
    expect(out).toContain('Turn Receive Live first')
    expect(out).toContain('gone-agent does not exist any more. Pick an agent.')
    expect(out).toContain('role="switch" aria-checked="false"')
    expect(out).not.toContain('3 would arrive') // All other mail is Off: its count shows only in Trial
  })
  it('keeps the page rules in view: own-domain recipients, the agents-only mailbox, no cold outreach, Bcc', () => {
    expect(out).toContain('Your agents can write only to @acme.example.')
    expect(out).toContain('Let them write to anyone')
    expect(out).toContain('This mailbox is for your agents.')
    expect(out).toContain('Cold outreach: not from this mailbox.')
    expect(out).toContain('transactional service on a subdomain')
    expect(out).toContain('only by Bcc')
  })
  it('Live waits for the agent of All other mail', () => {
    const c = render(undefined, mailbox({ defaultAgent: '' }))
    expect(c).toContain('Pick the agent for all other mail first')
    expect(c).toMatch(/aria-checked="false" disabled=""[^>]*>Live</)
  })
  it('asks before a risky change, inline', () => {
    const c = render({ confirm: { at: 'anyone', text: 'Your agents will be able to send mail to anyone', yes: 'Let them write to anyone', go: noop } })
    expect(c).toContain('role="alertdialog"')
    expect(c).toContain('Your agents will be able to send mail to anyone')
  })
  it('greys Send with the reason when the provider sends only on 587', () => {
    const mb = mailbox({ sendNeedsStartTls: true, addresses: [address({ receive: 'live' })] })
    expect(sendBlocked(mb.addresses[0], mb)).toBe('starttls')
    expect(render(undefined, mb)).toContain('Your provider sends only on port 587')
  })
  it('shows the action the status asks for', () => {
    expect(render(undefined, mailbox({ status: { level: 'error', text: 'The email service lost its place.', action: 'start-from-now', notes: [] } }))).toContain('>Start from now</button>')
  })
})

describe('the send test (spec 1.3)', () => {
  it('a rewritten From keeps Send off and shows the Gmail fix', () => {
    const out = html(createElement(SendTestResult, { address: 'sales@acme.example', test: { state: 'done', passed: false, from: 'desk@acme.example', sentCopy: 'provider' }, onAgain: noop, busy: false }))
    expect(out).toContain('The mail arrived from desk@acme.example, not from sales@acme.example.')
    expect(out).toContain('Send mail as')
    expect(out).toContain('Test again')
  })
  it('a passed test shows the From that arrived and the Sent copy', () => {
    const out = html(createElement(SendTestResult, { address: 'sales@acme.example', test: { state: 'done', passed: true, from: 'sales@acme.example', sentCopy: 'appended' }, onAgain: noop, busy: false }))
    expect(out).toContain('Arrived from sales@acme.example · copy in Sent · Send is on')
  })
})

describe('one address (spec 1.4)', () => {
  it('has the sender name and the AI signature, and warns about a second sender', () => {
    const plain = html(createElement(AddressRules, { address: address({}), agents, busy: null, warnings: [], onSave: noop, onRemove: noop }))
    expect(plain).toContain('value="Ana from Acme"')
    expect(plain).toContain('value="Ana · AI team member, Acme"')
    expect(plain).toMatch(/<input type="checkbox" checked=""/)
    expect(plain).not.toContain('two voices')
    const two = html(createElement(AddressRules, { address: address({ sendAgents: ['acme-desk'] }), agents, busy: null, warnings: [], onSave: noop, onRemove: noop }))
    expect(two).toContain('Two agents writing as sales@acme.example means two voices in one thread.')
  })
})

describe('helpers', () => {
  it('agentOptions: people-facing agents once each, far when on another host or in its own machine', () => {
    const a = (o: object) => ({ name: 'x', hostId: 'office-mac', isSelf: true, deployment: { type: 'local' }, ...o }) as any
    expect(agentOptions([
      a({ name: 'b-agent' }), a({ name: 'a-agent', isSelf: false, hostId: 'laptop' }), a({ name: 'gw', kind: 'assistant' }),
      a({ name: 'new', registrationStatus: 'pending' }), a({ name: 'b-agent' }), a({ name: 'boxed', deployment: { type: 'cloud' } }),
    ])).toEqual([
      { name: 'a-agent', host: 'laptop', far: true }, { name: 'b-agent', host: 'office-mac', far: false }, { name: 'boxed', host: 'office-mac', far: true },
    ])
    // With AMP attachments (G10) another host gets the files; an agent in its own machine still does not
    expect(agentOptions([a({ name: 'a-agent', isSelf: false, hostId: 'laptop' }), a({ name: 'boxed', deployment: { type: 'cloud' } })], true)).toEqual([
      { name: 'a-agent', host: 'laptop', far: false }, { name: 'boxed', host: 'office-mac', far: true },
    ])
  })
  it('the Trial column shows what a send-Trial address would have sent', () => {
    const mb = mailbox({ addresses: [address({ sendMode: 'shadow' })], shadowSends: { 'sales@acme.example': 4 } })
    const g = gateway({ features: { oauth: true, starttls: true, sendMode: true, attachmentsAmp: true } } as any)
    const out = html(createElement(MailboxView, { view: { ...empty, gateway: g, mailboxes: [mb] }, mailbox: mb, agents, busy: null, run }))
    expect(out).toContain('4 would be sent')
    expect(out).toContain('9 would arrive')
  })
  it('limitParts: counts without a cap never warn', () => {
    expect(limitParts({ sendsToday: 5, sendCap: null, recipientsToday: null, recipientsCap: null, mbReadToday: null, mbReadCap: null, connectionsUsed: 0, connectionsCap: null }))
      .toEqual([{ key: 'sends', n: 5, cap: null, warn: false }, { key: 'connections', n: 0, cap: null, warn: false }])
  })
  it('the gateway card offers the update and says when it cannot roll back', () => {
    const out = html(createElement(GatewayCard, { view: { ...empty, gateway: gateway({ updateAvailable: true, version: '0.2.18', pinned: { version: '0.2.19', url: 'u', sha256: 's', stateFormatChange: true } }) }, busy: null, run }))
    expect(out).toContain('An update for the email service is ready: 0.2.19')
    expect(out).toContain('cannot go back by itself')
    expect(out).toContain('Install from file')
  })
})
