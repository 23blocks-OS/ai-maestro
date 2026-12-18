/**
 * Settings → Email (F170, docs/design/email-page.md): the logic behind /api/email/*.
 *
 * Pure functions returning ServiceResult<T>; the Next.js routes and services/headless-router.ts call the same ones.
 * No answer ever carries a password, the gateway's AMP key or its admin token: those go into the vault
 * (lib/secret-vault.mjs) and out only to the gateway child (lib/email-gateway.ts). The change log gets words, never
 * a secret. Who made a change is the browser's address (server.mjs sets CLIENT_ADDRESS_HEADER).
 *
 *   GET    /api/email                                         -> getEmailState
 *   GET    /api/email/servers?address=                        -> suggestEmailServers
 *   POST   /api/email/install                                 -> installEmailGateway
 *   POST   /api/email/install/file   (the file as the body)   -> installEmailGatewayFromFile
 *   POST   /api/email/update                                  -> updateEmailGateway
 *   POST   /api/email/restart        { fromNow? }             -> restartEmailGateway
 *   POST   /api/email/vault-store    { backend: 'file' }      -> chooseEmailFileVault
 *   POST   /api/email/mailboxes                               -> connectMailbox
 *   POST   /api/email/mailboxes/:name/check                   -> checkMailboxNow
 *   PUT    /api/email/mailboxes/:name/password                -> changeMailboxPassword
 *   DELETE /api/email/mailboxes/:name                         -> disconnectMailbox
 *   PUT    /api/email/mailboxes/:name/settings                -> updateMailboxSettings
 *   PUT    /api/email/mailboxes/:name/addresses/:address      -> updateEmailAddress   (address "default" = All other mail)
 *   DELETE /api/email/mailboxes/:name/addresses/:address      -> removeEmailAddress
 *   POST   /api/email/mailboxes/:name/addresses/:address/send-test -> testEmailSend
 *   GET    /api/email/routing                                 -> getEmailRouting
 *   GET    /api/email/changes                                 -> getEmailChanges
 */

import fs from 'fs'
import path from 'path'
import dns from 'dns/promises'
import crypto from 'crypto'
import { parse as parseYaml } from 'yaml'
import type { EmailAddressSettings, EmailChange, EmailSettings, GatewayState, LiveEntry, MailboxOAuth, MailboxSettings, MailboxStatus, ReceiveMode } from '@/types/email'
import {
  GATEWAY_ADMIN_TOKEN_SECRET, GATEWAY_AMP_KEY_SECRET, appendEmailChange, gatewayAgentName, gatewayDir, isAddress, isAgentName, isDay, isHhmm,
  isHostName, isLine, isPort, isSenderPattern, isTimeZone, listEmailChanges, loadEmailSettings, mailboxNameFor, newAddress, newMailbox,
  saveEmailSettings, senderDefaults, vaultNameFor, writePrivate,
} from '@/lib/email-settings'
import {
  anySends, attachmentOrigins, buildChildEnv, checkRoutingLocally, credentialEntry, credentialsJson, routingYaml, RoutingError, scheduleName as scheduleGroup, smtpSecurity,
  type MailboxCredential,
} from '@/lib/email-routing'
import { MICROSOFT_SHARED_CLIENT_ID, MICROSOFT_SHARED_TENANT, dropFlow, oauthEntry, peekSignedIn, redirectUri } from '@/lib/email-oauth'
import {
  PINNED_RELEASE, downloadBundle, gatewayCommand, gatewayHas, oneShotBusy, type GatewayCommand, freePort, gatewayFetch, gatewaySupervisor, hasFeature, installBundle, isInstalled,
  nodeSupportsGateway, oneAtATime, releasePinned, runOneShot, setGatewayPrepare, type OneShotResult, type StartPlan,
} from '@/lib/email-gateway'
import { deleteSecret, explainBackendFailure, getSecret, setSavedBackend, setSecret } from '@/lib/secret-vault.mjs'
import { getOrganization, getPeerHosts, getSelfHostId, isValidOrganizationName, setOrganization } from '@/lib/hosts-config'
import { hostAuthHeaders } from '@/lib/access-token.mjs'
import { generateKeyPair } from '@/lib/amp-keys'
import { getAgent, getAgentByName } from '@/lib/agent-registry'
import { registerAgent } from '@/services/amp-service'
import { approveRegistration } from '@/services/amp-registrations-service'
import { invalidField, missingField, notFound, serviceError, type ServiceResult } from '@/services/service-errors'

// ---------- seams for the tests ----------

export const emailDeps = {
  runOneShot: runOneShot as (cmd: GatewayCommand, args: string[], io?: Parameters<typeof runOneShot>[2]) => Promise<OneShotResult>,
  fetch: ((...a: Parameters<typeof fetch>) => fetch(...a)) as typeof fetch,
  supervisor: () => gatewaySupervisor(),
  sleep: (ms: number) => new Promise<void>(r => setTimeout(r, ms)),
  now: () => Date.now(),
  maestroPort: () => parseInt(process.env.PORT || '23000', 10),
}

// ---------- small helpers ----------

const ok = <T>(data: T, status = 200): ServiceResult<T> => ({ data, status })
const fail = (code: Parameters<typeof serviceError>[0], message: string, status: number, field?: string, details?: Record<string, unknown>) =>
  serviceError(code, message, status, { ...(field ? { field } : {}), ...(details ? { details } : {}) })
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const signingKeyFile = () => path.join(gatewayDir(), 'keys', 'amp-signing-key.pem')
const routingFile = () => path.join(gatewayDir(), 'routing.yaml')

/** The features of the gateway this host runs (or will install): phase 2 ones only once the pinned version is installed */
const featuresOf = (s: EmailSettings) => PINNED_RELEASE.features.filter(f => gatewayHas(f, s.gateway.version))
const has = (f: string, s: EmailSettings) => gatewayHas(f, s.gateway.version)

function findMailbox(s: EmailSettings, name: string): MailboxSettings | null {
  return s.mailboxes.find(m => m.name === name) ?? null
}

/** A mailbox is complete when "All other mail" has an agent: the gateway refuses a mailbox without one */
const complete = (mb: MailboxSettings) => !!mb.defaultAgent

/** The vault refused: say what to do in words, never store the secret elsewhere (spec 4.2) */
function vaultFailure(e: unknown): ServiceResult<never> {
  const m = errText(e)
  return fail('operation_failed', explainBackendFailure(m) ?? `The vault could not store the password: ${m}`, 503, undefined, { vault: true })
}

// ---------- providers (spec 1.2, 2.9) ----------

interface Provider { id: string; imap: [string, number]; smtp: [string, number]; limits?: { sendsPerDay: number; recipientsPerDay: number; downloadMbPerDay: number; connections: number } }
const GOOGLE_LIMITS = { sendsPerDay: 2000, recipientsPerDay: 10000, downloadMbPerDay: 2500, connections: 15 }
const PROVIDERS: Record<string, Provider> = {
  google: { id: 'google', imap: ['imap.gmail.com', 993], smtp: ['smtp.gmail.com', 465], limits: GOOGLE_LIMITS },
  yahoo: { id: 'yahoo', imap: ['imap.mail.yahoo.com', 993], smtp: ['smtp.mail.yahoo.com', 465] },
  icloud: { id: 'icloud', imap: ['imap.mail.me.com', 993], smtp: ['smtp.mail.me.com', 587] },
  fastmail: { id: 'fastmail', imap: ['imap.fastmail.com', 993], smtp: ['smtp.fastmail.com', 465] },
  zoho: { id: 'zoho', imap: ['imap.zoho.com', 993], smtp: ['smtp.zoho.com', 465] },
  // Sign in with Microsoft only (no passwords for IMAP); sends only on 587 with STARTTLS (gateway G9)
  microsoft: { id: 'microsoft', imap: ['outlook.office365.com', 993], smtp: ['smtp.office365.com', 587] },
}
const DOMAINS: Record<string, string> = {
  'gmail.com': 'google', 'googlemail.com': 'google', 'yahoo.com': 'yahoo', 'icloud.com': 'icloud', 'me.com': 'icloud', 'mac.com': 'icloud',
  'fastmail.com': 'fastmail', 'zoho.com': 'zoho',
}
const providerOfHost = (imapHost: string) => Object.values(PROVIDERS).find(p => p.imap[0] === imapHost.toLowerCase()) ?? null

/** The servers for an address, from the built-in list or the domain's MX records (Google Workspace, Microsoft) */
export async function suggestEmailServers(address: unknown, resolveMx: (d: string) => Promise<{ exchange: string }[]> = dns.resolveMx): Promise<ServiceResult<{
  provider: string | null; imap: { host: string; port: number } | null; smtp: { host: string; port: number } | null; microsoft: boolean; sendNeedsStartTls: boolean
}>> {
  if (!isAddress(address)) return invalidField('address', 'Enter one email address')
  const domain = address.split('@')[1].toLowerCase()
  let id = DOMAINS[domain] ?? (/^(outlook|hotmail|live|msn)\.com$/.test(domain) ? 'microsoft' : null)
  if (!id) {
    try {
      const mx = (await resolveMx(domain)).map(r => r.exchange.toLowerCase())
      if (mx.some(h => /(^|\.)(google\.com|googlemail\.com)$/.test(h))) id = 'google'
      else if (mx.some(h => h.endsWith('.mail.protection.outlook.com'))) id = 'microsoft'
    } catch { /* unknown provider: the person types the servers */ }
  }
  const p = id ? PROVIDERS[id] : null
  return ok({
    provider: p?.id ?? null,
    imap: p ? { host: p.imap[0], port: p.imap[1] } : null,
    smtp: p ? { host: p.smtp[0], port: p.smtp[1] } : null,
    microsoft: id === 'microsoft',
    sendNeedsStartTls: !!p && smtpSecurity({ port: p.smtp[1] }) === 'starttls' && !has('starttls', loadEmailSettings()),
  })
}

// ---------- validation of the routing file (spec 2.4, gateway G3) ----------

/** The gateway's own validator when the pinned release has it, else the local subset. Throws RoutingError. */
async function validateRouting(yamlText: string, s: EmailSettings): Promise<void> {
  if (hasFeature('validate-routing') && isInstalled(s.gateway.version)) {
    // Gateway 0.2.19: YAML on stdin, the credential names the file may use, one JSON line {ok, errors[{scope, name?, message}]}
    const names = s.mailboxes.filter(complete).map(m => m.name).join(',')
    const r = await emailDeps.runOneShot(gatewayCommand(s.gateway.version!)!, ['--validate-routing', '-', ...(names ? ['--credentials', names] : [])], { stdin: yamlText, timeoutMs: 20_000 })
    if (r.data?.ok === true) return
    const e = Array.isArray(r.data?.errors) ? r.data.errors[0] : null
    const name = typeof e?.name === 'string' ? e.name : ''
    const at = e?.scope === 'mailbox' && name ? `imap.mailboxes.${name}` : e?.scope === 'send_as' && name ? `imap.outbound.send_as.${name}` : e?.scope === 'imap' ? 'imap' : 'routing file'
    throw new RoutingError(at, String(e?.message || 'the email service refused the settings'))
  }
  checkRoutingLocally(parseYaml(yamlText))
}

/** A file the gateway would refuse is never written: the page gets the path of the control that caused it */
async function writeRouting(s: EmailSettings): Promise<ServiceResult<never> | null> {
  const tenant = s.identity?.tenant || getOrganization() || ''
  const text = routingYaml(s, tenant, featuresOf(s))
  try {
    await validateRouting(text, s)
  } catch (e) {
    if (e instanceof RoutingError) return fail('invalid_field', e.message, 400, e.path)
    throw e
  }
  writePrivate(routingFile(), text)
  return null
}

// ---------- the start plan the supervisor asks for ----------

async function adminToken(): Promise<string> {
  const have = await getSecret(GATEWAY_ADMIN_TOKEN_SECRET)
  if (have) return have
  const token = crypto.randomBytes(32).toString('hex')
  await setSecret(GATEWAY_ADMIN_TOKEN_SECRET, token)
  return token
}

// ---------- a mailbox's sign-in: a password, or OAuth (phase 2) ----------

/** The vault value of an OAuth mailbox: its refresh token and, for Google, the client secret. Never in settings. */
const oauthVaultValue = (refreshToken: string, clientSecret?: string) => JSON.stringify({ refresh_token: refreshToken, ...(clientSecret ? { client_secret: clientSecret } : {}) })

/** The mailbox's sign-in from the vault, or null when nothing (or nothing readable) is stored */
export async function mailboxCredential(s: EmailSettings, mb: Pick<MailboxSettings, 'name' | 'auth'>): Promise<MailboxCredential | null> {
  const raw = await getSecret(s.vaultNames[mb.name]).catch(() => null)
  if (!raw) return null
  if (!mb.auth) return { password: raw }
  try {
    const v = JSON.parse(raw)
    if (typeof v?.refresh_token !== 'string' || !v.refresh_token) return null
    return { oauth: oauthEntry({ provider: mb.auth.provider, clientId: mb.auth.clientId, tenant: mb.auth.tenant, clientSecret: typeof v.client_secret === 'string' ? v.client_secret : undefined }, v.refresh_token) }
  } catch {
    return null
  }
}

/**
 * Every write of a mailbox sign-in goes through this queue: a rotation and a "sign in again" never interleave (the
 * keychain writes a long value in pieces). Never the email lock: one-shots run inside it.
 */
let vaultQueue: Promise<unknown> = Promise.resolve()
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const job = vaultQueue.catch(() => undefined).then(fn)
  vaultQueue = job.catch(() => undefined)
  return job
}

/**
 * A refresh token the provider rotated (gateway G1, fd 4): into the vault, beside the client secret, only while the
 * vault still holds `given`, the token the sender was started with. A gateway or check that runs on an older sign-in
 * never writes over a newer one. Only for an OAuth mailbox this host knows; never logged.
 */
export function storeRotatedToken(credential: string, refreshToken: string, given: string): Promise<void> {
  return queued(async () => {
    if (!isLine(refreshToken, 4096) || !refreshToken) return
    const s = loadEmailSettings()
    const mb = s.mailboxes.find(m => m.name === credential)
    if (!mb?.auth || !s.vaultNames[mb.name]) return
    const cur = await mailboxCredential(s, mb)
    if (!cur || !('oauth' in cur) || cur.oauth.refresh_token !== given) return
    await setSecret(s.vaultNames[mb.name], oauthVaultValue(refreshToken, cur.oauth.client_secret))
  }).catch(() => console.warn(`[Email] a renewed sign-in for ${credential} could not be stored in the vault`))
}

/**
 * The argv and stdin of a one-shot for this sign-in: a password on stdin (0.2.18), or the mailbox entry as JSON with
 * --credential-stdin (G1). A token rotated during the run updates `cred`, and the vault when the mailbox is saved.
 */
function oneShotCredential(username: string, cred: MailboxCredential, saved: string | null): { args: string[]; io: { stdin: string; onTokenUpdate?: (c: string, t: string) => void } } {
  if (!('oauth' in cred)) return { args: [], io: { stdin: cred.password } }
  return {
    args: ['--credential-stdin'],
    io: {
      stdin: JSON.stringify(credentialEntry(username, cred)),
      onTokenUpdate: (_c, t) => { const given = cred.oauth.refresh_token; cred.oauth.refresh_token = t; if (saved) void storeRotatedToken(saved, t, given) },
    },
  }
}

export async function prepareGatewayStart(opts: { firstRun?: boolean } = {}): Promise<StartPlan | null> {
  const s = loadEmailSettings()
  const mailboxes = s.mailboxes.filter(complete)
  if (!mailboxes.length || !s.identity || !isInstalled(s.gateway.version) || !nodeSupportsGateway()) return null
  // Credentials go only through the pipe (G2): never a secrets file on disk
  if (!hasFeature('credentials-fd')) throw new Error('the installed email service cannot read credentials from a pipe (gateway G2)')
  const refused = await writeRouting({ ...s, mailboxes })
  if (refused) throw new Error((refused.data as { message: string }).message)
  const oauth = has('oauth', s)
  const creds: ({ name: string; username: string } & MailboxCredential)[] = []
  for (const mb of mailboxes) {
    if (mb.auth && !oauth) throw new Error(`${mb.name} signs in with ${mb.auth.provider}, which the installed email service cannot do (update it)`)
    const cred = await mailboxCredential(s, mb)
    if (!cred) throw new Error(`no sign-in in the vault for ${mb.name}`)
    creds.push({ name: mb.name, username: mb.username, ...cred })
  }
  const ampKey = await getSecret(GATEWAY_AMP_KEY_SECRET)
  if (!ampKey) throw new Error('the gateway has no AMP key in the vault')
  const port = await freePort()
  const dir = gatewayDir()
  for (const d of ['state', 'attachments']) fs.mkdirSync(path.join(dir, d), { recursive: true, mode: 0o700 })
  return {
    command: gatewayCommand(s.gateway.version!)!,
    version: s.gateway.version!,
    port,
    env: buildChildEnv({
      port, maestroPort: emailDeps.maestroPort(), identity: s.identity, signingKeyFile: signingKeyFile(),
      dirs: { state: path.join(dir, 'state'), attachments: path.join(dir, 'attachments'), routing: routingFile() },
      smtpLive: anySends(mailboxes, featuresOf(s)), firstRun: opts.firstRun,
      tokenUpdates: oauth,
      ...(has('attachments-amp', s) ? { attachmentOrigins: attachmentOrigins(getPeerHosts().filter(h => h.enabled !== false).map(h => h.url)) } : {}),
    }),
    credentials: credentialsJson(creds, ampKey, await adminToken()),
    ...(oauth ? { onTokenUpdate: rotationsOf(creds) } : {}),
  }
}
setGatewayPrepare(prepareGatewayStart)

/** One gateway child's rotations: each line is checked against the token this child holds for that mailbox */
function rotationsOf(creds: ({ name: string } & MailboxCredential)[]): (c: string, t: string) => void {
  const held = new Map(creds.flatMap(c => 'oauth' in c ? [[c.name, c.oauth.refresh_token] as const] : []))
  return (c, t) => {
    const given = held.get(c)
    if (!given) return
    held.set(c, t)
    void storeRotatedToken(c, t, given)
  }
}

/** server.mjs at startup: run the gateway only when a mailbox is connected (spec 2.1) */
export async function startEmailGatewayIfConfigured(): Promise<void> {
  const s = loadEmailSettings()
  if (s.mailboxes.some(complete) && isInstalled(s.gateway.version)) await emailDeps.supervisor().start()
}

/** Save, rewrite routing.yaml and make the gateway take it: a reload (G4) when it has one, else a restart */
async function apply(s: EmailSettings, opts: { restart?: boolean } = {}): Promise<ServiceResult<never> | null> {
  // MAIL_SMTP_MODE is read from the env at start: a reload cannot turn sending on or off (the first send Trial needs a restart)
  const sendsNow = (x: EmailSettings) => anySends(x.mailboxes.filter(complete), featuresOf(x))
  if (sendsNow(loadEmailSettings()) !== sendsNow(s)) opts = { ...opts, restart: true }
  if (s.mailboxes.some(complete)) {
    const refused = await writeRouting({ ...s, mailboxes: s.mailboxes.filter(complete) })
    if (refused) return refused
  }
  saveEmailSettings(s)
  const sup = emailDeps.supervisor()
  const running = sup.port()
  if (!s.mailboxes.some(complete)) { await sup.stop(); return null }
  if (!isInstalled(s.gateway.version)) return null
  if (!running) { await sup.start(); return null }
  if (!opts.restart && hasFeature('reload')) {
    try {
      const r = await gatewayFetch(running, '/api/config/reload', await getSecret(GATEWAY_ADMIN_TOKEN_SECRET), { method: 'POST' }, emailDeps.fetch)
      if (r.status === 200) return null
    } catch { /* restart below */ }
  }
  await sup.restart()
  return null
}

// ---------- the gateway's identity (spec 2.5) ----------

async function ensureIdentity(s: EmailSettings): Promise<ServiceResult<never> | null> {
  if (s.identity && fs.existsSync(signingKeyFile()) && (await getSecret(GATEWAY_AMP_KEY_SECRET))) return null
  const tenant = getOrganization()
  if (!tenant) return fail('organization_not_set', 'This AI Maestro has no organization name yet', 400, 'organization')
  const name = gatewayAgentName(getSelfHostId())
  const keyPair = await generateKeyPair()
  // In-process, like remote agents: an assistant with no folder, its key made here; reset replaces a lost identity
  const reg = await registerAgent({ name, tenant, public_key: keyPair.publicPem, key_algorithm: 'Ed25519', kind: 'assistant', alias: 'Email gateway', reset: true }, null)
  if (reg.status !== 200 && reg.status !== 201) return reg as ServiceResult<never>
  const r = reg.data as { address: string; agent_id: string; api_key: string }
  // The person's Connect click is the approval: no second step on the managed path
  if (getAgent(r.agent_id)?.registrationStatus === 'pending') approveRegistration(r.agent_id)
  writePrivate(signingKeyFile(), keyPair.privatePem)
  await setSecret(GATEWAY_AMP_KEY_SECRET, r.api_key)
  s.identity = { name, address: r.address, agentId: r.agent_id, tenant }
  return null
}

// ---------- the mailbox check (spec 1.2, gateway G6 a) ----------

export interface MailboxCheck {
  inboxCount: number | null
  spamFolder: string | null
  sentFolder: string | null
  uidNext: number | null
  authservIds: string[]
  ownDomainAuthenticated: boolean
  addresses: { address: string; count: number }[]
}

/** The provider's answers, in words (spec section 6). The codes are the check's, never the password. */
const CHECK_ERRORS: Record<string, string> = {
  'login-refused': 'Your provider refused the password. Make a new app password and paste it here. (Your normal password does not work here.)',
  'app-passwords-off': 'Your Google admin turned off app passwords. Use Sign in with Google, or ask the admin.',
  'imap-disabled': 'Your Google admin turned IMAP off for this account. Ask the admin to allow it.',
  'network-error': 'Could not reach the mail server. Check the server name and port.',
  'tls-error': "The server's certificate is not valid.",
  'too-many-connections': 'Too many programs are connected to this mailbox.',
  'folder-missing': 'That folder is not in the mailbox.',
  'timeout': 'The mail server did not answer in time. Try again in a minute.',
  'oauth-revoked': 'The provider refused the sign-in. Sign in again.',
  'error': 'The check failed. Try again in a minute.',
}

/** `saved`: the mailbox is in the settings, so a rotated token also goes to the vault */
async function runCheck(s: EmailSettings, mb: { name: string; address: string; username: string; imap: { host: string; port: number }; folder?: string }, cred: MailboxCredential, headers = 200, saved = true): Promise<ServiceResult<MailboxCheck>> {
  if (!isInstalled(s.gateway.version)) return fail('not_initialized', 'The email service is not installed', 409)
  if (!hasFeature('check-mailbox')) return fail('not_initialized', 'The installed email service cannot check a mailbox yet', 409)
  if ('oauth' in cred && !has('oauth', s)) return fail('not_initialized', 'The installed email service cannot sign in with Google or Microsoft. Update it first.', 409)
  const c = oneShotCredential(mb.username, cred, saved ? mb.name : null)
  // Gateway 0.2.18 mailbox tools: argv flags with separate values (a value starting with -- is refused), the secret on stdin
  const r = await oneAtATime(mb.name, () => emailDeps.runOneShot(gatewayCommand(s.gateway.version!)!, [
    '--check-mailbox', '--host', mb.imap.host, '--port', String(mb.imap.port), '--user', mb.username,
    '--domain', mb.address.split('@')[1], '--headers', String(headers), '--folder', mb.folder ?? 'INBOX', ...c.args,
  ], { ...c.io, timeoutMs: 150_000 }))
  const d = r.data
  if (r.exitCode === 2 || !r.data) return fail('internal_error', 'The email service did not understand the check', 500)
  if (d.ok !== true) {
    const code = String(d.error || 'error')
    return fail('external_provider', CHECK_ERRORS[code] ?? CHECK_ERRORS.error, 502, undefined, { code })
  }
  const ownDomain = `@${mb.address.split('@')[1].toLowerCase()}`
  return ok({
    inboxCount: Number.isInteger(d.folder?.messages) ? d.folder.messages : null,
    spamFolder: typeof d.spam?.path === 'string' ? d.spam.path : null,
    sentFolder: typeof d.sent?.path === 'string' ? d.sent.path : null,
    uidNext: Number.isInteger(d.folder?.uidNext) ? d.folder.uidNext : null,
    authservIds: (Array.isArray(d.authservIds) ? d.authservIds : []).filter((x: any) => typeof x?.id === 'string').map((x: any) => x.id.toLowerCase()),
    ownDomainAuthenticated: d.ownDomainMail?.authenticated === true,
    // Only the mailbox's own domain, only addresses and counts (spec 4.3)
    addresses: (Array.isArray(d.addresses) ? d.addresses : [])
      .filter((a: any) => isAddress(a?.address) && a.address.toLowerCase().endsWith(ownDomain) && Number.isInteger(a.mails))
      .map((a: any) => ({ address: a.address.toLowerCase(), count: a.mails })),
  })
}

/** UIDNEXT of the mailbox's folder, read fresh: /health's numbers are as of the last check (spec 2.6 step 1) */
async function uidNext(s: EmailSettings, mb: MailboxSettings): Promise<number | null> {
  const cred = await mailboxCredential(s, mb)
  if (!cred) return null
  const r = await runCheck(s, mb, cred, 1)
  return r.status === 200 ? (r.data as MailboxCheck).uidNext : null
}

// ---------- connect, password, disconnect ----------

interface ServerInput { host?: unknown; port?: unknown; security?: unknown }
function readServer(v: ServerInput | undefined, field: string): { host: string; port: number; security?: 'tls' | 'starttls' } | ServiceResult<never> {
  if (!v || typeof v !== 'object') return missingField(field)
  const host = typeof v.host === 'string' ? v.host.trim().toLowerCase() : v.host
  if (!isHostName(host)) return invalidField(`${field}.host`, 'Enter a server name such as imap.example.com')
  if (!isPort(v.port)) return invalidField(`${field}.port`, 'The port is a number from 1 to 65535')
  // SMTP only: tls or starttls chosen by the person; left out, the gateway's rule by port
  if (v.security === undefined || field !== 'smtp') return { host, port: v.port }
  if (v.security !== 'tls' && v.security !== 'starttls') return invalidField(`${field}.security`, 'tls or starttls')
  return { host, port: v.port, security: v.security }
}
const isFail = (v: unknown): v is ServiceResult<never> => !!v && typeof v === 'object' && 'status' in (v as object)

/** Which peer has this mailbox, and which peers did not answer (a silent peer may have it: the person decides) */
async function connectedElsewhere(address: string): Promise<{ host: string | null; unreachable: string[] }> {
  const unreachable: string[] = []
  const hits = await Promise.all(getPeerHosts().filter(h => h.enabled !== false && h.url).map(async h => {
    const label = h.name || h.id
    try {
      // GET /api/email answers for its own host only, reads only, and never calls other hosts (spec 5): no loop
      const res = await emailDeps.fetch(`${h.url.replace(/\/$/, '')}/api/email`, { headers: hostAuthHeaders(h), signal: AbortSignal.timeout(8000) })
      // A host without the Email page has no gateway
      if (res.status === 404) return null
      const body = await res.json().catch(() => null) as { mailboxes?: { address?: string }[] } | null
      if (!res.ok || !Array.isArray(body?.mailboxes)) { unreachable.push(label); return null }
      return body!.mailboxes!.some(m => m.address === address) ? label : null
    } catch { unreachable.push(label); return null }
  }))
  return { host: hits.find(Boolean) ?? null, unreachable }
}

/**
 * The sign-in a connect or a "sign in again" carries: a password, or a finished Sign in with Google or Microsoft
 * (`oauthFlow`, the page's handle of a signed-in flow; the refresh token never came through the page).
 */
function credentialFrom(body: any, address: string, s: EmailSettings): { cred: MailboxCredential; auth?: MailboxOAuth } | ServiceResult<never> {
  if (body?.oauthFlow === undefined) {
    const password = typeof body?.password === 'string' ? body.password : ''
    if (password.length < 6 || !isLine(password, 1024)) return invalidField('password', 'Enter the password (an app password for Google)')
    return { cred: { password } }
  }
  if (!has('oauth', s)) return fail('not_initialized', 'The installed email service cannot sign in with Google or Microsoft. Update it first.', 409)
  const signed = peekSignedIn(body.oauthFlow)
  if (!signed) return fail('precondition_failed', 'The sign-in expired or was already used. Sign in again.', 409, 'oauthFlow')
  // The token is for the account the person signed in to; it must be the mailbox they named
  if (signed.address !== address) return invalidField('address', 'Sign in again with this address')
  const c = signed.client
  return {
    cred: { oauth: oauthEntry(c, signed.refreshToken) },
    auth: { kind: 'oauth', provider: c.provider, clientId: c.clientId, ...(c.provider === 'microsoft' ? { tenant: c.tenant || MICROSOFT_SHARED_TENANT } : {}) },
  }
}

/** The vault value for a sign-in (after the check: a token rotated during it is the one kept) */
const vaultValue = (cred: MailboxCredential) => ('oauth' in cred ? oauthVaultValue(cred.oauth.refresh_token, cred.oauth.client_secret) : cred.password)

/** A flow is used once: gone after a connect that worked or failed for good; kept when the page asks the person something (409) */
async function withFlow<T>(body: any, job: () => Promise<ServiceResult<T>>): Promise<ServiceResult<T>> {
  const r = await job()
  if (typeof body?.oauthFlow === 'string' && r.status !== 409) dropFlow(body.oauthFlow)
  return r
}

async function connectMailboxUnlocked(body: any, by: string): Promise<ServiceResult<{ mailbox: string; check: MailboxCheck }>> {
  const address = typeof body?.address === 'string' ? body.address.trim().toLowerCase() : body?.address
  if (!isAddress(address)) return invalidField('address', 'Enter one email address')
  const s = loadEmailSettings()
  const signIn = credentialFrom(body, address, s)
  if (isFail(signIn)) return signIn
  const { cred, auth } = signIn
  const username = body?.username === undefined ? address : body.username
  if (!isLine(username, 320) || !username) return invalidField('username', 'Enter the user name (usually the email address)')
  // Sign in with Google or Microsoft: the provider's own servers unless the page sent others
  const known = auth ? PROVIDERS[auth.provider] : null
  const imap = readServer(body?.imap ?? (known ? { host: known.imap[0], port: known.imap[1] } : undefined), 'imap')
  if (isFail(imap)) return imap
  const smtp = readServer(body?.smtp ?? (known ? { host: known.smtp[0], port: known.smtp[1] } : undefined), 'smtp')
  if (isFail(smtp)) return smtp
  if (body?.defaultAgent !== undefined && !isAgentName(body.defaultAgent)) return invalidField('defaultAgent', 'Pick an agent')

  if (s.mailboxes.some(m => m.address === address)) return fail('already_exists', 'This mailbox is already connected here', 409)
  // Two addresses can make one name (a.b@ and a-b@): the second gets -2
  let name = mailboxNameFor(address)
  for (let n = 2; s.mailboxes.some(m => m.name === name); n++) name = `${mailboxNameFor(address).slice(0, 59)}-${n}`
  if (!nodeSupportsGateway()) return fail('precondition_failed', `The email service needs Node 22.23.4 or later (this is ${process.versions.node})`, 409)

  // No organization yet: the form asks for its name first (spec 1.8); it is set once the check passed
  const org = getOrganization() ? null : typeof body?.organization === 'string' ? body.organization.trim().toLowerCase() : ''
  if (org === '') return fail('organization_not_set', 'This AI Maestro has no organization name yet', 400, 'organization')
  if (org && !isValidOrganizationName(org)) return invalidField('organization', 'Use lower-case letters, digits and hyphens, starting with a letter')

  // Two gateways on one mailbox deliver every mail twice (spec 5)
  const elsewhere = await connectedElsewhere(address)
  if (elsewhere.host) return fail('already_exists', `This mailbox is already connected on ${elsewhere.host}`, 409)
  if (elsewhere.unreachable.length && body?.ignoreUnreachableHosts !== true) {
    return fail('precondition_failed', `Could not ask ${elsewhere.unreachable.join(', ')} whether this mailbox is connected there`, 409, 'ignoreUnreachableHosts', { unreachable: elsewhere.unreachable })
  }

  if (!isInstalled(s.gateway.version)) {
    const inst = await installEmailGatewayUnlocked(by)
    if (inst.status !== 200) return inst as ServiceResult<never>
    Object.assign(s, loadEmailSettings())
  }

  const vaultName = vaultNameFor(name, Object.values(s.vaultNames), auth ? 'oauth' : 'password')
  const check = await runCheck(s, { name, address, username, imap }, cred, 200, false)
  if (check.status !== 200) return check as ServiceResult<never>
  const found = check.data as MailboxCheck

  // The gateway needs the server that marks real senders; more than one: the person picks (spec 3.1)
  let authservId = typeof body?.authservId === 'string' ? body.authservId.trim().toLowerCase() : ''
  if (!authservId) {
    if (found.authservIds.length === 1) authservId = found.authservIds[0]
    else if (found.authservIds.length > 1) return fail('precondition_failed', 'Which server checks your incoming mail?', 409, 'authservId', { choices: found.authservIds, check: found })
    else if (!hasFeature('optional-authserv')) {
      return fail('external_provider', 'Your provider does not mark which senders are real. Sender rules and trusted senders are off for this mailbox.', 422, undefined, { code: 'no-authserv' })
    }
  } else if (!found.authservIds.includes(authservId)) {
    return invalidField('authservId', 'Pick one of the servers the check found')
  }

  if (org) {
    const set = setOrganization(org)
    if (!set.success) return invalidField('organization', set.error || 'Could not set the organization name')
    appendEmailChange(by, `Organization name set to ${org}`)
  }

  try {
    await setSecret(vaultName, vaultValue(cred))
  } catch (e) {
    return vaultFailure(e)
  }
  const idFail = await ensureIdentity(s)
  if (idFail) { await deleteSecret(vaultName).catch(() => undefined); return idFail }

  const mb = newMailbox({ address, name, username, imap, smtp, authservId, defaultAgent: body?.defaultAgent ?? '' })
  if (auth) mb.auth = auth
  s.mailboxes.push(mb)
  s.vaultNames[name] = vaultName
  // Agents write only to the mailbox's own domain until the person chooses Anyone (spec 1.6); another mailbox's domain is the team's too
  if (s.mailboxes.length === 1) s.allowedRecipients = [`@${mb.domain}`]
  else if (s.allowedRecipients && !s.allowedRecipients.includes(`@${mb.domain}`)) s.allowedRecipients = [...s.allowedRecipients, `@${mb.domain}`]
  const refused = await apply(s, { restart: true })
  // Nothing half-stored: the password leaves the vault with the refused mailbox
  if (refused) { await deleteSecret(vaultName).catch(() => undefined); return refused }
  appendEmailChange(by, `Connected ${address}${auth ? ` (signed in with ${auth.provider === 'google' ? 'Google' : 'Microsoft'})` : ''}`, undefined, { imap: `${imap.host}:${imap.port}`, smtp: `${smtp.host}:${smtp.port}` })
  return ok({ mailbox: name, check: found }, 201)
}

export async function checkMailboxNow(name: string): Promise<ServiceResult<MailboxCheck>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  const cred = await mailboxCredential(s, mb)
  if (!cred) return noSignIn(mb)
  return runCheck(s, mb, cred)
}

const noSignIn = (mb: MailboxSettings) => mb.auth
  ? fail('precondition_failed', 'No sign-in is stored for this mailbox. Sign in again.', 409, 'oauthFlow')
  : fail('precondition_failed', 'No password is stored for this mailbox. Enter it again.', 409, 'password')

/** Send off for an address (a new server, a refused cut-over): Trial (shadow) stays, it sends nothing */
function sendOff(a: EmailAddressSettings): void {
  a.send = false
  if (a.sendMode === 'live') a.sendMode = 'off'
}

/**
 * Replace the password. A change of server, port or user name needs the password typed again in the same call:
 * a stored password never goes to a new server (spec 4.1). A changed IMAP server resets every address to Trial (2.6).
 */
/** Every Live entry of the mailbox ends: the gateway's UIDs no longer mean the same mail */
function backToTrial(mb: MailboxSettings, note: string): void {
  for (const a of mb.addresses) {
    if (a.receive === 'live') { a.receive = 'trial'; a.note = note }
    delete a.live
    sendOff(a)
  }
  if (mb.defaultReceive === 'live') mb.defaultReceive = 'trial'
  delete mb.defaultLive
}

/** Would the gateway take these settings? (no file is written) */
async function checkOnly(s: EmailSettings): Promise<ServiceResult<never> | null> {
  const ready = s.mailboxes.filter(complete)
  if (!ready.length) return null
  try {
    await validateRouting(routingYaml({ ...s, mailboxes: ready }, s.identity?.tenant || getOrganization() || '', featuresOf(s)), s)
    return null
  } catch (e) {
    if (e instanceof RoutingError) return fail('invalid_field', e.message, 400, e.path)
    throw e
  }
}

async function changeMailboxPasswordUnlocked(name: string, body: any, by: string): Promise<ServiceResult<{ changed: true; backToTrial: boolean }>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  const signIn = credentialFrom(body, mb.address, s)
  if (isFail(signIn)) return signIn
  const { cred, auth } = signIn
  const username = body?.username === undefined ? mb.username : body.username
  if (!isLine(username, 320) || !username) return invalidField('username', 'Enter the user name')
  const imap = body?.imap === undefined ? mb.imap : readServer(body.imap, 'imap')
  if (isFail(imap)) return imap
  const read = body?.smtp === undefined ? mb.smtp : readServer(body.smtp, 'smtp')
  if (isFail(read)) return read
  // A security chosen earlier stays unless the call sets it
  const smtp = read.security || !mb.smtp.security ? read : { ...read, security: mb.smtp.security }

  const check = await runCheck(s, { ...mb, username, imap }, cred, 200, false)
  if (check.status !== 200) return check as ServiceResult<never>
  // Another IMAP server or account: the gateway's place is gone. Another SMTP server: the From test no longer holds.
  const imapChanged = imap.host !== mb.imap.host || imap.port !== mb.imap.port || username !== mb.username
  const smtpChanged = smtp.host !== mb.smtp.host || smtp.port !== mb.smtp.port || smtp.security !== mb.smtp.security
  const smtpText = (x: MailboxSettings['smtp']) => `${x.host}:${x.port}${x.security ? ` (${x.security})` : ''}`
  const before = { username: mb.username, imap: `${mb.imap.host}:${mb.imap.port}`, smtp: smtpText(mb.smtp) }
  Object.assign(mb, { username, imap, smtp })
  if (imapChanged) backToTrial(mb, 'The server changed: turn Live on again')
  if (smtpChanged) for (const a of mb.addresses) sendOff(a)
  // A password replaced by a sign-in (or back) changes the vault name: _PASSWORD or _OAUTH
  const oldVault = s.vaultNames[mb.name]
  const vaultName = !!auth === !!mb.auth && oldVault ? oldVault : vaultNameFor(mb.name, Object.values(s.vaultNames).filter(n => n !== oldVault), auth ? 'oauth' : 'password')
  if (auth) mb.auth = auth
  else delete mb.auth
  s.vaultNames[mb.name] = vaultName
  // The settings are checked before the vault changes: a refused file never leaves a password for another server
  const invalid = await checkOnly(s)
  if (invalid) return invalid
  try {
    await queued(() => setSecret(vaultName, vaultValue(cred)))
  } catch (e) {
    return vaultFailure(e)
  }
  const refused = await apply(s, { restart: true })
  if (refused) return refused
  if (oldVault && oldVault !== vaultName) await queued(() => deleteSecret(oldVault)).catch(() => undefined)
  appendEmailChange(by, `${mb.address}: ${auth ? 'signed in again' : 'password changed'}${imapChanged ? ', server changed (every address back to Trial)' : ''}`, before,
    { username, imap: `${imap.host}:${imap.port}`, smtp: smtpText(smtp) })
  return ok({ changed: true, backToTrial: imapChanged })
}

async function disconnectMailboxUnlocked(name: string, by: string): Promise<ServiceResult<{ disconnected: string }>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  s.mailboxes = s.mailboxes.filter(m => m !== mb)
  const vaultName = s.vaultNames[name]
  delete s.vaultNames[name]
  const refused = await apply(s, { restart: true })
  if (refused) return refused
  if (vaultName) await deleteSecret(vaultName).catch(() => undefined)
  appendEmailChange(by, `Disconnected ${mb.address}`)
  return ok({ disconnected: name })
}

// ---------- one address (spec 1.3, 1.4, 2.6) ----------

function agentList(v: unknown, field: string): string[] | ServiceResult<never> {
  if (!Array.isArray(v) || !v.every(isAgentName)) return invalidField(field, 'Agent names hold letters, digits, "_" and "-" only')
  return [...new Set(v as string[])]
}

function senderDefaultsFor(agent: string): { fromName: string; signature: string } {
  const label = getAgentByName(agent)?.label || agent
  return senderDefaults(label, getOrganization() || '')
}

/** Live → Trial or Off: stop at the current highest UID; the entry goes once the cursor passed it (spec 2.6) */
function endLive(live: LiveEntry | undefined, next: number | null): LiveEntry | undefined {
  if (!live) return undefined
  if (live.state === 'pending' || next === null) return undefined
  return { ...live, state: 'ending', untilUid: Math.max(live.fromUid, next - 1) }
}

async function updateEmailAddressUnlocked(name: string, address: string, body: any, by: string): Promise<ServiceResult<{ address: string; warnings: string[] }>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  if (!body || typeof body !== 'object') return invalidField('body', 'Send the address settings')
  const warnings: string[] = []

  // "All other mail" (spec 1.3)
  if (address === 'default') {
    const before = { agent: mb.defaultAgent, receive: mb.defaultReceive }
    if (body.agent !== undefined) { if (!isAgentName(body.agent)) return invalidField('agent', 'Pick an agent'); mb.defaultAgent = body.agent }
    if (body.receive !== undefined) {
      const r = await setReceive(s, mb, body.receive, mb.defaultReceive, mb.defaultLive)
      if (isFail(r)) return r
      mb.defaultReceive = r.receive
      mb.defaultLive = r.live
    }
    const refused = await apply(s)
    if (refused) return refused
    appendEmailChange(by, `${mb.address}, all other mail: ${describe(before, { agent: mb.defaultAgent, receive: mb.defaultReceive })}`, before, { agent: mb.defaultAgent, receive: mb.defaultReceive })
    return ok({ address: 'default', warnings })
  }

  const key = address.trim().toLowerCase()
  if (!isAddress(key)) return invalidField('address', 'Enter one email address')
  let a = mb.addresses.find(x => x.address === key)
  const before = a ? snapshot(a) : null
  if (!a) {
    if (!isAgentName(body.agent)) return invalidField('agent', 'Pick an agent for this address')
    if (s.mailboxes.some(m => m.addresses.some(x => x.address === key))) return fail('already_exists', 'This address is already in the list', 409)
    a = newAddress(key, body.agent, senderDefaultsFor(body.agent))
    mb.addresses.push(a)
  }

  if (body.agent !== undefined) {
    if (!isAgentName(body.agent)) return invalidField('agent', 'Pick an agent')
    if (body.agent !== a.agent && body.fromName === undefined) a.fromName = senderDefaultsFor(body.agent).fromName
    a.agent = body.agent
  }
  if (body.copies !== undefined) { const v = agentList(body.copies, 'copies'); if (isFail(v)) return v; a.copies = v.filter(x => x !== a!.agent) }
  if (body.sendAgents !== undefined) {
    const v = agentList(body.sendAgents, 'sendAgents'); if (isFail(v)) return v
    a.sendAgents = v.filter(x => x !== a!.agent)
    // One address, one voice (spec 1.4): allowed after the warning
    if (a.sendAgents.length) warnings.push('second-sender')
  }
  if (body.fromName !== undefined) { if (!isLine(body.fromName, 100)) return invalidField('fromName', 'One line, at most 100 characters'); a.fromName = body.fromName.trim() }
  if (body.signature !== undefined) { if (!isLine(body.signature, 200)) return invalidField('signature', 'One line, at most 200 characters'); a.signature = body.signature.trim() }
  if (body.urgent !== undefined) { if (typeof body.urgent !== 'boolean') return invalidField('urgent', 'true or false'); a.urgent = body.urgent }
  if (body.urgentAckMinutes !== undefined) {
    if (!Number.isInteger(body.urgentAckMinutes) || body.urgentAckMinutes < 1 || body.urgentAckMinutes > 1440) return invalidField('urgentAckMinutes', '1 to 1440 minutes')
    a.urgentAckMinutes = body.urgentAckMinutes
  }
  if (body.urgentEscalateTo !== undefined) { const v = agentList(body.urgentEscalateTo, 'urgentEscalateTo'); if (isFail(v)) return v; a.urgentEscalateTo = v }
  if (body.fromRules !== undefined) {
    if (!Array.isArray(body.fromRules)) return invalidField('fromRules', 'A list of rules')
    const rules = []
    for (const [i, r] of body.fromRules.entries()) {
      const from = typeof r?.from === 'string' ? r.from.trim().toLowerCase() : ''
      if (!isSenderPattern(from)) return invalidField(`fromRules[${i}].from`, 'An address or @domain')
      const agents = agentList(r?.agents, `fromRules[${i}].agents`); if (isFail(agents)) return agents
      if (!agents.length) return invalidField(`fromRules[${i}].agents`, 'Pick an agent')
      rules.push({ from, agents })
    }
    a.fromRules = rules
  }
  if (body.urgentRules !== undefined) {
    if (!Array.isArray(body.urgentRules)) return invalidField('urgentRules', 'A list of rules')
    const rules = []
    for (const [i, r] of body.urgentRules.entries()) {
      const from = typeof r?.from === 'string' ? r.from.trim().toLowerCase() : ''
      if (!isSenderPattern(from)) return invalidField(`urgentRules[${i}].from`, 'An address or @domain')
      if (!isLine(r?.subjectPrefix, 100) || !r.subjectPrefix.trim()) return invalidField(`urgentRules[${i}].subjectPrefix`, 'Enter the start of the subject')
      const max = r?.maxPerHour ?? 6
      if (!Number.isInteger(max) || max < 1 || max > 1000) return invalidField(`urgentRules[${i}].maxPerHour`, '1 to 1000 an hour')
      rules.push({ from, subjectPrefix: r.subjectPrefix.trim(), maxPerHour: max })
    }
    a.urgentRules = rules
  }
  if (body.schedule !== undefined) {
    const sc = body.schedule
    if (!sc || !['5m', '30m'].includes(sc.every) || typeof sc.businessHours !== 'boolean') return invalidField('schedule', 'Every 5 or 30 minutes, always or in business hours')
    if (sc.businessHours && !s.businessHours) return invalidField('schedule', 'Set the business hours first')
    a.schedule = { every: sc.every, businessHours: sc.businessHours }
  }
  if (body.send !== undefined) {
    if (body.send !== false) return invalidField('send', 'Send turns on only through the send test')
    a.send = false
    if (a.sendMode) a.sendMode = 'off'
  }
  // Gateway G5: Off and Trial (shadow) by hand; Live only through the send test
  if (body.sendMode !== undefined) {
    if (!has('send-mode', s)) return invalidField('sendMode', 'The installed email service has no send Trial')
    if (body.sendMode !== 'off' && body.sendMode !== 'shadow') return invalidField('sendMode', 'Send turns Live only through the send test')
    a.sendMode = body.sendMode
    a.send = false
  }
  if (body.receive !== undefined) {
    const r = await setReceive(s, mb, body.receive, a.receive, a.live)
    if (isFail(r)) return r
    a.receive = r.receive
    a.live = r.live
    delete a.note
    // Before G5 the gateway ties Send to Receive Live
    if (a.receive !== 'live' && !has('send-mode', s)) sendOff(a)
  }

  const refused = await apply(s)
  if (refused) return refused
  appendEmailChange(by, `${key}: ${before ? describe(before, snapshot(a)) : `added for ${a.agent}`}`, before ?? undefined, snapshot(a))
  return ok({ address: key, warnings })
}

async function setReceive(s: EmailSettings, mb: MailboxSettings, raw: unknown, current: ReceiveMode, live: LiveEntry | undefined): Promise<{ receive: ReceiveMode; live: LiveEntry | undefined } | ServiceResult<never>> {
  if (raw !== 'off' && raw !== 'trial' && raw !== 'live') return invalidField('receive', 'Off, Trial or Live')
  if (raw === current) return { receive: current, live }
  if (raw === 'live') {
    if (!complete(mb)) return invalidField('defaultAgent', 'Pick the agent for all other mail first')
    const next = await uidNext(s, mb)
    if (next === null) return fail('external_provider', 'Could not read the mailbox to start Live. Try again in a minute.', 502)
    return { receive: 'live', live: { fromUid: next, state: 'pending', tries: 1, requestedAt: new Date(emailDeps.now()).toISOString() } }
  }
  if (current === 'live') {
    if (live?.state !== 'accepted') return { receive: raw, live: undefined }
    const next = await uidNext(s, mb)
    if (next === null) return fail('external_provider', 'Could not read the mailbox to start Live. Try again in a minute.', 502)
    return { receive: raw, live: endLive(live, next) }
  }
  return { receive: raw, live }
}

function snapshot(a: EmailAddressSettings) {
  return { agent: a.agent, copies: a.copies, receive: a.receive, send: a.send, ...(a.sendMode ? { sendMode: a.sendMode } : {}), sendAgents: a.sendAgents, fromName: a.fromName, signature: a.signature,
    urgent: a.urgent, fromRules: a.fromRules, urgentRules: a.urgentRules, schedule: a.schedule }
}

/** "receive: trial → live, agent: a → b": the change in words for the log */
function describe(before: Record<string, unknown>, after: Record<string, unknown>): string {
  const parts = Object.keys(after).filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map(k => typeof after[k] === 'object' ? `${k} changed` : `${k}: ${String(before[k] ?? '—')} → ${String(after[k])}`)
  return parts.join(', ') || 'no change'
}

async function removeEmailAddressUnlocked(name: string, address: string, by: string): Promise<ServiceResult<{ removed: string }>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  const key = address.trim().toLowerCase()
  const before = mb.addresses.find(a => a.address === key)
  if (!before) return notFound('Address', key)
  mb.addresses = mb.addresses.filter(a => a !== before)
  const refused = await apply(s)
  if (refused) return refused
  appendEmailChange(by, `${key}: removed (mail to it goes to all other mail)`, snapshot(before))
  return ok({ removed: key })
}

/**
 * The From test (spec 1.3, gateway G6 c): one mail from the alias to the mailbox; Send turns on only when the mail
 * arrived from the alias itself. "Copy in Sent" is reported, not required.
 */
const SENT_COPY = ['provider', 'appended', 'no-sent-folder', 'failed'] as const
type SentCopy = typeof SENT_COPY[number]

async function testEmailSendUnlocked(name: string, address: string, by: string): Promise<ServiceResult<{ passed: boolean; from: string | null; sentCopy: SentCopy | null; send: boolean }>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  const a = mb.addresses.find(x => x.address === address.trim().toLowerCase())
  if (!a) return notFound('Address', address)
  const sendMode = has('send-mode', s)
  // Before G5 the gateway sends only for an address that is Live
  if (a.receive !== 'live' && !sendMode) return invalidState('Send needs Receive Live first')
  const starttls = has('starttls', s)
  if (smtpSecurity(mb.smtp) === 'starttls' && !starttls) return invalidState('Your provider sends only on port 587; the email service cannot use it yet')
  if (!isInstalled(s.gateway.version) || !hasFeature('test-send')) return fail('not_initialized', 'The installed email service cannot run the send test yet', 409)
  const cred = await mailboxCredential(s, mb)
  if (!cred) return noSignIn(mb)
  if ('oauth' in cred && !has('oauth', s)) return fail('not_initialized', 'The installed email service cannot sign in with Google or Microsoft. Update it first.', 409)
  const c = oneShotCredential(mb.username, cred, mb.name)
  const r = await oneAtATime(mb.name, () => emailDeps.runOneShot(gatewayCommand(s.gateway.version!)!, [
    '--test-send', a.address, '--host', mb.imap.host, '--port', String(mb.imap.port), '--smtp-host', mb.smtp.host,
    '--smtp-port', String(mb.smtp.port), ...(starttls ? ['--smtp-security', smtpSecurity(mb.smtp)] : []),
    '--user', mb.username, '--folder', mb.folder, '--wait-seconds', '60',
    ...(a.fromName ? ['--from-name', a.fromName] : []), ...(a.signature ? ['--signature', a.signature] : []), ...c.args,
  ], { ...c.io, timeoutMs: 200_000 }))
  if (r.exitCode === 2 || !r.data) return fail('internal_error', 'The email service did not understand the send test', 500)
  if (r.data.ok !== true) {
    const code = String(r.data.error || 'error')
    const stage = r.data.stage === 'smtp' || r.data.stage === 'imap' ? r.data.stage : undefined
    return fail('external_provider', CHECK_ERRORS[code] ?? 'The test mail could not be sent.', 502, undefined, { code, stage })
  }
  const arrived = r.data.arrived ?? {}
  const from = typeof arrived.from === 'string' ? arrived.from.trim().toLowerCase() : null
  // Send opens only when the mail arrived and its From is the alias (the provider did not rewrite it)
  const passed = arrived.found === true && arrived.fromIsAlias === true
  const sentCopy: SentCopy | null = SENT_COPY.includes(r.data.sentCopy) ? r.data.sentCopy : null
  if (passed && !a.send) {
    a.send = true
    if (sendMode) a.sendMode = 'live'
    const refused = await apply(s, { restart: true })
    if (refused) return refused
  }
  appendEmailChange(by, `${a.address}: send test ${passed ? 'passed, Send on' : `failed (${arrived.found ? `arrived from ${from ?? 'unknown'}` : 'did not arrive'})`}`, undefined, { from, sentCopy })
  return ok({ passed, from, sentCopy, send: a.send })
}

function invalidState(message: string): ServiceResult<never> {
  return fail('invalid_state', message, 409)
}

// ---------- the mailbox-wide rules (spec 1.5, 1.6) ----------

async function updateMailboxSettingsUnlocked(name: string, body: any, by: string): Promise<ServiceResult<{ updated: true }>> {
  const s = loadEmailSettings()
  const mb = findMailbox(s, name)
  if (!mb) return notFound('Mailbox', name)
  if (!body || typeof body !== 'object') return invalidField('body', 'Send the settings')
  const before = { spam: mb.spam, operatorSenders: mb.operatorSenders, allowedRecipients: s.allowedRecipients, hold: s.hold }
  const patterns = (v: unknown, field: string): string[] | ServiceResult<never> => {
    if (!Array.isArray(v)) return invalidField(field, 'A list of addresses or @domains')
    const out = v.map(x => (typeof x === 'string' ? x.trim().toLowerCase() : x))
    return out.every(isSenderPattern) ? [...new Set(out as string[])] : invalidField(field, 'A list of addresses or @domains')
  }

  if (body.spam !== undefined) { if (!['ignore', 'count', 'deliver'].includes(body.spam)) return invalidField('spam', 'Ignore, Count only or Deliver'); mb.spam = body.spam }
  if (body.operatorSenders !== undefined) { const v = patterns(body.operatorSenders, 'operatorSenders'); if (isFail(v)) return v; mb.operatorSenders = v }
  if (body.fullBodySenders !== undefined) { const v = patterns(body.fullBodySenders, 'fullBodySenders'); if (isFail(v)) return v; mb.fullBodySenders = v }
  if (body.alerts !== undefined) {
    const b = agentList(body.alerts?.bounce ?? [], 'alerts.bounce'); if (isFail(b)) return b
    const c = agentList(body.alerts?.complaint ?? [], 'alerts.complaint'); if (isFail(c)) return c
    mb.alerts = { bounce: b, complaint: c }
  }
  if (body.folder !== undefined) {
    if (!isLine(body.folder, 200) || !body.folder.trim()) return invalidField('folder', 'A folder name')
    // UIDs are per folder: Live starts again from Trial in the new one
    if (body.folder.trim() !== mb.folder) backToTrial(mb, 'The folder changed: turn Live on again')
    mb.folder = body.folder.trim()
  }
  if (body.maxSendsPerDay !== undefined) {
    if (!Number.isInteger(body.maxSendsPerDay) || body.maxSendsPerDay < 0 || body.maxSendsPerDay > 100000) return invalidField('maxSendsPerDay', '0 (no cap) to 100000')
    mb.maxSendsPerDay = body.maxSendsPerDay
  }
  if (body.caps !== undefined) {
    const allowed = ['max_fetch_bytes', 'max_header_bytes', 'max_attachment_bytes', 'max_attachments', 'max_body_chars', 'max_send_retries'] as const
    const caps: MailboxSettings['caps'] = {}
    for (const [k, v] of Object.entries(body.caps ?? {})) {
      if (!(allowed as readonly string[]).includes(k) || !Number.isInteger(v) || (v as number) < 1) return invalidField(`caps.${k}`, 'A positive whole number')
      caps[k as typeof allowed[number]] = v as number
    }
    mb.caps = caps
  }
  // Host-wide (one gateway per host)
  if (body.hold !== undefined) { const v = agentList(body.hold, 'hold'); if (isFail(v)) return v; s.hold = v }
  if (body.allowedRecipients !== undefined) {
    if (body.allowedRecipients === null) s.allowedRecipients = null
    else {
      const v = patterns(body.allowedRecipients, 'allowedRecipients'); if (isFail(v)) return v
      if (!v.length) return invalidField('allowedRecipients', 'Add at least one, or choose Anyone')
      s.allowedRecipients = v
    }
  }
  if (body.timezone !== undefined) { if (!isTimeZone(body.timezone)) return invalidField('timezone', 'Pick a time zone'); s.timezone = body.timezone }
  if (body.businessHours !== undefined) {
    const bh = body.businessHours
    if (bh === null) {
      if (s.mailboxes.some(m => m.addresses.some(a => a.schedule.businessHours))) return invalidField('businessHours', 'An address checks only in business hours; change it first')
      s.businessHours = null
    } else {
      if (!Array.isArray(bh?.days) || !bh.days.length || !bh.days.every(isDay) || !isHhmm(bh.start) || !isHhmm(bh.end) || bh.end <= bh.start) {
        return invalidField('businessHours', 'Days (mon, tue, …) and a start before the end, as HH:MM')
      }
      s.businessHours = { days: [...new Set(bh.days as string[])], start: bh.start, end: bh.end }
    }
  }
  if (body.digest !== undefined) {
    if (body.digest !== null && (!isHhmm(body.digest?.at) || !isAgentName(body.digest?.to))) return invalidField('digest', 'A time (HH:MM) and an agent')
    s.digest = body.digest && { at: body.digest.at, to: body.digest.to }
  }
  if (body.sentReport !== undefined) {
    if (body.sentReport !== null && (!isDay(body.sentReport?.day) || !isHhmm(body.sentReport?.at) || !isAgentName(body.sentReport?.to))) return invalidField('sentReport', 'A day, a time (HH:MM) and an agent')
    s.sentReport = body.sentReport && { day: body.sentReport.day, at: body.sentReport.at, to: body.sentReport.to }
  }

  const refused = await apply(s)
  if (refused) return refused
  const after = { spam: mb.spam, operatorSenders: mb.operatorSenders, allowedRecipients: s.allowedRecipients, hold: s.hold }
  appendEmailChange(by, `${mb.address}: ${describe(before, after)}${body.allowedRecipients === null ? ' (agents may write to anyone)' : ''}`, before, after)
  return ok({ updated: true })
}

// ---------- lifecycle (spec 2.2) ----------

async function installEmailGatewayUnlocked(by: string): Promise<ServiceResult<{ version: string }>> {
  if (!releasePinned()) return fail('not_initialized', 'No email service release is pinned in this version of AI Maestro', 409)
  try {
    const { version } = await downloadBundle(emailDeps.fetch)
    return finishInstall(version, by)
  } catch (e) {
    return fail('operation_failed', `Could not install the email service: ${errText(e)}`, 502, undefined, { url: PINNED_RELEASE.url, sha256: PINNED_RELEASE.sha256 })
  }
}

/** "Install from file" for a host with no internet: the file must have the pinned hash */
async function installEmailGatewayFromFileUnlocked(bytes: Buffer, by: string): Promise<ServiceResult<{ version: string }>> {
  try {
    const { version } = installBundle(bytes)
    return finishInstall(version, by)
  } catch (e) {
    return fail('invalid_field', `Could not install the email service: ${errText(e)}`, 400, 'file')
  }
}

async function finishInstall(version: string, by: string): Promise<ServiceResult<{ version: string }>> {
  const s = loadEmailSettings()
  if (s.gateway.version && s.gateway.version !== version) return ok({ version }) // an update: updateEmailGateway switches
  s.gateway.version = version
  saveEmailSettings(s)
  appendEmailChange(by, `Email service ${version} installed`)
  await startEmailGatewayIfConfigured()
  return ok({ version })
}

async function waitHealthy(timeoutMs: number): Promise<boolean> {
  const end = emailDeps.now() + timeoutMs
  while (emailDeps.now() < end) {
    const port = emailDeps.supervisor().port()
    if (port) {
      try {
        const r = await gatewayFetch(port, '/health', null, {}, emailDeps.fetch)
        // Answering is not enough: no refused setting, and every mailbox signed in
        const mail = r.body?.mail
        const boxes = Object.values(mail?.mailboxes ?? {}) as any[]
        if (r.status === 200 && r.body?.status === 'ok' && !(mail?.errors ?? []).length && boxes.length > 0 &&
          boxes.every(m => m?.state === 'ok' && m?.lastLoginOkAt)) return true
      } catch { /* not up yet */ }
    }
    await emailDeps.sleep(5000)
  }
  return false
}

/** Install the pinned version beside the old one, switch, and go back if it is not healthy in 2 minutes */
async function updateEmailGatewayUnlocked(by: string): Promise<ServiceResult<{ version: string; rolledBack: boolean }>> {
  const s = loadEmailSettings()
  const old = s.gateway.version
  if (!releasePinned()) return fail('not_initialized', 'No email service release is pinned in this version of AI Maestro', 409)
  if (old === PINNED_RELEASE.version) return ok({ version: old, rolledBack: false })
  if (!isInstalled(PINNED_RELEASE.version)) {
    try { await downloadBundle(emailDeps.fetch) } catch (e) { return fail('operation_failed', `Could not install the email service: ${errText(e)}`, 502) }
  }
  s.gateway = { version: PINNED_RELEASE.version, previousVersion: old }
  saveEmailSettings(s)
  const sup = emailDeps.supervisor()
  await sup.restart({ byHand: true })
  if (!s.mailboxes.some(complete) || (await waitHealthy(120_000))) {
    appendEmailChange(by, `Email service updated ${old ?? '—'} → ${PINNED_RELEASE.version}`)
    return ok({ version: PINNED_RELEASE.version, rolledBack: false })
  }
  if (PINNED_RELEASE.stateFormatChange || !isInstalled(old)) {
    appendEmailChange(by, `Email service update to ${PINNED_RELEASE.version} is not healthy (no rollback for this update)`)
    return fail('operation_failed', 'The new email service did not answer healthy within 2 minutes', 502)
  }
  s.gateway = { version: old, previousVersion: PINNED_RELEASE.version }
  saveEmailSettings(s)
  await sup.restart({ byHand: true })
  appendEmailChange(by, `Email service update to ${PINNED_RELEASE.version} rolled back to ${old}`)
  return ok({ version: old!, rolledBack: true })
}

/** Restart; "Start from now" (spec 2.7) sets MAIL_ALLOW_FIRST_RUN for one start and moves damaged state aside */
async function restartEmailGatewayUnlocked(body: any, by: string): Promise<ServiceResult<{ state: string }>> {
  const fromNow = body?.fromNow === true
  const sup = emailDeps.supervisor()
  // Stopped first: a running gateway writes its state again on SIGTERM
  await sup.stop()
  if (fromNow) {
    const dir = path.join(gatewayDir(), 'state')
    const stamp = new Date(emailDeps.now()).toISOString().replace(/[:.]/g, '-')
    for (const f of ['imap-state.json', 'imap-state.json.bak']) {
      const p = path.join(dir, f)
      if (fs.existsSync(p)) fs.renameSync(p, `${p}.damaged-${stamp}`)
    }
  }
  const state = await sup.start({ byHand: true, firstRun: fromNow })
  appendEmailChange(by, fromNow ? 'Email service started from now (mail that came while it was stopped is skipped)' : 'Email service restarted')
  return ok({ state })
}

/** The vault's encrypted file store, for a host whose keychain cannot be written (spec 4.2) */
export function chooseEmailFileVault(body: any, by: string): ServiceResult<{ backend: string }> {
  if (body?.backend !== 'file') return invalidField('backend', 'Only the encrypted file store can be chosen here')
  try { setSavedBackend('file') } catch (e) { return fail('operation_failed', errText(e), 500) }
  appendEmailChange(by, 'The vault uses the encrypted file store on this host')
  return ok({ backend: 'file' })
}

// ---------- status (spec 2.7) and the cut-over (2.6) ----------

const minutesAgo = (iso: string | null | undefined, now: number) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)) : null)

/** The mailbox's /health entry in plain words; codes and reasons decide, not only the state */
export function mailboxStatus(health: any, mb: { name: string; imap: { host: string } }, now = Date.now(), statsError: string | null = null): MailboxStatus {
  // /api/stats knows a revoked sign-in even while IMAP is off (a send found it)
  const m = statsError ? { groups: {}, ...health?.mail?.mailboxes?.[mb.name] } : health?.mail?.mailboxes?.[mb.name]
  const reasons: string[] = Array.isArray(health?.mail?.reasons) ? health.mail.reasons : []
  const notes: string[] = []
  // A file-scope refusal stops every mailbox
  const top = (Array.isArray(health?.mail?.errors) ? health.mail.errors : []).find((e: any) => e?.code === 'config-error')
  if (top) return { level: 'error', text: `A setting is refused: ${top.path}`, path: top.path, notes }
  if (!m) return { level: 'off', text: 'Not checked yet', notes }
  const codes: string[] = [...(m.errors ?? []).map((e: any) => String(e?.code)), ...(statsError ? [statsError] : [])]
  const groups = Object.values(m.groups ?? {}) as any[]
  const pending = groups.reduce((n, g) => n + (Number(g?.pendingUids) || 0), 0)
  if (pending > 0) notes.push(`Mail waiting: ${pending}`)
  if (m.deadLettersOpen > 0) notes.push(`${m.deadLettersOpen} mails could not be delivered after 5 tries. They are still in your mailbox.`)
  if (m.heldOpen > 0) notes.push(`${m.heldOpen} mails wait for paused agents.`)
  const backlog = Number(health?.mail?.outbound?.retryBacklog) || 0
  if (backlog > 0) notes.push(`${backlog} mails are waiting to be sent; your provider is slow to answer.`)
  const base = { lastLoginOkAt: m.lastLoginOkAt ?? null, pendingUids: pending, notes }

  if (codes.includes('config-error')) {
    const p = (m.errors as any[]).find(e => e.code === 'config-error')?.path
    return { ...base, level: 'error', text: `A setting is refused: ${p}`, path: p }
  }
  if (codes.includes('state-error') || m.state === 'state-error') return { ...base, level: 'error', text: "The email service's records are damaged.", action: 'start-from-now' }
  if (codes.includes('first-run-refused')) return { ...base, level: 'error', text: 'The email service lost its place.', action: 'start-from-now' }
  if (codes.includes('oauth-revoked')) return { ...base, level: 'error', text: 'The provider ended the sign-in (revoked, expired or the password changed). Sign in again.', action: 'sign-in-again' }
  if (codes.includes('login-refused')) return { ...base, level: 'error', text: 'Your provider refused the password 3 times. We stopped for an hour so the account is not locked.', action: 'change-password' }
  if (codes.includes('network-error')) return { ...base, level: 'warn', text: `Cannot reach ${mb.imap.host}. We try again in a few minutes.` }
  if (reasons.some(r => r.startsWith(`cursor-stuck:${mb.name}:`))) return { ...base, level: 'warn', text: 'Mail waits and does not move.', action: 'restart' }
  const ago = minutesAgo(m.lastLoginOkAt, now)
  if (reasons.some(r => r === `login-stale:${mb.name}` || r.startsWith(`poll-stale:${mb.name}:`))) {
    return { ...base, level: 'warn', text: ago === null ? 'No check yet.' : `No check for ${ago} minutes.` }
  }
  return { ...base, level: 'ok', text: ago === null ? 'Connected' : `Connected · checked ${ago} min ago` }
}

/** The per-mailbox part of the gateway's /api/stats (G6 b, G14; 0.2.21 mail-stats.ts) */
interface MailboxStats {
  trial: Record<string, number>
  /** G5: sends recorded and not sent (send Trial) per alias, last 24 hours */
  shadowSends: Record<string, number>
  /** Why the gateway stopped this mailbox until a restart: oauth-revoked or first-run-refused */
  error: 'oauth-revoked' | 'first-run-refused' | null
  quarantined: number
  liveAccepted: { alias: string; fromUid: number }[]
  liveRefused: { alias: string; fromUid: number }[]
  today: { sends: number; recipients: number; bytesRead: number } | null
  maxSendsPerDay: number | null
}
/** One mailbox from the gateway's /api/stats (0.2.18: `mailboxes.<name>`, the cut-over in liveAliases[].state) */
export function readMailboxStats(stats: any, name: string): MailboxStats | null {
  const m = stats?.mailboxes?.[name]
  if (!m || typeof m !== 'object') return null
  const live = (state: string) => (Array.isArray(m.liveAliases) ? m.liveAliases : [])
    .filter((e: any) => e?.state === state && typeof e?.alias === 'string' && Number.isInteger(e?.fromUid))
    .map((e: any) => ({ alias: e.alias.toLowerCase(), fromUid: e.fromUid }))
  const d = m.last24h
  const counts = (v: unknown) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([, n]) => Number.isInteger(n)).map(([k, n]) => [k.toLowerCase(), n])) as Record<string, number>
  return {
    trial: counts(m.trial),
    shadowSends: counts(m.shadowSends),
    error: m.error === 'oauth-revoked' || m.error === 'first-run-refused' ? m.error : null,
    // Per alias since 0.2.18; a plain number before
    quarantined: Number.isInteger(m.quarantined) ? m.quarantined : Object.values(counts(m.quarantined)).reduce((a, b) => a + b, 0),
    liveAccepted: live('accepted'),
    liveRefused: live('refused'),
    today: d && typeof d === 'object' ? { sends: Number(d.mailsSent) || 0, recipients: Number(d.recipientsSent) || 0, bytesRead: Number(d.imapBytesRead) || 0 } : null,
    maxSendsPerDay: Number.isInteger(m.maxSendsPerDay) ? m.maxSendsPerDay : null,
  }
}

export const MAX_LIVE_TRIES = 3

/**
 * One pass of the cut-over (spec 2.6): pending entries the gateway took become accepted; refused ones take a new
 * UIDNEXT, at most 3 times, then go back to Trial with the reason. Ending entries go once every cursor passed them.
 * Returns whether anything changed. `next` reads a fresh UIDNEXT.
 */
export async function reconcileLive(mb: MailboxSettings, stats: MailboxStats, health: any, next: () => Promise<number | null>, now = new Date()): Promise<boolean> {
  let changed = false
  const groups = health?.mail?.mailboxes?.[mb.name]?.groups ?? {}
  // Cursors are per folder: the spam folder's (#spam) never counts for an INBOX entry
  const cursorOf = (group: string | null): number | null => {
    const keys = Object.keys(groups).filter(k => k.startsWith(`${mb.folder}#`) && (group === null || k === `${mb.folder}#${group}`))
    const list = keys.map(k => groups[k]?.cursor).filter(Number.isInteger) as number[]
    return list.length ? Math.min(...list) : null
  }
  const rows: { alias: string; group: string | null; get: () => LiveEntry | undefined; set: (l: LiveEntry | undefined, refused?: boolean) => void }[] = [
    ...mb.addresses.map(a => ({
      alias: a.address, group: scheduleGroup(a.schedule) as string | null, get: () => a.live,
      set: (l: LiveEntry | undefined, refused?: boolean) => { a.live = l; if (refused) { a.receive = 'trial'; sendOff(a); a.note = 'Mail is arriving fast. Try again in a minute.' } },
    })),
    { alias: 'default', group: null, get: () => mb.defaultLive, set: (l: LiveEntry | undefined, refused?: boolean) => { mb.defaultLive = l; if (refused) mb.defaultReceive = 'trial' } },
  ]
  for (const row of rows) {
    const live = row.get()
    if (!live) continue
    const match = (e: { alias: string; fromUid: number }) => e.alias === row.alias && e.fromUid === live.fromUid
    if (live.state === 'pending' && stats.liveAccepted.some(match)) {
      row.set({ ...live, state: 'accepted', since: now.toISOString() }); changed = true
    } else if (live.state === 'pending' && stats.liveRefused.some(match)) {
      const uid = live.tries < MAX_LIVE_TRIES ? await next() : null
      if (uid === null) row.set(undefined, true)
      else row.set({ ...live, fromUid: uid, tries: live.tries + 1, requestedAt: now.toISOString() })
      changed = true
    } else if (live.state === 'ending' && live.untilUid !== undefined && (cursorOf(row.group) ?? -1) >= live.untilUid) {
      row.set(undefined); changed = true
    }
  }
  return changed
}

// ---------- the page's view ----------

export interface EmailStateView {
  host: string
  organization: string | null
  gateway: {
    state: GatewayState
    version: string | null
    pinned: { version: string; url: string; sha256: string; stateFormatChange: boolean } | null
    updateAvailable: boolean
    nodeOk: boolean
    nodeVersion: string
    identity: { name: string; address: string } | null
    restartsInWindow: number
    /** The last log lines (already free of mail content), only when it keeps stopping */
    lastLines?: string[]
    /** Phase 2 features of the gateway this host runs (or will install): without them the page offers the password form and Send Off/On */
    features: { oauth: boolean; starttls: boolean; sendMode: boolean; attachmentsAmp: boolean }
    /** The project's shared Microsoft app is set: Sign in with Microsoft needs no setup */
    microsoftShared: boolean
    /** Where Google sends the browser back (shown in the guided setup) */
    oauthRedirect: string
  }
  settings: Pick<EmailSettings, 'timezone' | 'businessHours' | 'hold' | 'allowedRecipients' | 'digest' | 'sentReport'>
  mailboxes: Array<MailboxSettings & {
    status: MailboxStatus
    trial: Record<string, number>
    /** Send Trial: what each address would have sent, last 24 hours */
    shadowSends: Record<string, number>
    quarantined: number
    limits: { sendsToday: number | null; sendCap: number | null; recipientsToday: number | null; recipientsCap: number | null; mbReadToday: number | null; mbReadCap: number | null; connectionsUsed: number; connectionsCap: number | null }
    sendNeedsStartTls: boolean
  }>
}

/** Everything the page shows; never a secret. Read only: it changes nothing (peers call it too). */
export async function getEmailState(): Promise<ServiceResult<EmailStateView>> {
  const s = loadEmailSettings()
  const sup = emailDeps.supervisor()
  const st = sup.status()
  const port = sup.port()
  let health: any = null
  let stats: any = null
  if (port) {
    const token = await getSecret(GATEWAY_ADMIN_TOKEN_SECRET).catch(() => null)
    health = await gatewayFetch(port, '/health', null, {}, emailDeps.fetch).then(r => r.body).catch(() => null)
    stats = token ? await gatewayFetch(port, '/api/stats', token, {}, emailDeps.fetch).then(r => r.body).catch(() => null) : null
  }

  const installed = isInstalled(s.gateway.version)
  const state: GatewayState = !installed ? 'not-installed' : st.state === 'failing' ? 'failing' : st.state === 'running' ? 'running' : st.state === 'starting' ? 'starting' : 'stopped'
  const pinned = releasePinned() ? { version: PINNED_RELEASE.version, url: PINNED_RELEASE.url, sha256: PINNED_RELEASE.sha256, stateFormatChange: PINNED_RELEASE.stateFormatChange } : null
  return ok({
    host: getSelfHostId(),
    organization: getOrganization(),
    gateway: {
      state, version: s.gateway.version, pinned, updateAvailable: !!pinned && installed && s.gateway.version !== pinned.version,
      nodeOk: nodeSupportsGateway(), nodeVersion: process.versions.node,
      identity: s.identity ? { name: s.identity.name, address: s.identity.address } : null,
      restartsInWindow: st.exitsInWindow,
      ...(state === 'failing' ? { lastLines: st.lastLines } : {}),
      features: { oauth: has('oauth', s), starttls: has('starttls', s), sendMode: has('send-mode', s), attachmentsAmp: has('attachments-amp', s) },
      microsoftShared: !!MICROSOFT_SHARED_CLIENT_ID,
      oauthRedirect: redirectUri('google', emailDeps.maestroPort()),
    },
    settings: { timezone: s.timezone, businessHours: s.businessHours, hold: s.hold, allowedRecipients: s.allowedRecipients, digest: s.digest, sentReport: s.sentReport },
    mailboxes: s.mailboxes.map(mb => {
      const ms = readMailboxStats(stats, mb.name)
      const limits = providerOfHost(mb.imap.host)?.limits
      return {
        ...mb,
        status: state === 'failing' ? { level: 'error', text: 'The email service keeps stopping.', action: 'restart', notes: [] }
          : !port ? { level: 'off', text: complete(mb) ? 'The email service is not running' : 'Pick the agent for all other mail to start', notes: [] }
          : mailboxStatus(health, mb, emailDeps.now(), ms?.error ?? null),
        trial: ms?.trial ?? {},
        shadowSends: ms?.shadowSends ?? {},
        quarantined: ms?.quarantined ?? 0,
        limits: {
          sendsToday: ms?.today?.sends ?? null, sendCap: ms?.maxSendsPerDay ?? (mb.maxSendsPerDay || limits?.sendsPerDay || null),
          recipientsToday: ms?.today?.recipients ?? null, recipientsCap: limits?.recipientsPerDay ?? null,
          mbReadToday: ms?.today ? Math.round(ms.today.bytesRead / 1024 / 1024) : null, mbReadCap: limits?.downloadMbPerDay ?? null,
          // Per mailbox: the running gateway's IMAP connection, plus one for the Sent copy after each send (one at a time); a check or send test holds one more
          connectionsUsed: (port ? 2 : 0) + (oneShotBusy(mb.name) ? 1 : 0), connectionsCap: limits?.connections ?? null,
        },
        sendNeedsStartTls: smtpSecurity(mb.smtp) === 'starttls' && !has('starttls', s),
      }
    }),
  })
}

export function getEmailChanges(limit?: unknown): ServiceResult<{ changes: EmailChange[] }> {
  const n = limit === undefined || limit === null || limit === '' ? 50 : Number(limit)
  if (!Number.isInteger(n) || n < 1 || n > 500) return invalidField('limit', '1 to 500')
  return ok({ changes: listEmailChanges(n) })
}

/** Advanced → Download settings: the generated routing.yaml, which holds no secret */
export function getEmailRouting(): ServiceResult<{ yaml: string }> {
  const s = loadEmailSettings()
  return ok({ yaml: routingYaml(s, s.identity?.tenant || getOrganization() || '', featuresOf(s)) })
}

/** The Doctor's check (spec 2.7), in the same words as the page */
export async function emailDoctorSummary(): Promise<{ status: 'pass' | 'warn' | 'fail'; message: string } | null> {
  const s = loadEmailSettings()
  if (!s.mailboxes.length) return null
  const r = await getEmailState()
  const view = r.data as EmailStateView
  if (view.gateway.state === 'failing') return { status: 'fail', message: 'Email: the email service keeps stopping' }
  if (view.gateway.state === 'not-installed') return { status: 'warn', message: 'Email: the email service is not installed' }
  if (view.gateway.state !== 'running') return { status: 'warn', message: 'Email: the email service is not running' }
  const bad = view.mailboxes.find(m => m.status.level === 'error') ?? view.mailboxes.find(m => m.status.level === 'warn')
  if (bad) return { status: bad.status.level === 'error' ? 'fail' : 'warn', message: `Email: ${bad.address}: ${bad.status.text}` }
  return { status: 'pass', message: 'Email: the email service is healthy' }
}

/** The server's minute tick: moves the cut-over (spec 2.6) while an address is going Live or back */
export async function emailTick(): Promise<void> {
  const s = loadEmailSettings()
  const moving = s.mailboxes.some(m => m.defaultLive?.state === 'pending' || m.defaultLive?.state === 'ending' ||
    m.addresses.some(a => a.live?.state === 'pending' || a.live?.state === 'ending'))
  if (!moving) return
  await withEmailLock(async () => {
    const s = loadEmailSettings()
    const port = emailDeps.supervisor().port()
    if (!port) return
    const token = await getSecret(GATEWAY_ADMIN_TOKEN_SECRET).catch(() => null)
    if (!token) return
    const health = await gatewayFetch(port, '/health', null, {}, emailDeps.fetch).then(r => r.body).catch(() => null)
    const stats = await gatewayFetch(port, '/api/stats', token, {}, emailDeps.fetch).then(r => r.body).catch(() => null)
    let changed = false
    for (const mb of s.mailboxes) {
      const ms = readMailboxStats(stats, mb.name)
      if (ms && (await reconcileLive(mb, ms, health, () => uidNext(s, mb)))) changed = true
    }
    if (changed) await apply(s)
  })
}

// ---------- the entry points: one change at a time (load, modify, save) ----------

/** One lock for every settings change, on globalThis: server.mjs (tsx) and the Next.js bundle share it */
function withEmailLock<T>(job: () => Promise<T>): Promise<T> {
  const g = globalThis as any
  const prev: Promise<unknown> = g.__aimEmailLock ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(job)
  g.__aimEmailLock = next.catch(() => undefined)
  return next
}

export function connectMailbox(body: any, by: string): Promise<ServiceResult<{ mailbox: string; check: MailboxCheck }>> {
  return withEmailLock(() => withFlow(body, () => connectMailboxUnlocked(body, by)))
}
export function changeMailboxPassword(name: string, body: any, by: string): Promise<ServiceResult<{ changed: true; backToTrial: boolean }>> {
  return withEmailLock(() => withFlow(body, () => changeMailboxPasswordUnlocked(name, body, by)))
}
export function disconnectMailbox(name: string, by: string): Promise<ServiceResult<{ disconnected: string }>> {
  return withEmailLock(() => disconnectMailboxUnlocked(name, by))
}
export function updateEmailAddress(name: string, address: string, body: any, by: string): Promise<ServiceResult<{ address: string; warnings: string[] }>> {
  return withEmailLock(() => updateEmailAddressUnlocked(name, address, body, by))
}
export function removeEmailAddress(name: string, address: string, by: string): Promise<ServiceResult<{ removed: string }>> {
  return withEmailLock(() => removeEmailAddressUnlocked(name, address, by))
}
export function testEmailSend(name: string, address: string, by: string): Promise<ServiceResult<{ passed: boolean; from: string | null; sentCopy: SentCopy | null; send: boolean }>> {
  return withEmailLock(() => testEmailSendUnlocked(name, address, by))
}
export function updateMailboxSettings(name: string, body: any, by: string): Promise<ServiceResult<{ updated: true }>> {
  return withEmailLock(() => updateMailboxSettingsUnlocked(name, body, by))
}
export function installEmailGateway(by: string): Promise<ServiceResult<{ version: string }>> {
  return withEmailLock(() => installEmailGatewayUnlocked(by))
}
export function installEmailGatewayFromFile(bytes: Buffer, by: string): Promise<ServiceResult<{ version: string }>> {
  return withEmailLock(() => installEmailGatewayFromFileUnlocked(bytes, by))
}
export function updateEmailGateway(by: string): Promise<ServiceResult<{ version: string; rolledBack: boolean }>> {
  return withEmailLock(() => updateEmailGatewayUnlocked(by))
}
export function restartEmailGateway(body: any, by: string): Promise<ServiceResult<{ state: string }>> {
  return withEmailLock(() => restartEmailGatewayUnlocked(body, by))
}
