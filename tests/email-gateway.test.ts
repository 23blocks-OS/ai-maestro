/**
 * Settings → Email (F170, docs/design/email-page.md section 8): the writer, the checks, the vault names, the
 * defaults, secrets kept out of every answer and log, registration, the supervisor and the cut-over.
 * Nothing here starts a real gateway, touches the real vault or tmux.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parse as parseYaml } from 'yaml'

const vault = vi.hoisted(() => new Map<string, string>())
vi.mock('@/lib/secret-vault.mjs', () => ({
  setSecret: vi.fn(async (n: string, v: string) => { vault.set(n, v) }),
  getSecret: vi.fn(async (n: string) => vault.get(n) ?? null),
  deleteSecret: vi.fn(async (n: string) => { vault.delete(n) }),
  setSavedBackend: vi.fn(),
  explainBackendFailure: () => null,
}))
const reg = vi.hoisted(() => ({ registerAgent: vi.fn(), approveRegistration: vi.fn(), pending: true }))
vi.mock('@/services/amp-service', () => ({ registerAgent: reg.registerAgent }))
vi.mock('@/services/amp-registrations-service', () => ({ approveRegistration: reg.approveRegistration }))
vi.mock('@/lib/agent-registry', () => ({
  getAgent: (id: string) => (id === 'gw-1' && reg.pending ? { id, registrationStatus: 'pending' } : null),
  getAgentByName: (name: string) => (name === 'acme-sales' ? { name, label: 'Ana' } : null),
}))
vi.mock('@/lib/hosts-config', async (orig) => ({
  ...(await orig<typeof import('@/lib/hosts-config')>()),
  getOrganization: () => 'acme',
  getSelfHostId: () => 'office-mac',
  getPeerHosts: () => [],
  setOrganization: vi.fn(() => ({ success: true })),
}))

let tmp: string
let svc: typeof import('@/services/email-gateway-service')
let settings: typeof import('@/lib/email-settings')
let routing: typeof import('@/lib/email-routing')
let gw: typeof import('@/lib/email-gateway')

const PASSWORD = 'S3cret-app-PASSWORD-xyz'
const fakeSupervisor = { port: () => null as number | null, start: vi.fn(async () => 'running'), stop: vi.fn(async () => undefined), restart: vi.fn(async () => 'running'), status: () => ({ state: 'stopped', exitsInWindow: 0, lastLines: [] }) }
const oneShot = vi.fn()

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'email-f170-'))
  vi.stubEnv('HOME', tmp)
  settings = await import('@/lib/email-settings')
  routing = await import('@/lib/email-routing')
  gw = await import('@/lib/email-gateway')
  svc = await import('@/services/email-gateway-service')
  svc.emailDeps.supervisor = () => fakeSupervisor as any
  svc.emailDeps.runOneShot = oneShot as any
  // A fixed feature set: each test turns on what it checks
  gw.PINNED_RELEASE.features.splice(0, Infinity, 'check-mailbox', 'test-send')
})
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** A gateway "installed" at version 1.0.0, no mailbox */
function freshInstall() {
  fs.rmSync(path.join(tmp, '.aimaestro'), { recursive: true, force: true })
  vault.clear()
  const s = settings.emptySettings()
  s.gateway.version = '1.0.0'
  settings.saveEmailSettings(s)
  fs.mkdirSync(path.dirname(gw.bundlePath('1.0.0')), { recursive: true })
  fs.writeFileSync(gw.bundlePath('1.0.0'), '// fake')
}

const checkOk = (extra: Record<string, unknown> = {}) => ({
  ok: true, exitCode: 0,
  // The gateway 0.2.18 --check-mailbox answer
  data: { ok: true, folder: { path: 'INBOX', messages: 12408, uidValidity: 1, uidNext: 500 }, folders: ['INBOX', '[Gmail]/Spam', '[Gmail]/Sent Mail'],
    spam: { path: '[Gmail]/Spam', uidValidity: 2, uidNext: 40 }, sent: { path: '[Gmail]/Sent Mail' }, headersRead: 200,
    authservIds: [{ id: 'mx.google.com', mails: 190 }], ownDomain: 'acme.example', ownDomainMail: { mails: 60, authenticated: true, authservId: 'mx.google.com' },
    addresses: [{ address: 'sales@acme.example', mails: 31 }, { address: 'someone@outside.example', mails: 9 }], ...extra },
})

const connectBody = { address: 'desk@acme.example', password: PASSWORD, imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 }, defaultAgent: 'acme-desk' }

async function connect() {
  oneShot.mockResolvedValueOnce(checkOk())
  reg.registerAgent.mockResolvedValueOnce({ status: 200, data: { address: 'email-gateway-office-mac@acme.aimaestro.local', agent_id: 'gw-1', api_key: 'amp_live_sk_gatewaykey123' } })
  return svc.connectMailbox({ ...connectBody }, '10.0.0.7')
}

// ---------------------------------------------------------------------------

describe('vault names (spec 3.3)', () => {
  it('upper case, other characters _, a second gets _2, and the name fits 64', () => {
    expect(settings.vaultNameFor('desk-acme-example', [])).toBe('AIM_EMAIL_DESK_ACME_EXAMPLE_PASSWORD')
    expect(settings.vaultNameFor('desk-acme-example', ['AIM_EMAIL_DESK_ACME_EXAMPLE_PASSWORD'])).toBe('AIM_EMAIL_DESK_ACME_EXAMPLE_2_PASSWORD')
    const long = settings.vaultNameFor('a'.repeat(80), [])
    expect(long.length).toBe(64)
    const second = settings.vaultNameFor('a'.repeat(80), [long])
    expect(second.length).toBe(64)
    expect(second.endsWith('_2_PASSWORD')).toBe(true)
    expect(settings.mailboxNameFor('Desk@Acme.Example')).toBe('desk-acme-example')
    expect(settings.gatewayAgentName('Office Mac.local')).toBe('email-gateway-office-mac-local')
  })
})

describe('input checks (spec 4.3)', () => {
  it('refuses a line break in an address, a space in an agent name, a port out of range', () => {
    expect(settings.isAddress('a@b.example\r\nBcc: x@y.example')).toBe(false)
    expect(settings.isAgentName('acme sales')).toBe(false)
    expect(settings.isPort(70000)).toBe(false)
    expect(settings.isHostName('imap.gmail.com;rm -rf')).toBe(false)
    expect(settings.isLine('Ana\nBcc: x')).toBe(false)
  })
  it('the service refuses them before anything is stored', async () => {
    freshInstall()
    expect((await svc.connectMailbox({ ...connectBody, address: 'desk@acme.example\r\nBcc: x@y.example' }, 'x')).status).toBe(400)
    expect((await svc.connectMailbox({ ...connectBody, imap: { host: 'imap.gmail.com', port: 0 } }, 'x')).status).toBe(400)
    expect((await svc.connectMailbox({ ...connectBody, defaultAgent: 'acme desk' }, 'x')).status).toBe(400)
    expect(vault.size).toBe(0)
  })
})

describe('the settings file', () => {
  it('an unreadable file is kept as a copy and never saved over', () => {
    const file = path.join(tmp, '.aimaestro', 'email', 'settings.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ "mailboxes": [ broken')
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const s = settings.loadEmailSettings()
    err.mockRestore()
    expect(s.mailboxes).toEqual([])
    expect(fs.readFileSync(`${file}.bad`, 'utf8')).toBe('{ "mailboxes": [ broken')
    expect(() => settings.saveEmailSettings(s)).toThrow(/cannot be read/)
    expect(fs.readFileSync(file, 'utf8')).toBe('{ "mailboxes": [ broken')
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  })
})

describe('defaults (spec 1.10)', () => {
  it('a new mailbox and address match the table', () => {
    const mb = settings.newMailbox({ address: 'Desk@acme.example', username: 'desk@acme.example', imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 }, authservId: 'MX.google.com', defaultAgent: 'acme-desk' })
    expect(mb).toMatchObject({ name: 'desk-acme-example', domain: 'acme.example', spam: 'count', defaultReceive: 'off', maxSendsPerDay: 1800, authservId: 'mx.google.com', folder: 'INBOX' })
    const a = settings.newAddress('Sales@acme.example', 'acme-sales', settings.senderDefaults('Ana', 'acme'))
    expect(a).toMatchObject({ address: 'sales@acme.example', receive: 'trial', send: false, copies: [], sendAgents: [], fromName: 'Ana from Acme', signature: 'Ana · AI team member, Acme' })
  })
})

describe('routing.yaml (spec 3.1)', () => {
  function sample() {
    const s = settings.emptySettings()
    s.timezone = 'America/New_York'
    s.allowedRecipients = ['@acme.example']
    s.businessHours = { days: ['mon', 'tue'], start: '08:00', end: '18:00' }
    const mb = settings.newMailbox({ address: 'desk@acme.example', username: 'desk@acme.example', imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 }, authservId: 'mx.google.com', defaultAgent: 'acme-desk' })
    const sales = settings.newAddress('sales@acme.example', 'acme-sales', { fromName: 'Ana from Acme', signature: 'Ana · AI team member, Acme' })
    sales.copies = ['acme-manager']
    sales.receive = 'live'
    sales.send = true
    sales.live = { fromUid: 500, state: 'accepted', tries: 1, requestedAt: '2026-12-17T00:00:00Z' }
    sales.fromRules = [{ from: '@bigcustomer.example', agents: ['acme-key-accounts'] }]
    sales.urgentRules = [{ from: '@monitor.example', subjectPrefix: '[ALERT', maxPerHour: 6 }]
    sales.urgent = true
    sales.urgentEscalateTo = ['acme-ops']
    const quotes = settings.newAddress('quotes@acme.example', 'acme-quotes', { fromName: 'Quotes from Acme', signature: '' })
    quotes.schedule = { every: '30m', businessHours: true }
    quotes.live = { fromUid: 400, untilUid: 520, state: 'ending', tries: 1, requestedAt: '2026-12-17T00:00:00Z' }
    mb.addresses = [sales, quotes]
    s.mailboxes = [mb]
    s.hold = ['acme-away']
    return s
  }

  it('matches the golden file', () => {
    expect(routing.routingYaml(sample(), 'acme', ['send-cap', 'sender-identity'])).toBe(`routes:
  sales@acme.example:
    agents:
      - acme-sales
      - acme-manager
    urgent: true
    from_rules:
      - from: "@bigcustomer.example"
        agent: acme-key-accounts
    urgent_rules:
      - from: "@monitor.example"
        subject_prefix: "[ALERT"
        max_per_hour: 6
  quotes@acme.example:
    agent: acme-quotes
imap:
  timezone: America/New_York
  business_hours:
    days:
      - mon
      - tue
    start: 08:00
    end: 18:00
  schedules:
    every-5m:
      every: 5m
    every-30m:
      every: 30m
    every-5m-business:
      every: 5m
      window: business_hours
    every-30m-business:
      every: 30m
      window: business_hours
  hold:
    - acme-away
  mailboxes:
    desk-acme-example:
      tenant: acme
      host: imap.gmail.com
      port: 993
      credential: desk-acme-example
      authserv_id: mx.google.com
      folder: INBOX
      spam:
        folder: auto
        mode: count
      groups:
        every-5m:
          schedule: every-5m
          aliases:
            - sales@acme.example
          default: true
        every-30m-business:
          schedule: every-30m-business
          aliases:
            - quotes@acme.example
      default_agent: acme-desk
      smtp:
        host: smtp.gmail.com
        port: 465
      live_aliases:
        - alias: sales@acme.example
          from_uid: 500
        - alias: quotes@acme.example
          from_uid: 400
          until_uid: 520
      max_sends_per_day: 1800
  outbound:
    send_as:
      sales@acme.example:
        mailbox: desk-acme-example
        agents:
          - acme-sales
        from_name: Ana from Acme
        signature: Ana · AI team member, Acme
    allowed_recipients:
      - "@acme.example"
  timers:
    watchdog:
      ack_within: 15m
      escalate_to:
        - acme-ops
`)
  })

  it('writes the G13 and G14 keys only for a gateway that has them (0.2.17 refuses unknown keys)', () => {
    const doc = routing.buildRouting(sample(), 'acme', []) as any
    expect(doc.imap.mailboxes['desk-acme-example'].max_sends_per_day).toBeUndefined()
    expect(doc.imap.outbound.send_as['sales@acme.example']).toEqual({ mailbox: 'desk-acme-example', agents: ['acme-sales'] })
  })

  it('passes the check, and has no secret and no AMP address in it', () => {
    const text = routing.routingYaml(sample(), 'acme')
    expect(() => routing.checkRoutingLocally(parseYaml(text))).not.toThrow()
    expect(text).not.toMatch(/password|api_key|token|aimaestro\.local/i)
  })

  it('Off and Trial are a group and a route, never live_aliases; Anyone drops allowed_recipients', () => {
    const s = sample()
    for (const a of s.mailboxes[0].addresses) { a.receive = 'trial'; delete a.live; a.send = false }
    s.allowedRecipients = null
    const doc = routing.buildRouting(s, 'acme') as any
    const mb = doc.imap.mailboxes['desk-acme-example']
    expect(mb.live_aliases).toBeUndefined()
    expect(mb.smtp).toBeUndefined()
    expect(doc.imap.outbound).toBeUndefined()
  })

  it('the check refuses what the gateway refuses', () => {
    const bad = (mut: (d: any) => void) => { const d = routing.buildRouting(sample(), 'acme') as any; mut(d); return () => routing.checkRoutingLocally(d) }
    expect(bad(d => { d.routes['sales@acme.example'].agent = 'x' })).toThrow(/agent or agents/)
    expect(bad(d => { d.imap.mailboxes['desk-acme-example'].groups['every-30m-business'].default = true })).toThrow(/exactly one group/)
    expect(bad(d => { d.imap.mailboxes['desk-acme-example'].live_aliases.push({ alias: 'nobody@acme.example', from_uid: 1 }) })).toThrow(/in no group/)
    expect(bad(d => { d.imap.mailboxes['desk-acme-example'].password = 'x' })).toThrow(/secrets/)
    expect(bad(d => { delete d.imap.mailboxes['desk-acme-example'].smtp })).toThrow(/has no smtp/)
    expect(bad(d => { delete d.imap.business_hours })).toThrow(/business_hours/)
  })

  it('the child gets only what it needs, credentials go to fd 3', () => {
    const env = routing.buildChildEnv({ port: 4100, maestroPort: 23000, identity: { address: 'gw@acme.aimaestro.local', tenant: 'acme' }, signingKeyFile: '/k',
      dirs: { state: '/s', attachments: '/a', routing: '/r' }, smtpLive: false }, { HOME: '/h', PATH: '/bin', SOME_KEY: 'leak' } as any)
    expect(env).toMatchObject({ PORT: '4100', BIND_ADDRESS: '127.0.0.1', AMP_AUTO_BOOTSTRAP: 'false', OUTBOUND_SOURCE: 'amp-pending', MAIL_IMAP_MODE: 'live', MAIL_SMTP_MODE: 'off', CREDENTIALS_FD: '3', SETTINGS_READ_ONLY: 'true', OPERATOR_EMAILS: '' })
    expect(env.SOME_KEY).toBeUndefined()
    expect(env.MAIL_ALLOW_FIRST_RUN).toBeUndefined()
    expect(env.CREDENTIALS_FILE).toBeUndefined()
    expect(env.ADMIN_TOKEN).toBeUndefined()
    expect(env.AMP_ATTACHMENT_ORIGINS).toBeUndefined()
    // G10: origins only (no path, no user), http(s) only, junk left out so the gateway still starts
    expect(routing.attachmentOrigins(['http://100.64.0.2:23000/api', 'https://user:pw@mini.example.ts.net', 'ftp://x.example', 'nope', undefined, 'http://a,b:23000', 'http://100.64.0.2:23000']))
      .toEqual(['http://100.64.0.2:23000', 'https://mini.example.ts.net'])
    expect(JSON.parse(routing.credentialsJson([{ name: 'm', username: 'u', password: 'p' }], 'k', 't'))).toEqual({ mailboxes: { m: { username: 'u', app_password: 'p' } }, amp: { api_key: 'k' }, admin_token: 't' })
  })
})

describe('connect, registration and secrets (spec 2.5, 4.1, 4.2)', () => {
  beforeEach(() => { freshInstall(); oneShot.mockReset(); reg.registerAgent.mockReset(); reg.approveRegistration.mockReset(); reg.pending = true })

  it('registers the gateway as an assistant named for the host, approves it in the same call, and keeps the key out of settings', async () => {
    const r = await connect()
    expect(r.status).toBe(201)
    expect(reg.registerAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'email-gateway-office-mac', tenant: 'acme', kind: 'assistant', key_algorithm: 'Ed25519' }), null)
    expect(reg.approveRegistration).toHaveBeenCalledWith('gw-1')
    const key = path.join(tmp, '.aimaestro', 'email-gateway', 'keys', 'amp-signing-key.pem')
    expect((fs.statSync(key).mode & 0o777).toString(8)).toBe('600')
    expect(vault.get('AIM_EMAIL_GATEWAY_AMP_KEY')).toBe('amp_live_sk_gatewaykey123')
    expect(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_PASSWORD')).toBe(PASSWORD)
    // The check returns only the mailbox's own domain
    expect((r.data as any).check.addresses).toEqual([{ address: 'sales@acme.example', count: 31 }])
    const s = settings.loadEmailSettings()
    expect(s.allowedRecipients).toEqual(['@acme.example'])
    expect(s.identity).toMatchObject({ name: 'email-gateway-office-mac', agentId: 'gw-1' })
    // The password went to the one-shot check on stdin, never in argv; flags and values are separate arguments
    const [, args, io] = oneShot.mock.calls[0]
    expect(args.join(' ')).not.toContain(PASSWORD)
    expect(io.stdin).toBe(PASSWORD)
    expect(io.credentials).toBeUndefined()
    expect(args).toEqual(['--check-mailbox', '--host', 'imap.gmail.com', '--port', '993', '--user', 'desk@acme.example', '--domain', 'acme.example', '--headers', '200', '--folder', 'INBOX'])
  })

  it('a peer that does not answer is named, and Connect waits for the person', async () => {
    const hc = await import('@/lib/hosts-config')
    const spy = vi.spyOn(hc, 'getPeerHosts').mockReturnValue([{ id: 'office-mini', name: 'office-mini', url: 'http://10.0.0.9:23000', enabled: true } as any])
    const realFetch = svc.emailDeps.fetch
    svc.emailDeps.fetch = (async () => { throw new Error('timeout') }) as any
    const r = await svc.connectMailbox({ ...connectBody }, 'x')
    expect(r.status).toBe(409)
    expect((r.data as any).details.unreachable).toEqual(['office-mini'])
    svc.emailDeps.fetch = (async () => new Response(JSON.stringify({ mailboxes: [{ address: 'desk@acme.example' }] }), { status: 200 })) as any
    expect(((await svc.connectMailbox({ ...connectBody }, 'x')).data as any).message).toBe('This mailbox is already connected on office-mini')
    svc.emailDeps.fetch = realFetch
    spy.mockRestore()
    expect(vault.size).toBe(0)
  })

  it('a refused password stores nothing', async () => {
    oneShot.mockResolvedValueOnce({ ok: false, exitCode: 1, data: { ok: false, error: 'login-refused' } })
    const r = await svc.connectMailbox({ ...connectBody }, 'x')
    expect(r.status).toBe(502)
    expect((r.data as any).message).toMatch(/refused the password/)
    expect(vault.size).toBe(0)
    expect(settings.loadEmailSettings().mailboxes).toEqual([])
  })

  it('no route answer, log line, change log or routing file carries a secret', async () => {
    const logged: string[] = []
    const spies = (['log', 'warn', 'error'] as const).map(k => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')) }))
    await connect()
    oneShot.mockResolvedValue(checkOk())
    const answers = [
      await svc.getEmailState(), await svc.getEmailChanges(undefined), svc.getEmailRouting(), await svc.checkMailboxNow('desk-acme-example'),
      await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { agent: 'acme-sales' }, 'x'),
      await svc.updateMailboxSettings('desk-acme-example', { spam: 'ignore' }, 'x'),
      await svc.changeMailboxPassword('desk-acme-example', { password: 'N3w-app-PASSWORD-abc' }, 'x'),
    ]
    spies.forEach(s => s.mockRestore())
    const secrets = [PASSWORD, 'N3w-app-PASSWORD-abc', 'amp_live_sk_gatewaykey123']
    const files = [path.join(tmp, '.aimaestro', 'email', 'changes.jsonl'), path.join(tmp, '.aimaestro', 'email', 'settings.json'), path.join(tmp, '.aimaestro', 'email-gateway', 'routing.yaml')]
      .filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, 'utf8'))
    for (const text of [...answers.map(a => JSON.stringify(a)), ...logged, ...files]) {
      for (const secret of secrets) expect(text).not.toContain(secret)
    }
    // The change log has who and what
    const changes = (await svc.getEmailChanges(undefined)).data as any
    expect(changes.changes.some((c: any) => c.what === 'Connected desk@acme.example' && c.by === '10.0.0.7')).toBe(true)
  })

  it('the gateway validates the settings (--validate-routing - --credentials) before they are written', async () => {
    await connect()
    gw.PINNED_RELEASE.features.push('validate-routing')
    try {
      oneShot.mockResolvedValueOnce({ ok: false, exitCode: 1, data: { ok: false, errors: [{ scope: 'mailbox', name: 'desk-acme-example', message: 'imap.mailboxes.desk-acme-example.folder is required' }] } })
      const r = await svc.updateMailboxSettings('desk-acme-example', { spam: 'deliver' }, 'x')
      expect(r.status).toBe(400)
      expect(r.data).toMatchObject({ message: 'imap.mailboxes.desk-acme-example.folder is required', field: 'imap.mailboxes.desk-acme-example' })
      const [, args, io] = oneShot.mock.calls.at(-1)!
      expect(args).toEqual(['--validate-routing', '-', '--credentials', 'desk-acme-example'])
      expect(io.stdin).toContain('desk-acme-example:')
      expect(settings.loadEmailSettings().mailboxes[0].spam).not.toBe('deliver')
    } finally {
      gw.PINNED_RELEASE.features.splice(gw.PINNED_RELEASE.features.indexOf('validate-routing'), 1)
    }
  })

  it('a server change resets every address to Trial; the password is required for it', async () => {
    await connect()
    const s = settings.loadEmailSettings()
    const a = settings.newAddress('sales@acme.example', 'acme-sales', { fromName: 'x', signature: '' })
    a.receive = 'live'; a.send = true; a.live = { fromUid: 1, state: 'accepted', tries: 1, requestedAt: 'x' }
    s.mailboxes[0].addresses = [a]
    settings.saveEmailSettings(s)
    expect((await svc.changeMailboxPassword('desk-acme-example', { imap: { host: 'imap.other.example', port: 993 } }, 'x')).status).toBe(400)
    oneShot.mockResolvedValueOnce(checkOk())
    const r = await svc.changeMailboxPassword('desk-acme-example', { password: 'N3w-app-PASSWORD-abc', imap: { host: 'imap.other.example', port: 993 } }, 'x')
    expect(r.data).toEqual({ changed: true, backToTrial: true })
    const after = settings.loadEmailSettings().mailboxes[0]
    expect(after.imap.host).toBe('imap.other.example')
    expect(after.addresses[0]).toMatchObject({ receive: 'trial', send: false })
    expect(after.addresses[0].live).toBeUndefined()
  })

  it('Send turns on only when the test mail arrived from the alias', async () => {
    await connect()
    const s = settings.loadEmailSettings()
    const a = settings.newAddress('sales@acme.example', 'acme-sales', { fromName: 'Ana from Acme', signature: '' })
    a.receive = 'live'; a.live = { fromUid: 1, state: 'accepted', tries: 1, requestedAt: 'x' }
    s.mailboxes[0].addresses = [a]
    settings.saveEmailSettings(s)
    oneShot.mockResolvedValueOnce({ ok: true, exitCode: 0, data: { ok: true, alias: 'sales@acme.example', messageId: '<m1>', arrived: { found: true, folder: 'INBOX', from: 'desk@acme.example', fromName: null, fromIsAlias: false }, sentCopy: 'provider' } })
    expect((await svc.testEmailSend('desk-acme-example', 'sales@acme.example', 'x')).data).toMatchObject({ passed: false, send: false })
    expect(settings.loadEmailSettings().mailboxes[0].addresses[0].send).toBe(false)
    oneShot.mockResolvedValueOnce({ ok: true, exitCode: 0, data: { ok: true, alias: 'sales@acme.example', messageId: '<m2>', arrived: { found: true, folder: 'INBOX', from: 'Sales@acme.example', fromName: 'Ana from Acme', fromIsAlias: true }, sentCopy: 'no-sent-folder' } })
    expect((await svc.testEmailSend('desk-acme-example', 'sales@acme.example', 'x')).data).toMatchObject({ passed: true, send: true, sentCopy: 'no-sent-folder' })
    const args = oneShot.mock.calls.at(-1)![1] as string[]
    expect(args.slice(0, 2)).toEqual(['--test-send', 'sales@acme.example'])
    expect(args).toContain('--from-name')
    expect(args.join(' ')).not.toContain(PASSWORD)
    expect(settings.loadEmailSettings().mailboxes[0].addresses[0].send).toBe(true)
    // Send cannot be turned on by a plain update
    expect((await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { send: true }, 'x')).status).toBe(400)
  })

  it('going Live reads UIDNEXT; a second sender warns; copies stay copies', async () => {
    await connect()
    oneShot.mockResolvedValueOnce(checkOk({ folder: { path: 'INBOX', messages: 1, uidValidity: 1, uidNext: 777 } }))
    const r = await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { agent: 'acme-sales', receive: 'live', sendAgents: ['acme-other'], copies: ['acme-manager'] }, 'x')
    expect(r.data).toEqual({ address: 'sales@acme.example', warnings: ['second-sender'] })
    const a = settings.loadEmailSettings().mailboxes[0].addresses[0]
    expect(a.live).toMatchObject({ fromUid: 777, state: 'pending', tries: 1 })
    expect(a.fromName).toBe('Ana from Acme')
    const doc = parseYaml(fs.readFileSync(path.join(tmp, '.aimaestro', 'email-gateway', 'routing.yaml'), 'utf8'))
    expect(doc.routes['sales@acme.example']).toEqual({ agents: ['acme-sales', 'acme-manager'] })
  })
})

describe('the cut-over (spec 2.6)', () => {
  const mb = () => {
    const m = settings.newMailbox({ address: 'desk@acme.example', username: 'u', imap: { host: 'h.example', port: 993 }, smtp: { host: 'h.example', port: 465 }, authservId: 'a', defaultAgent: 'd' })
    const a = settings.newAddress('sales@acme.example', 'acme-sales', { fromName: '', signature: '' })
    a.receive = 'live'
    a.live = { fromUid: 100, state: 'pending', tries: 1, requestedAt: 'x' }
    m.addresses = [a]
    return m
  }
  const stats = (o: Partial<ReturnType<typeof svc.readMailboxStats> & object> = {}) => ({ trial: {}, quarantined: 0, liveAccepted: [], liveRefused: [], today: null, maxSendsPerDay: null, ...o })

  it('waits until the gateway took the entry, then says since when', async () => {
    const m = mb()
    expect(await svc.reconcileLive(m, stats(), null, async () => 1)).toBe(false)
    expect(m.addresses[0].live?.state).toBe('pending')
    expect(await svc.reconcileLive(m, stats({ liveAccepted: [{ alias: 'sales@acme.example', fromUid: 100 }] }), null, async () => 1, new Date('2026-12-17T14:32:00Z'))).toBe(true)
    expect(m.addresses[0].live).toMatchObject({ state: 'accepted', since: '2026-12-17T14:32:00.000Z' })
  })

  it('a refused entry takes a new UIDNEXT, at most 3 times, then goes back to Trial', async () => {
    const m = mb()
    let uid = 200
    const next = async () => uid++
    for (let i = 0; i < 2; i++) {
      const refused = [{ alias: 'sales@acme.example', fromUid: m.addresses[0].live!.fromUid }]
      expect(await svc.reconcileLive(m, stats({ liveRefused: refused }), null, next)).toBe(true)
    }
    expect(m.addresses[0].live).toMatchObject({ fromUid: 201, tries: 3, state: 'pending' })
    await svc.reconcileLive(m, stats({ liveRefused: [{ alias: 'sales@acme.example', fromUid: 201 }] }), null, next)
    expect(m.addresses[0].live).toBeUndefined()
    expect(m.addresses[0]).toMatchObject({ receive: 'trial', note: 'Mail is arriving fast. Try again in a minute.' })
  })

  it('an ending entry goes once every cursor passed until_uid', async () => {
    const m = mb()
    m.addresses[0].live = { fromUid: 100, untilUid: 150, state: 'ending', tries: 1, requestedAt: 'x' }
    // The alias's own group in the mailbox's folder; the spam folder's cursor never counts
    const health = (inbox: number, spam: number) => ({ mail: { mailboxes: { 'desk-acme-example': { groups: { 'INBOX#every-5m': { cursor: inbox }, 'INBOX#every-30m': { cursor: 1 }, '#spam': { cursor: spam } } } } } })
    expect(await svc.reconcileLive(m, stats(), health(140, 900), async () => 1)).toBe(false)
    expect(await svc.reconcileLive(m, stats(), health(150, 3), async () => 1)).toBe(true)
    expect(m.addresses[0].live).toBeUndefined()
  })
})

describe('status in plain words (spec 2.7)', () => {
  const now = Date.parse('2026-12-17T15:00:00Z')
  const mb = { name: 'desk', imap: { host: 'imap.example.com' } }
  const h = (m: Record<string, unknown>, reasons: string[] = [], outbound = { retryBacklog: 0 }) => ({ mail: { reasons, outbound, mailboxes: { desk: { state: 'ok', errors: [], groups: {}, ...m } } } })

  it('maps each row of the table by code and reason', () => {
    expect(svc.mailboxStatus(h({ lastLoginOkAt: '2026-12-17T14:58:00Z' }), mb, now)).toMatchObject({ level: 'ok', text: 'Connected · checked 2 min ago' })
    expect(svc.mailboxStatus(h({ groups: { g: { pendingUids: 3 } } }), mb, now).notes).toContain('Mail waiting: 3')
    expect(svc.mailboxStatus(h({ state: 'login-backoff', errors: [{ path: 'login', code: 'login-refused' }] }), mb, now)).toMatchObject({ level: 'error', action: 'change-password' })
    expect(svc.mailboxStatus(h({ state: 'login-backoff', errors: [{ path: 'connection', code: 'network-error' }] }), mb, now).text).toBe('Cannot reach imap.example.com. We try again in a few minutes.')
    expect(svc.mailboxStatus(h({ lastLoginOkAt: '2026-12-17T14:40:00Z' }, ['poll-stale:desk:g']), mb, now).text).toBe('No check for 20 minutes.')
    expect(svc.mailboxStatus(h({}, ['cursor-stuck:desk:g']), mb, now)).toMatchObject({ text: 'Mail waits and does not move.', action: 'restart' })
    expect(svc.mailboxStatus(h({ state: 'config-error', errors: [{ path: 'imap.mailboxes.desk.authserv_id', code: 'config-error' }] }), mb, now)).toMatchObject({ level: 'error', path: 'imap.mailboxes.desk.authserv_id' })
    expect(svc.mailboxStatus(h({ state: 'stopped', errors: [{ path: 'state', code: 'first-run-refused' }] }), mb, now)).toMatchObject({ text: 'The email service lost its place.', action: 'start-from-now' })
    expect(svc.mailboxStatus(h({ state: 'state-error', errors: [{ path: 'state', code: 'state-error' }] }), mb, now)).toMatchObject({ action: 'start-from-now' })
    expect(svc.mailboxStatus(h({ deadLettersOpen: 2 }), mb, now).notes).toContain('2 mails could not be delivered after 5 tries. They are still in your mailbox.')
    expect(svc.mailboxStatus(h({ heldOpen: 14 }), mb, now).notes).toContain('14 mails wait for paused agents.')
    expect(svc.mailboxStatus(h({}, [], { retryBacklog: 2 }), mb, now).notes).toContain('2 mails are waiting to be sent; your provider is slow to answer.')
  })
})

describe('the supervisor (spec 2.1)', () => {
  function fakeChild() {
    const c: any = new EventEmitter()
    c.pid = Math.floor(Math.random() * 100000) + 1
    c.stdout = new PassThrough(); c.stderr = new PassThrough()
    c.fd3 = new PassThrough(); c.received = ''
    c.fd3.on('data', (d: Buffer) => { c.received += d.toString() })
    c.stdio = [null, c.stdout, c.stderr, c.fd3]
    c.kill = vi.fn((sig: string) => { setTimeout(() => c.emit('exit', null, sig), 0) })
    return c
  }
  const plan = { command: { args: ['/b.mjs'], cwd: '/' }, version: '1.0.0', port: 4100, env: { PORT: '4100' }, credentials: 'mailboxes: {}' }

  it('restarts after 5 s, 30 s, 2 min, 5 min, and stops after 5 exits in 10 minutes', async () => {
    vi.useFakeTimers()
    let now = 0
    const children: any[] = []
    const sup = new gw.GatewaySupervisor({ prepare: async () => ({ ...plan }), spawn: (() => { const c = fakeChild(); children.push(c); return c }) as any, now: () => now, logFile: () => path.join(tmp, 'gw.log'), pidFile: () => path.join(tmp, 'gw-x.pid') })
    await sup.start()
    expect(children[0].received).toBe('mailboxes: {}')
    const waits: number[] = []
    for (let i = 0; i < 4; i++) {
      children[i].emit('exit', 1, null)
      waits.push(sup.status().nextRestartAt! - now)
      now = sup.status().nextRestartAt!
      await vi.advanceTimersByTimeAsync(waits[i])
    }
    expect(waits).toEqual([5_000, 30_000, 120_000, 300_000])
    expect(children).toHaveLength(5)
    children[4].emit('exit', 1, null)
    expect(sup.status().state).toBe('failing')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(children).toHaveLength(5)
    // Restart by hand clears it
    await sup.start({ byHand: true })
    expect(children).toHaveLength(6)
    vi.useRealTimers()
  })

  it('concurrent starts share one child; a stop during the start wins; a stale gateway is stopped first', async () => {
    const children: any[] = []
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const pidFile = path.join(tmp, 'gw.pid')
    fs.writeFileSync(pidFile, '424242')
    const stale: number[] = []
    const sup = new gw.GatewaySupervisor({ prepare: async () => { await gate; return { ...plan } }, spawn: (() => { const c = fakeChild(); children.push(c); return c }) as any,
      logFile: () => path.join(tmp, 'gw.log'), pidFile: () => pidFile, isGatewayPid: async pid => { stale.push(pid); return false } })
    const a = sup.start(); const b = sup.start()
    release()
    await Promise.all([a, b])
    expect(children).toHaveLength(1)
    expect(stale).toContain(424242)
    expect(fs.readFileSync(pidFile, 'utf8')).toBe(String(children[0].pid))
    await sup.stop()
    expect(fs.existsSync(pidFile)).toBe(false)
    let release2!: () => void
    const gate2 = new Promise<void>(r => { release2 = r })
    const sup2 = new gw.GatewaySupervisor({ prepare: async () => { await gate2; return { ...plan } }, spawn: (() => { const c = fakeChild(); children.push(c); return c }) as any, logFile: () => path.join(tmp, 'gw.log'), pidFile: () => path.join(tmp, 'gw2.pid') })
    const starting = sup2.start()
    const stopping = sup2.stop()
    release2()
    await Promise.all([starting, stopping])
    expect(children).toHaveLength(1)
    expect(sup2.status().state).toBe('stopped')
  })

  it('restarts above 320 MB, sends SIGTERM on stop, and starts nothing without a mailbox', async () => {
    const children: any[] = []
    let rss = 100 * 1024
    const sup = new gw.GatewaySupervisor({ prepare: async () => ({ ...plan }), spawn: (() => { const c = fakeChild(); children.push(c); return c }) as any, rssKb: async () => rss, logFile: () => path.join(tmp, 'gw.log'), pidFile: () => path.join(tmp, 'gw-x.pid') })
    await sup.start()
    expect(await sup.checkMemory()).toBe(false)
    rss = 400 * 1024
    expect(await sup.checkMemory()).toBe(true)
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
    expect(children).toHaveLength(2)
    await sup.stop()
    expect(children[1].kill).toHaveBeenCalledWith('SIGTERM')
    expect(sup.status().state).toBe('stopped')
    const idle = new gw.GatewaySupervisor({ prepare: async () => null, spawn: (() => { throw new Error('no') }) as any })
    expect(await idle.start()).toBe('stopped')
  })

  it('one one-shot per mailbox at a time', async () => {
    let running = 0, max = 0
    const job = () => gw.oneAtATime('m', async () => { running++; max = Math.max(max, running); await new Promise(r => setTimeout(r, 5)); running-- })
    await Promise.all([job(), job(), job()])
    expect(max).toBe(1)
  })
})

describe('the gateway command (one place)', () => {
  it('runs app/<version>/email-gateway-<version>.mjs', () => {
    const dir = path.join(tmp, '.aimaestro', 'email-gateway', 'app', '0.2.19')
    expect(gw.gatewayCommand('0.2.19')).toBeNull()
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'email-gateway-0.2.19.mjs'), '')
    expect(gw.gatewayCommand('0.2.19')).toEqual({ args: [path.join(dir, 'email-gateway-0.2.19.mjs')], cwd: dir })
    expect(gw.gatewayCommand('../x')).toBeNull()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('the gateway /api/stats answer (0.2.18)', () => {
  it('reads the cut-over from liveAliases[].state and the day from last24h', () => {
    const stats = { mailboxes: { m: { last24h: { mailsSent: 3, recipientsSent: 5, imapBytesRead: 2097152 }, maxSendsPerDay: 1800, trial: { 'sales@acme.example': 4, default: 2 }, quarantined: 1,
      spamFolder: '[Gmail]/Spam', liveAliases: [{ alias: 'Sales@acme.example', folder: 'INBOX', fromUid: 10, untilUid: null, state: 'accepted' }, { alias: 'quotes@acme.example', folder: 'INBOX', fromUid: 11, state: 'refused' }, { alias: 'x@acme.example', fromUid: 12, state: 'waiting' }],
      recentSends: [] } } }
    expect(svc.readMailboxStats(stats, 'm')).toEqual({ trial: { 'sales@acme.example': 4, default: 2 }, shadowSends: {}, error: null, quarantined: 1, liveAccepted: [{ alias: 'sales@acme.example', fromUid: 10 }],
      liveRefused: [{ alias: 'quotes@acme.example', fromUid: 11 }], today: { sends: 3, recipients: 5, bytesRead: 2097152 }, maxSendsPerDay: 1800 })
    expect(svc.readMailboxStats(stats, 'other')).toBeNull()
  })
})

describe('install (spec 2.2)', () => {
  it('keeps only a file with the pinned hash', () => {
    const bytes = Buffer.from('export default 1')
    const sha = require('crypto').createHash('sha256').update(bytes).digest('hex')
    const r = { version: '9.9.9', url: 'https://example.com/g.mjs', sha256: sha, stateFormatChange: false, features: [] }
    expect(() => gw.installBundle(Buffer.from('other'), r)).toThrow(/SHA-256/)
    expect(fs.existsSync(gw.bundlePath('9.9.9'))).toBe(false)
    expect(gw.installBundle(bytes, r)).toEqual({ version: '9.9.9' })
    expect(gw.isInstalled('9.9.9')).toBe(true)
    expect(() => gw.installBundle(bytes, { ...r, version: '' })).toThrow(/pinned/)
  })
  it('pins the 0.2.21 release: .mjs and UI, https, the SHA256SUMS hashes, the /health features', () => {
    expect(gw.releasePinned()).toBe(true)
    expect(gw.PINNED_RELEASE.url).toMatch(/^https:\/\/github\.com\/23blocks-OS\/aimaestro-gateways\/releases\/download\/email-gateway-v0\.2\.21\/email-gateway-0\.2\.21\.mjs$/)
    expect(gw.PINNED_RELEASE.sha256).toBe('0bf72378e2022689e9554f02eda17bf2c1fc03d2c0afa3e6ee4201e3904b9826')
    expect(gw.PINNED_RELEASE.ui?.sha256).toBe('9b21a778339b13d4e618ff2fb0af0860cb199ac04a0c3ce60bab343027918fb5')
    // As the gateway's src/health.ts FEATURES lists them
    const pinned = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lib', 'email-gateway-release.json'), 'utf8'))
    for (const f of ['send-mode', 'attachments-amp', 'oauth', 'starttls']) expect(pinned.features).toContain(f)
  })
  it('knows which Node runs the gateway', () => {
    expect(gw.nodeSupportsGateway('22.23.4')).toBe(true)
    expect(gw.nodeSupportsGateway('22.23.3')).toBe(false)
    expect(gw.nodeSupportsGateway('24.22.1')).toBe(true)
    expect(gw.nodeSupportsGateway('23.9.0')).toBe(false)
    expect(gw.nodeSupportsGateway('26.0.0')).toBe(true)
  })
})

describe('external commands are argv only (spec 4.3)', () => {
  it('no exec, no shell', () => {
    for (const f of ['services/email-gateway-service.ts', 'lib/email-gateway.ts', 'lib/email-routing.ts', 'lib/email-settings.ts']) {
      const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8')
      expect(src).not.toMatch(/\bexec\(|execSync|shell:\s*true|import\s*\{[^}]*\bexec\b[^}]*\}/)
    }
  })
})
