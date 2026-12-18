/**
 * Settings → Email phase 2 (F170, docs/design/email-page.md 9.1): Sign in with Google and Microsoft, more than one
 * mailbox, send Trial (G5), STARTTLS (G9), and the gating on the gateway's features.
 * Nothing here calls a provider, starts a real gateway, touches the real vault or tmux.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { parse as parseYaml } from 'yaml'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const vault = vi.hoisted(() => new Map<string, string>())
vi.mock('@/lib/secret-vault.mjs', () => ({
  setSecret: vi.fn(async (n: string, v: string) => { vault.set(n, v) }),
  getSecret: vi.fn(async (n: string) => vault.get(n) ?? null),
  deleteSecret: vi.fn(async (n: string) => { vault.delete(n) }),
  setSavedBackend: vi.fn(),
  explainBackendFailure: () => null,
}))
const reg = vi.hoisted(() => ({ registerAgent: vi.fn(), approveRegistration: vi.fn() }))
vi.mock('@/services/amp-service', () => ({ registerAgent: reg.registerAgent }))
vi.mock('@/services/amp-registrations-service', () => ({ approveRegistration: reg.approveRegistration }))
vi.mock('@/lib/agent-registry', () => ({ getAgent: () => null, getAgentByName: () => null }))
const peers = vi.hoisted(() => [] as { id: string; url: string; enabled?: boolean }[])
vi.mock('@/lib/hosts-config', async (orig) => ({
  ...(await orig<typeof import('@/lib/hosts-config')>()),
  getOrganization: () => 'acme',
  getSelfHostId: () => 'office-mac',
  getPeerHosts: () => peers,
  setOrganization: vi.fn(() => ({ success: true })),
}))

let tmp: string
let oauth: typeof import('@/lib/email-oauth')
let svc: typeof import('@/services/email-gateway-service')
let osvc: typeof import('@/services/email-oauth-service')
let settings: typeof import('@/lib/email-settings')
let routing: typeof import('@/lib/email-routing')
let gw: typeof import('@/lib/email-gateway')

const REFRESH = '1//refresh-TOKEN-abc-very-secret'
const ROTATED = '1//rotated-TOKEN-xyz-very-secret'
const SECRET = 'GOCSPX-client-SECRET-123'
const GOOGLE_ID = '1234567890-abcdef.apps.googleusercontent.com'
const MS_ID = '11111111-2222-3333-4444-555555555555'
const fakeSupervisor = { port: () => null as number | null, start: vi.fn(async () => 'running'), stop: vi.fn(async () => undefined), restart: vi.fn(async () => 'running'), status: () => ({ state: 'stopped', exitsInWindow: 0, lastLines: [] }) }
const oneShot = vi.fn()
let fetchCalls: { url: string; form: URLSearchParams }[] = []
let tokenAnswers: { status: number; body: unknown }[] = []

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'email-oauth-'))
  vi.stubEnv('HOME', tmp)
  oauth = await import('@/lib/email-oauth')
  settings = await import('@/lib/email-settings')
  routing = await import('@/lib/email-routing')
  gw = await import('@/lib/email-gateway')
  svc = await import('@/services/email-gateway-service')
  osvc = await import('@/services/email-oauth-service')
  svc.emailDeps.supervisor = () => fakeSupervisor as any
  svc.emailDeps.runOneShot = oneShot as any
  svc.emailDeps.fetch = (async (url: string, init: RequestInit) => {
    fetchCalls.push({ url: String(url), form: new URLSearchParams(String(init?.body ?? '')) })
    const a = tokenAnswers.shift() ?? { status: 400, body: { error: 'invalid_request' } }
    return new Response(JSON.stringify(a.body), { status: a.status })
  }) as any
})
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const PHASE2 = ['credentials-fd', 'check-mailbox', 'test-send', 'oauth', 'starttls', 'send-mode']
function features(list: string[]) { gw.PINNED_RELEASE.features.splice(0, Infinity, ...list) }

/** The gateway "installed" at the pinned version, no mailbox */
function freshInstall(version = gw.PINNED_RELEASE.version) {
  fs.rmSync(path.join(tmp, '.aimaestro'), { recursive: true, force: true })
  vault.clear()
  const s = settings.emptySettings()
  s.gateway.version = version
  settings.saveEmailSettings(s)
  fs.mkdirSync(path.dirname(gw.bundlePath(version)), { recursive: true })
  fs.writeFileSync(gw.bundlePath(version), '// fake')
}

const checkOk = (domain = 'acme.example') => ({
  ok: true, exitCode: 0,
  data: { ok: true, folder: { path: 'INBOX', messages: 3, uidValidity: 1, uidNext: 500 }, authservIds: [{ id: 'mx.google.com', mails: 3 }],
    ownDomainMail: { mails: 1, authenticated: true }, addresses: [{ address: `sales@${domain}`, mails: 2 }] },
})

/** A Google flow, finished through the loopback callback */
async function signedInGoogle(address = 'desk@acme.example'): Promise<string> {
  const r = await osvc.startEmailOAuth({ provider: 'google', address, clientId: GOOGLE_ID, clientSecret: SECRET })
  expect(r.status).toBe(200)
  const url = new URL((r.data as any).authUrl)
  tokenAnswers.push({ status: 200, body: { access_token: 'ya29.access', refresh_token: REFRESH, expires_in: 3599 } })
  const cb = await osvc.emailOAuthCallback(new URLSearchParams({ code: '4/0Acode-abc', state: url.searchParams.get('state')! }), 'es-ES,es;q=0.9')
  expect(cb.status).toBe(200)
  return (r.data as any).flow
}

async function connectSignedIn(address = 'desk@acme.example', domain = 'acme.example') {
  const flow = await signedInGoogle(address)
  oneShot.mockResolvedValueOnce(checkOk(domain))
  reg.registerAgent.mockResolvedValueOnce({ status: 200, data: { address: 'email-gateway-office-mac@acme.aimaestro.local', agent_id: 'gw-1', api_key: 'amp_live_sk_gatewaykey123' } })
  return svc.connectMailbox({ address, oauthFlow: flow, defaultAgent: 'acme-desk' }, '10.0.0.7')
}

// Each read of the clock moves it on 7 s, so the start limit (10 a minute) never trips by accident
let clock = Date.now()
beforeEach(() => { fetchCalls = []; tokenAnswers = []; oneShot.mockReset(); reg.registerAgent.mockReset(); features(PHASE2); clock += 3_600_000; svc.emailDeps.now = () => (clock += 7_000) })

// ---------------------------------------------------------------------------

describe('state and PKCE (spec 9.1)', () => {
  it('the URL carries an S256 challenge of the verifier the server keeps; the state is good once', () => {
    const f = oauth.newFlow({ client: { provider: 'google', clientId: GOOGLE_ID, clientSecret: SECRET }, address: 'desk@acme.example', method: 'code', redirectUri: oauth.redirectUri('google', 23000) })
    const u = new URL(oauth.authorizationUrl(f))
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(u.searchParams.get('code_challenge')).toBe(crypto.createHash('sha256').update(f.verifier).digest('base64url'))
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:23000/api/email/oauth/callback')
    expect(u.searchParams.get('scope')).toBe('https://mail.google.com/')
    expect(u.searchParams.get('access_type')).toBe('offline')
    // Neither the verifier nor the client secret is in the URL
    expect(u.toString()).not.toContain(f.verifier)
    expect(u.toString()).not.toContain(SECRET)
    const state = u.searchParams.get('state')!
    expect(oauth.claimState('wrong-state-wrong-state', undefined)).toBeNull()
    expect(oauth.claimState(state)?.id).toBe(f.id)
    expect(oauth.claimState(state)).toBeNull()
    // What the page sees has neither the state nor the verifier
    expect(JSON.stringify(oauth.publicFlow(f))).not.toMatch(new RegExp(`${state}|${f.verifier || 'x'.repeat(40)}`))
  })

  it('an expired flow is gone, and a state is only good for its own flow', () => {
    const now = Date.now()
    const client = { provider: 'microsoft' as const, clientId: MS_ID, tenant: 'organizations' }
    const a = oauth.newFlow({ client, address: 'a@acme.example', method: 'code', redirectUri: 'x', now })
    const b = oauth.newFlow({ client, address: 'b@acme.example', method: 'code', redirectUri: 'x', now })
    expect(oauth.claimState(a.state, b.id, now)).toBeNull()
    expect(oauth.claimState(a.state, a.id, now + oauth.CODE_FLOW_TTL_MS + 1)).toBeNull()
    expect(oauth.getFlow(b.id, now + oauth.CODE_FLOW_TTL_MS + 1)).toBeNull()
    expect(new URL(oauth.authorizationUrl(oauth.newFlow({ client, address: 'c@acme.example', method: 'code', redirectUri: oauth.redirectUri('microsoft', 23000) }))).searchParams.get('redirect_uri'))
      .toBe('http://localhost:23000/api/email/oauth/callback')
  })

  it('refuses client ids and tenants that are not one plain value', () => {
    expect(oauth.isGoogleClientId(GOOGLE_ID)).toBe(true)
    expect(oauth.isGoogleClientId('x.apps.googleusercontent.com/../evil')).toBe(false)
    expect(oauth.isMicrosoftClientId(MS_ID)).toBe(true)
    expect(oauth.isMicrosoftTenant('organizations')).toBe(true)
    expect(oauth.isMicrosoftTenant('acme.onmicrosoft.com')).toBe(true)
    expect(oauth.isMicrosoftTenant('common/oauth2/../../evil')).toBe(false)
    expect(oauth.isClientSecret('short')).toBe(false)
    expect(oauth.isClientSecret('has space inside')).toBe(false)
  })
})

describe('paste-back', () => {
  const state = 'S'.repeat(32)
  it('reads the code and state from the whole address, or only its query', () => {
    expect(oauth.parsePasteBack(`  http://127.0.0.1:23000/api/email/oauth/callback?state=${state}&code=4%2F0Abc-def&scope=https://mail.google.com/  `)).toEqual({ code: '4/0Abc-def', state })
    expect(oauth.parsePasteBack(`?code=abc&state=${state}`)).toEqual({ code: 'abc', state })
    expect(oauth.parsePasteBack(`code=abc&state=${state}`)).toEqual({ code: 'abc', state })
  })
  it("answers the provider's refusal, and nothing for text that holds no code", () => {
    expect(oauth.parsePasteBack(`http://localhost/api/email/oauth/callback?error=access_denied&state=${state}`)).toEqual({ error: 'access_denied', state })
    expect(oauth.parsePasteBack('http://localhost/?error=<script>')).toEqual({ error: 'error', state: '' })
    expect(oauth.parsePasteBack('hello')).toBeNull()
    expect(oauth.parsePasteBack(`?code=a b&state=${state}`)).toBeNull()
    expect(oauth.parsePasteBack('?code=abc&state=short')).toBeNull()
    expect(oauth.parsePasteBack(`?code=abc&state=${state}<x>`)).toBeNull()
    expect(oauth.parsePasteBack(42)).toBeNull()
  })
  it('the service takes a paste only with the state of its own flow, and only once', async () => {
    freshInstall()
    const r = await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })
    const flow = (r.data as any).flow
    const st = new URL((r.data as any).authUrl).searchParams.get('state')!
    expect((await osvc.pasteEmailOAuth({ flow, url: `?code=abc&state=${'Z'.repeat(32)}` })).status).toBe(409)
    tokenAnswers.push({ status: 200, body: { refresh_token: REFRESH } })
    const ok = await osvc.pasteEmailOAuth({ flow, url: `http://127.0.0.1:23000/api/email/oauth/callback?code=abc&state=${st}` })
    expect(ok.data).toMatchObject({ status: 'signed-in' })
    expect(JSON.stringify(ok)).not.toContain(REFRESH)
    // The code went to Google's token endpoint with the verifier and the secret, not through the page
    expect(fetchCalls[0].url).toBe('https://oauth2.googleapis.com/token')
    expect(fetchCalls[0].form.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(fetchCalls[0].form.get('client_secret')).toBe(SECRET)
    expect(fetchCalls[0].form.get('redirect_uri')).toBe('http://127.0.0.1:23000/api/email/oauth/callback')
    // A replay of the same address finds nothing waiting
    const again = await osvc.emailOAuthCallback(new URLSearchParams({ code: 'abc', state: st }), null)
    expect(again.status).toBe(400)
    expect(again.html).not.toContain('abc')
  })
  it("a pasted refusal fails only the flow whose state it carries; starts are limited", async () => {
    freshInstall()
    const r = await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })
    const flow = (r.data as any).flow
    const st = new URL((r.data as any).authUrl).searchParams.get('state')!
    expect((await osvc.pasteEmailOAuth({ flow, url: `?error=access_denied&state=${'Z'.repeat(32)}` })).status).toBe(409)
    expect((await osvc.pasteEmailOAuth({ flow, url: '?error=access_denied' })).status).toBe(409)
    expect((await osvc.pollEmailOAuth({ flow })).data).toMatchObject({ status: 'waiting' })
    expect((await osvc.pasteEmailOAuth({ flow, url: `?error=access_denied&state=${st}` })).data).toMatchObject({ status: 'failed', error: 'declined' })

    svc.emailDeps.now = () => clock
    const results = []
    for (let i = 0; i < 11; i++) results.push((await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })).status)
    expect(results.filter(x => x === 429).length).toBeGreaterThan(0)
    clock += 61_000
    expect((await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })).status).toBe(200)
  })
})

describe('Microsoft device code', () => {
  it('polls at most once per interval, slows down by 5 s on slow_down, and signs in', async () => {
    const now = 1_000_000
    const f = oauth.newFlow({ client: { provider: 'microsoft', clientId: MS_ID, tenant: 'organizations' }, address: 'desk@acme.example', method: 'device', redirectUri: 'x', now })
    tokenAnswers.push({ status: 200, body: { device_code: 'DEV-secret', user_code: 'ABCD-1234', verification_uri: 'https://microsoft.com/devicelogin', interval: 5, expires_in: 900 } })
    const fetchImpl = svc.emailDeps.fetch
    expect(await oauth.startDeviceCode(f, fetchImpl, now)).toEqual({ ok: true })
    expect(fetchCalls[0].url).toBe('https://login.microsoftonline.com/organizations/oauth2/v2.0/devicecode')
    expect(fetchCalls[0].form.get('scope')).toBe('https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access')
    expect(oauth.publicFlow(f)).toMatchObject({ userCode: 'ABCD-1234', verificationUri: 'https://microsoft.com/devicelogin', interval: 5 })
    expect(JSON.stringify(oauth.publicFlow(f))).not.toContain('DEV-secret')

    await oauth.pollDeviceCode(f, fetchImpl, now + 1000)
    expect(fetchCalls).toHaveLength(1)
    tokenAnswers.push({ status: 400, body: { error: 'authorization_pending' } })
    await oauth.pollDeviceCode(f, fetchImpl, now + 5000)
    expect(fetchCalls).toHaveLength(2)
    expect(fetchCalls[1].form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:device_code')
    tokenAnswers.push({ status: 400, body: { error: 'slow_down' } })
    await oauth.pollDeviceCode(f, fetchImpl, now + 10_000)
    expect(f.device!.interval).toBe(10)
    await oauth.pollDeviceCode(f, fetchImpl, now + 15_000)
    expect(fetchCalls).toHaveLength(3)
    tokenAnswers.push({ status: 200, body: { refresh_token: REFRESH, access_token: 'a' } })
    await oauth.pollDeviceCode(f, fetchImpl, now + 20_000)
    expect(f.status).toBe('signed-in')
    expect(JSON.stringify(oauth.publicFlow(f))).not.toContain(REFRESH)
    expect(oauth.takeSignedIn(f.id, now + 20_000)?.refreshToken).toBe(REFRESH)
    expect(oauth.takeSignedIn(f.id, now + 20_000)).toBeNull()
  })

  it('a Conditional Access block fails the flow as "blocked"; a refused start offers the code flow', async () => {
    const now = 2_000_000
    const f = oauth.newFlow({ client: { provider: 'microsoft', clientId: MS_ID, tenant: 'organizations' }, address: 'desk@acme.example', method: 'device', redirectUri: 'x', now })
    tokenAnswers.push({ status: 200, body: { device_code: 'd', user_code: 'U', interval: 1 } })
    await oauth.startDeviceCode(f, svc.emailDeps.fetch, now)
    tokenAnswers.push({ status: 400, body: { error: 'invalid_grant', error_codes: [53003] } })
    await oauth.pollDeviceCode(f, svc.emailDeps.fetch, now + 1000)
    expect(f).toMatchObject({ status: 'failed', error: 'blocked' })

    freshInstall()
    tokenAnswers.push({ status: 400, body: { error: 'invalid_client', error_codes: [7000218] } })
    const r = await osvc.startEmailOAuth({ provider: 'microsoft', address: 'desk@acme.example', clientId: MS_ID, tenant: 'organizations' })
    expect(r.status).toBe(502)
    expect((r.data as any).details).toEqual({ code: 'client-refused', fallback: 'code' })
    const code = await osvc.startEmailOAuth({ provider: 'microsoft', address: 'desk@acme.example', clientId: MS_ID, tenant: 'organizations', method: 'code' })
    expect(new URL((code.data as any).authUrl).pathname).toBe('/organizations/oauth2/v2.0/authorize')
  })
})

describe('connect with a sign-in: the token goes only to the vault and the gateway', () => {
  beforeEach(() => freshInstall())

  it('stores the refresh token and the client secret in the vault, never in an answer, a log, settings or routing.yaml', async () => {
    const logged: string[] = []
    const spies = (['log', 'warn', 'error', 'info'] as const).map(k => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')) }))
    const start = await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })
    const flow = (start.data as any).flow
    tokenAnswers.push({ status: 200, body: { refresh_token: REFRESH } })
    const cb = await osvc.emailOAuthCallback(new URLSearchParams({ code: '4/0Acode', state: new URL((start.data as any).authUrl).searchParams.get('state')! }), null)
    const poll = await osvc.pollEmailOAuth({ flow })
    oneShot.mockResolvedValueOnce(checkOk())
    reg.registerAgent.mockResolvedValueOnce({ status: 200, data: { address: 'email-gateway-office-mac@acme.aimaestro.local', agent_id: 'gw-1', api_key: 'amp_live_sk_gatewaykey123' } })
    const r = await svc.connectMailbox({ address: 'desk@acme.example', oauthFlow: flow, defaultAgent: 'acme-desk' }, '10.0.0.7')
    expect(r.status).toBe(201)
    const answers = [start, cb, poll, r, await svc.getEmailState(), await svc.getEmailChanges(undefined), svc.getEmailRouting(), await osvc.pollEmailOAuth({ flow })]
    spies.forEach(s => s.mockRestore())

    expect(JSON.parse(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')!)).toEqual({ refresh_token: REFRESH, client_secret: SECRET })
    const s = settings.loadEmailSettings()
    expect(s.mailboxes[0]).toMatchObject({ auth: { kind: 'oauth', provider: 'google', clientId: GOOGLE_ID }, imap: { host: 'imap.gmail.com', port: 993 }, smtp: { host: 'smtp.gmail.com', port: 465 } })
    // The check got the mailbox entry on stdin with --credential-stdin; argv holds no secret
    const [, args, io] = oneShot.mock.calls[0]
    expect(args).toContain('--credential-stdin')
    expect(args.join(' ')).not.toMatch(/refresh-TOKEN|client-SECRET/)
    expect(JSON.parse(io.stdin)).toEqual({ username: 'desk@acme.example', oauth: { provider: 'google', client_id: GOOGLE_ID, client_secret: SECRET, refresh_token: REFRESH } })
    expect(typeof io.onTokenUpdate).toBe('function')

    const files = ['email/changes.jsonl', 'email/settings.json', 'email-gateway/routing.yaml'].map(f => path.join(tmp, '.aimaestro', f)).filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, 'utf8'))
    for (const text of [...answers.map(a => JSON.stringify(a)), ...logged, ...files]) {
      expect(text).not.toContain(REFRESH)
      expect(text).not.toContain(SECRET)
    }
    // The flow is used up: a second connect with it is refused
    expect((await svc.connectMailbox({ address: 'desk@acme.example', oauthFlow: flow }, 'x')).status).toBe(409)
    // The gateway's start: the entry on fd 3, rotations read from fd 4
    vault.set('AIM_EMAIL_GATEWAY_AMP_KEY', 'amp_live_sk_gatewaykey123')
    const plan = await svc.prepareGatewayStart()
    expect(JSON.parse(plan!.credentials).mailboxes['desk-acme-example']).toEqual({ username: 'desk@acme.example', oauth: { provider: 'google', client_id: GOOGLE_ID, client_secret: SECRET, refresh_token: REFRESH } })
    expect(plan!.env.TOKEN_UPDATES_FD).toBe('4')
    expect(typeof plan!.onTokenUpdate).toBe('function')
  })

  it('a sign-in for another address, or one that was never finished, connects nothing', async () => {
    const flow = await signedInGoogle('desk@acme.example')
    expect((await svc.connectMailbox({ address: 'other@acme.example', oauthFlow: flow }, 'x')).status).toBe(400)
    expect((await svc.connectMailbox({ address: 'desk@acme.example', oauthFlow: 'not-a-flow' }, 'x')).status).toBe(409)
    expect(vault.size).toBe(0)
  })

  it('a rotated refresh token replaces the old one in the vault, keeping the client secret', async () => {
    await connectSignedIn()
    await svc.storeRotatedToken('desk-acme-example', ROTATED, REFRESH)
    expect(JSON.parse(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')!)).toEqual({ refresh_token: ROTATED, client_secret: SECRET })
    // Unknown mailboxes and junk are ignored
    await svc.storeRotatedToken('nobody', 'x'.repeat(20), ROTATED)
    await svc.storeRotatedToken('desk-acme-example', 'bad\ntoken', ROTATED)
    expect(JSON.parse(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')!).refresh_token).toBe(ROTATED)
    // A sender that started on an older sign-in (the gateway before "Sign in again") never writes over the newer one
    await svc.storeRotatedToken('desk-acme-example', '1//stale-child-token', REFRESH)
    expect(JSON.parse(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')!).refresh_token).toBe(ROTATED)
    // A one-shot that rotates (Check now) stores it too, twice in a row; the gateway names its credential "stdin" there
    oneShot.mockImplementationOnce(async (_c: unknown, _a: unknown, io: any) => { io.onTokenUpdate('stdin', REFRESH); io.onTokenUpdate('stdin', '1//third-token'); return checkOk() })
    await svc.checkMailboxNow('desk-acme-example')
    await new Promise(r => setTimeout(r, 10))
    expect(JSON.parse(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')!).refresh_token).toBe('1//third-token')
  })

  it('reads token lines from fd 4 of the gateway, and drops anything else', async () => {
    const got: [string, string][] = []
    const s = new PassThrough()
    gw.readTokenUpdates(s, (c, t) => got.push([c, t]))
    s.write('{"credential":"desk-acme-example","refresh_token":"' + ROTATED.slice(0, 10))
    s.write(ROTATED.slice(10) + '"}\nnot json\n{"credential":"x"}\n')
    await new Promise(r => setImmediate(r))
    expect(got).toEqual([['desk-acme-example', ROTATED]])
    // A good line followed by a flood in the same chunk is kept; the flood is dropped
    s.write(`{"credential":"m2","refresh_token":"${ROTATED}"}\n` + 'x'.repeat(70 * 1024))
    s.write('\n')
    await new Promise(r => setImmediate(r))
    expect(got).toEqual([['desk-acme-example', ROTATED], ['m2', ROTATED]])

    // The supervisor opens fd 4 only when the plan asks for rotations
    const child: any = new EventEmitter()
    child.pid = 4242; child.stdout = new PassThrough(); child.stderr = new PassThrough()
    const fd4 = new PassThrough()
    child.stdio = [null, child.stdout, child.stderr, new PassThrough(), fd4]
    child.kill = vi.fn()
    let stdio: unknown[] = []
    const rotated: string[] = []
    const sup = new gw.GatewaySupervisor({
      prepare: async () => ({ command: { args: ['/b.mjs'], cwd: '/' }, version: '1', port: 1, env: {}, credentials: '{}', onTokenUpdate: (_c, t) => rotated.push(t) }),
      spawn: ((_c: string, _a: string[], o: any) => { stdio = o.stdio; return child }) as any,
      logFile: () => path.join(tmp, 'gw.log'), pidFile: () => path.join(tmp, 'gw.pid'),
    })
    await sup.start()
    expect(stdio).toEqual(['ignore', 'pipe', 'pipe', 'pipe', 'pipe'])
    fd4.write(`{"credential":"m","refresh_token":"${ROTATED}"}\n`)
    await new Promise(r => setImmediate(r))
    expect(rotated).toEqual([ROTATED])
    expect(fs.readFileSync(path.join(tmp, 'gw.log'), 'utf8')).not.toContain(ROTATED)
  })

  it('"Sign in again" reuses the mailbox app and replaces the token; the status asks for it when the gateway says oauth-revoked', async () => {
    await connectSignedIn()
    // The mailbox's app signs in only the mailbox's own address
    expect((await osvc.startEmailOAuth({ provider: 'google', address: 'someone@other.example', mailbox: 'desk-acme-example' })).status).toBe(400)
    // No client id or secret from the page: the mailbox's app, its secret from the vault
    const r = await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', mailbox: 'desk-acme-example' })
    expect(new URL((r.data as any).authUrl).searchParams.get('client_id')).toBe(GOOGLE_ID)
    tokenAnswers.push({ status: 200, body: { refresh_token: ROTATED } })
    await osvc.emailOAuthCallback(new URLSearchParams({ code: 'c', state: new URL((r.data as any).authUrl).searchParams.get('state')! }), null)
    expect(fetchCalls.at(-1)!.form.get('client_secret')).toBe(SECRET)
    oneShot.mockResolvedValueOnce(checkOk())
    const again = await svc.changeMailboxPassword('desk-acme-example', { oauthFlow: (r.data as any).flow }, 'x')
    expect(again.data).toEqual({ changed: true, backToTrial: false })
    expect(JSON.parse(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')!).refresh_token).toBe(ROTATED)
    const st = svc.mailboxStatus({ mail: { mailboxes: { 'desk-acme-example': { state: 'login-backoff', errors: [{ code: 'oauth-revoked' }], groups: {} } } } }, { name: 'desk-acme-example', imap: { host: 'imap.gmail.com' } })
    expect(st).toMatchObject({ level: 'error', action: 'sign-in-again' })
    // Switching to an app password moves the secret to a _PASSWORD name and deletes the OAuth one
    oneShot.mockResolvedValueOnce(checkOk())
    await svc.changeMailboxPassword('desk-acme-example', { password: 'app-password-123' }, 'x')
    expect(vault.has('AIM_EMAIL_DESK_ACME_EXAMPLE_OAUTH')).toBe(false)
    expect(vault.get('AIM_EMAIL_DESK_ACME_EXAMPLE_PASSWORD')).toBe('app-password-123')
    expect(settings.loadEmailSettings().mailboxes[0].auth).toBeUndefined()
  })
})

describe('more than one mailbox (spec phase 2)', () => {
  beforeEach(() => freshInstall())

  it('connects a second mailbox; each has its own vault entry, routing entry and own-domain recipient', async () => {
    expect((await connectSignedIn('desk@acme.example')).status).toBe(201)
    expect((await connectSignedIn('team@acme-labs.example', 'acme-labs.example')).status).toBe(201)
    const s = settings.loadEmailSettings()
    expect(s.mailboxes.map(m => m.name)).toEqual(['desk-acme-example', 'team-acme-labs-example'])
    expect(Object.keys(s.vaultNames)).toHaveLength(2)
    expect(s.allowedRecipients).toEqual(['@acme.example', '@acme-labs.example'])
    const doc = parseYaml(fs.readFileSync(path.join(tmp, '.aimaestro', 'email-gateway', 'routing.yaml'), 'utf8'))
    expect(Object.keys(doc.imap.mailboxes)).toEqual(['desk-acme-example', 'team-acme-labs-example'])
    // The same mailbox twice is refused; an address is in one mailbox only
    expect((await connectSignedIn('desk@acme.example')).status).toBe(409)
    await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { agent: 'acme-sales' }, 'x')
    expect((await svc.updateEmailAddress('team-acme-labs-example', 'sales@acme.example', { agent: 'acme-sales' }, 'x')).status).toBe(409)
  })

  it('two addresses that make one name get a second name', async () => {
    await connectSignedIn('a.b@acme.example')
    await connectSignedIn('a-b@acme.example')
    expect(settings.loadEmailSettings().mailboxes.map(m => m.name)).toEqual(['a-b-acme-example', 'a-b-acme-example-2'])
  })
})

describe('gating on the gateway features (oauth, starttls, send-mode)', () => {
  const mb = () => {
    const m = settings.newMailbox({ address: 'desk@acme.example', username: 'desk@acme.example', imap: { host: 'outlook.office365.com', port: 993 }, smtp: { host: 'smtp.office365.com', port: 587 }, authservId: 'a', defaultAgent: 'd' })
    const live = settings.newAddress('sales@acme.example', 'acme-sales', { fromName: '', signature: '' }); live.send = true; live.sendMode = 'live'
    const shadow = settings.newAddress('quotes@acme.example', 'acme-quotes', { fromName: '', signature: '' }); shadow.sendMode = 'shadow'
    m.addresses = [live, shadow]
    return { ...settings.emptySettings(), mailboxes: [m] }
  }

  it('an older gateway gets no new keys: no smtp.security, no send_as mode, Trial sends are not written', () => {
    const doc: any = routing.buildRouting(mb(), 'acme', ['check-mailbox'])
    expect(doc.imap.mailboxes['desk-acme-example'].smtp).toEqual({ host: 'smtp.office365.com', port: 587 })
    expect(Object.keys(doc.imap.outbound.send_as)).toEqual(['sales@acme.example'])
    expect(doc.imap.outbound.send_as['sales@acme.example'].mode).toBeUndefined()
  })

  it('a gateway with them gets STARTTLS for 587 and a mode per address', () => {
    const doc: any = routing.buildRouting(mb(), 'acme', ['starttls', 'send-mode'])
    expect(doc.imap.mailboxes['desk-acme-example'].smtp).toEqual({ host: 'smtp.office365.com', port: 587, security: 'starttls' })
    expect(doc.imap.outbound.send_as['sales@acme.example'].mode).toBe('live')
    expect(doc.imap.outbound.send_as['quotes@acme.example'].mode).toBe('shadow')
    expect(() => routing.checkRoutingLocally(doc)).not.toThrow()
  })

  it('SMTP security as the gateway (0.2.21) defaults it: STARTTLS on 587 only, implicit TLS elsewhere, a choice wins', () => {
    expect(routing.smtpSecurity({ port: 587 })).toBe('starttls')
    expect(routing.smtpSecurity({ port: 465 })).toBe('tls')
    expect(routing.smtpSecurity({ port: 2525 })).toBe('tls')
    expect(routing.smtpSecurity({ port: 2525, security: 'starttls' })).toBe('starttls')
    expect(routing.smtpSecurity({ port: 587, security: 'tls' })).toBe('tls')
    const s = mb()
    s.mailboxes[0].smtp = { host: 'smtp.acme.example', port: 2525 }
    expect((routing.buildRouting(s, 'acme', ['starttls', 'send-mode']) as any).imap.mailboxes['desk-acme-example'].smtp.security).toBe('tls')
  })

  it('MAIL_SMTP_MODE stays live while any address is Trial (shadow) or Live: the env is the ceiling', () => {
    const s = mb()
    expect(routing.anySends(s.mailboxes, ['send-mode'])).toBe(true)
    s.mailboxes[0].addresses = [s.mailboxes[0].addresses[1]] // only the shadow one
    expect(routing.anySends(s.mailboxes, ['send-mode'])).toBe(true)
    // Without send-mode a shadow address does not send
    expect(routing.anySends(s.mailboxes, [])).toBe(false)
    s.mailboxes[0].addresses[0].sendMode = 'off'
    expect(routing.anySends(s.mailboxes, ['send-mode'])).toBe(false)
  })

  it('phase 2 features count only when the pinned version is the one installed', async () => {
    expect(gw.gatewayHas('oauth', gw.PINNED_RELEASE.version)).toBe(true)
    expect(gw.gatewayHas('oauth', null)).toBe(true)
    expect(gw.gatewayHas('oauth', '0.0.1-old')).toBe(false)
    expect(gw.gatewayHas('check-mailbox', '0.0.1-old')).toBe(true)
    freshInstall('0.0.1-old')
    expect((await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })).status).toBe(409)
    expect(((await svc.getEmailState()).data as any).gateway.features).toEqual({ oauth: false, starttls: false, sendMode: false, attachmentsAmp: false })
    freshInstall()
    features(['check-mailbox', 'test-send'])
    expect((await osvc.startEmailOAuth({ provider: 'google', address: 'desk@acme.example', clientId: GOOGLE_ID, clientSecret: SECRET })).status).toBe(409)
    expect((await svc.suggestEmailServers('desk@outlook.com')).data).toMatchObject({ microsoft: true, sendNeedsStartTls: true })
    features(PHASE2)
    expect(((await svc.getEmailState()).data as any).gateway).toMatchObject({ features: { oauth: true, starttls: true, sendMode: true }, microsoftShared: false })
    expect((await svc.suggestEmailServers('desk@outlook.com')).data).toMatchObject({ provider: 'microsoft', smtp: { host: 'smtp.office365.com', port: 587 }, sendNeedsStartTls: false })
  })

  it('send Trial is set by hand, Live only by the send test, and no longer needs Receive Live', async () => {
    await connectSignedIn()
    await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { agent: 'acme-sales' }, 'x')
    expect((await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { sendMode: 'live' }, 'x')).status).toBe(400)
    expect((await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { sendMode: 'shadow' }, 'x')).status).toBe(200)
    const doc = parseYaml(fs.readFileSync(path.join(tmp, '.aimaestro', 'email-gateway', 'routing.yaml'), 'utf8'))
    expect(doc.imap.outbound.send_as['sales@acme.example']).toMatchObject({ mode: 'shadow', mailbox: 'desk-acme-example' })
    oneShot.mockResolvedValueOnce({ ok: true, exitCode: 0, data: { ok: true, arrived: { found: true, from: 'sales@acme.example', fromIsAlias: true }, sentCopy: 'provider' } })
    const r = await svc.testEmailSend('desk-acme-example', 'sales@acme.example', 'x')
    expect(r.data).toMatchObject({ passed: true, send: true })
    expect(settings.loadEmailSettings().mailboxes[0].addresses[0]).toMatchObject({ receive: 'trial', send: true, sendMode: 'live' })
    const args = oneShot.mock.calls.at(-1)![1] as string[]
    expect(args.slice(args.indexOf('--smtp-security'), args.indexOf('--smtp-security') + 2)).toEqual(['--smtp-security', 'tls'])
    expect(args).toContain('--credential-stdin')
    // Without send-mode the old rule holds
    features(['check-mailbox', 'test-send', 'oauth'])
    expect((await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { sendMode: 'off' }, 'x')).status).toBe(400)
  })

  it('the start: SMTP live while one address is only in send Trial; the other hosts as attachment origins (G10)', async () => {
    freshInstall()
    features([...PHASE2, 'attachments-amp'])
    expect((await connectSignedIn()).status).toBe(201)
    await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { agent: 'acme-sales' }, 'x')
    vault.set('AIM_EMAIL_GATEWAY_AMP_KEY', 'amp_live_sk_gatewaykey123')
    peers.splice(0, Infinity, { id: 'laptop', url: 'http://100.64.0.2:23000/' }, { id: 'off', url: 'http://100.64.0.3:23000', enabled: false }, { id: 'bad', url: 'not a url' }, { id: 'tls', url: 'https://mini.example.ts.net' })
    try {
      expect((await svc.prepareGatewayStart())!.env.MAIL_SMTP_MODE).toBe('off')
      await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { sendMode: 'shadow' }, 'x')
      const env = (await svc.prepareGatewayStart())!.env
      expect(env.MAIL_SMTP_MODE).toBe('live')
      expect(env.AMP_ATTACHMENT_ORIGINS).toBe('http://100.64.0.2:23000,https://mini.example.ts.net')
      // An older gateway installed: no origins (it would not know the variable)
      features(PHASE2)
      expect((await svc.prepareGatewayStart())!.env.AMP_ATTACHMENT_ORIGINS).toBeUndefined()
    } finally {
      peers.splice(0, Infinity)
    }
  })

  it('the first send Trial restarts the gateway (MAIL_SMTP_MODE is read at start); other changes only reload', async () => {
    freshInstall()
    expect((await connectSignedIn()).status).toBe(201)
    await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { agent: 'acme-sales' }, 'x')
    const port = fakeSupervisor.port, fetchBefore = svc.emailDeps.fetch
    fakeSupervisor.port = () => 4100
    svc.emailDeps.fetch = (async () => new Response('{}', { status: 200 })) as any
    features([...PHASE2, 'reload'])
    try {
      fakeSupervisor.restart.mockClear()
      await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { copies: ['acme-desk'] }, 'x')
      expect(fakeSupervisor.restart).not.toHaveBeenCalled()
      await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { sendMode: 'shadow' }, 'x')
      expect(fakeSupervisor.restart).toHaveBeenCalledTimes(1)
      await svc.updateEmailAddress('desk-acme-example', 'sales@acme.example', { sendMode: 'off' }, 'x')
      expect(fakeSupervisor.restart).toHaveBeenCalledTimes(2)
    } finally {
      fakeSupervisor.port = port
      svc.emailDeps.fetch = fetchBefore
    }
  })

  it('a chosen SMTP security stays when "Sign in again" sends only host and port', async () => {
    freshInstall()
    expect((await connectSignedIn()).status).toBe(201)
    oneShot.mockResolvedValueOnce(checkOk())
    expect((await svc.changeMailboxPassword('desk-acme-example', { password: 'app-password-123', smtp: { host: 'smtp.gmail.com', port: 2525, security: 'starttls' } }, 'x')).status).toBe(200)
    expect(settings.loadEmailSettings().mailboxes[0].smtp).toEqual({ host: 'smtp.gmail.com', port: 2525, security: 'starttls' })
    oneShot.mockResolvedValueOnce(checkOk())
    expect((await svc.changeMailboxPassword('desk-acme-example', { password: 'app-password-123', smtp: { host: 'smtp.gmail.com', port: 2525 } }, 'x')).status).toBe(200)
    expect(settings.loadEmailSettings().mailboxes[0].smtp.security).toBe('starttls')
    expect((await svc.changeMailboxPassword('desk-acme-example', { password: 'app-password-123', smtp: { host: 'smtp.gmail.com', port: 2525, security: 'plain' } }, 'x')).status).toBe(400)
  })

  it("/api/stats: send Trial counts per address, and a mailbox stopped for a revoked sign-in asks to sign in again", () => {
    const stats = { mailboxes: { m: { error: 'oauth-revoked', trial: {}, shadowSends: { 'Sales@acme.example': 3 }, quarantined: { 'sales@acme.example': 2, default: 1 }, liveAliases: [] } } }
    expect(svc.readMailboxStats(stats, 'm')).toMatchObject({ shadowSends: { 'sales@acme.example': 3 }, error: 'oauth-revoked', quarantined: 3 })
    expect(svc.readMailboxStats({ mailboxes: { m: { error: 'something-else' } } }, 'm')).toMatchObject({ error: null, shadowSends: {} })
    // /health says nothing yet (IMAP off, a send found it): the stats error alone decides
    expect(svc.mailboxStatus({ mail: { mailboxes: {} } }, { name: 'm', imap: { host: 'imap.gmail.com' } }, Date.now(), 'oauth-revoked')).toMatchObject({ level: 'error', action: 'sign-in-again' })
    expect(svc.mailboxStatus({ mail: { mailboxes: {} } }, { name: 'm', imap: { host: 'imap.gmail.com' } }, Date.now(), 'first-run-refused')).toMatchObject({ level: 'error', action: 'start-from-now' })
  })
})

describe('the page (phase 2 parts)', async () => {
  const { ConnectChoices } = await import('@/components/settings/EmailSection')
  const OAuthView = (await import('@/components/settings/EmailOAuth')).default
  const { flowErrorText, browserIsLocal } = await import('@/components/settings/EmailOAuth')
  const { makeT } = await import('@/lib/i18n/languages')
  const view = (o: Record<string, unknown> = {}) => ({
    host: 'office-mac', organization: 'acme', settings: {} as any, mailboxes: [],
    gateway: { state: 'running', version: '0.2.19', pinned: null, updateAvailable: false, nodeOk: true, nodeVersion: '22', identity: null, restartsInWindow: 0,
      features: { oauth: false, starttls: false, sendMode: false }, microsoftShared: false, oauthRedirect: 'http://127.0.0.1:23000/api/email/oauth/callback', ...o },
  }) as any
  const noop = () => {}
  const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

  it('the sign-in buttons work only with a gateway that signs in; Microsoft says one click once the shared app is set', () => {
    const old = html(createElement(ConnectChoices, { view: view(), busy: null, onConnect: noop, onInstall: noop, onSignIn: noop }))
    expect(old).toMatch(/<button type="button" disabled="".*?>Sign in with Google<\/button>/)
    expect(old).toContain('needs a newer email service')
    const now = html(createElement(ConnectChoices, { view: view({ features: { oauth: true, starttls: true, sendMode: true }, microsoftShared: true }), busy: null, onConnect: noop, onInstall: noop, onSignIn: noop }))
    expect(now).not.toMatch(/disabled="".*?>Sign in with Google/)
    expect(now).toContain('Microsoft 365 and Outlook.com. One click.')
  })

  it('Google shows the guided setup and asks for the client id and secret; the shared Microsoft app asks for nothing', () => {
    const g = html(createElement(OAuthView, { provider: 'google', microsoftShared: false, redirect: 'http://127.0.0.1:23000/api/email/oauth/callback', needsOrg: false, busy: false, onSignedIn: noop, onCancel: noop }))
    expect(g).toContain('Desktop app')
    expect(g).toContain('Client secret')
    expect(g).toContain('Internal')
    const m = html(createElement(OAuthView, { provider: 'microsoft', microsoftShared: true, redirect: 'x', needsOrg: false, busy: false, onSignedIn: noop, onCancel: noop }))
    expect(m).not.toContain('Application (client) ID')
    expect(m).toContain('Authenticated SMTP')
    const byo = html(createElement(OAuthView, { provider: 'microsoft', microsoftShared: false, redirect: 'x', needsOrg: false, busy: false, onSignedIn: noop, onCancel: noop }))
    expect(byo).toContain('Allow public client flows')
    expect(byo).toContain('Directory (tenant) ID')
  })

  it('shows the device code, and the paste-back first when the browser is on another computer', () => {
    const d = html(createElement(OAuthView, { provider: 'microsoft', microsoftShared: true, redirect: 'x', needsOrg: false, busy: false, onSignedIn: noop, onCancel: noop,
      initial: { flow: { flow: 'f', provider: 'microsoft', method: 'device', status: 'waiting', userCode: 'ABCD-1234', verificationUri: 'https://microsoft.com/devicelogin', interval: 5 } } }))
    expect(d).toContain('ABCD-1234')
    expect(d).toContain('https://microsoft.com/devicelogin')
    const far = html(createElement(OAuthView, { provider: 'google', microsoftShared: false, redirect: 'x', needsOrg: false, busy: false, onSignedIn: noop, onCancel: noop,
      initial: { local: false, flow: { flow: 'f', provider: 'google', method: 'code', status: 'waiting', authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' } } }))
    expect(far).toContain('it points to the AI Maestro computer')
    expect(browserIsLocal('127.0.0.1')).toBe(true)
    expect(browserIsLocal('192.168.1.20')).toBe(false)
    expect(flowErrorText(makeT('en', {}), 'blocked', 'microsoft')).toMatch(/Sign in another way/)
  })
})
