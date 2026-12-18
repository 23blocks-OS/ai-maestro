/**
 * Settings → Email (F170): the writer. From the page's settings it makes the gateway's three inputs
 * (docs/design/email-page.md sections 2.4 and 3): routing.yaml (no secrets), the child's environment,
 * and the credentials document that goes to the child through an inherited pipe (CREDENTIALS_FD=3, gateway G2).
 *
 * YAML is written from objects with the `yaml` library, never by string building.
 */

import { stringify } from 'yaml'
import release from '@/lib/email-gateway-release.json'
import type { EmailAddressSettings, EmailSettings, LiveEntry, MailboxSettings, SendMode } from '@/types/email'
import type { OAuthEntry } from '@/lib/email-oauth'

// ---------- routing.yaml (spec 3.1) ----------

export const scheduleName = (s: { every: string; businessHours: boolean }) => `every-${s.every}${s.businessHours ? '-business' : ''}`
const DEFAULT_SCHEDULE = scheduleName({ every: '5m', businessHours: false })

/** One agent as `agent`, several as `agents` (the gateway refuses a route with both) */
const agentOrAgents = (list: string[]) => (list.length === 1 ? { agent: list[0] } : { agents: list })
const uniq = (list: string[]) => [...new Set(list)]

function liveAlias(alias: string, live: LiveEntry | undefined): Record<string, unknown>[] {
  if (!live) return []
  return [{ alias, from_uid: live.fromUid, ...(live.untilUid !== undefined ? { until_uid: live.untilUid } : {}) }]
}

function route(a: EmailAddressSettings): Record<string, unknown> {
  return {
    ...agentOrAgents(uniq([a.agent, ...a.copies])),
    ...(a.urgent ? { urgent: true } : {}),
    ...(a.fromRules.length ? { from_rules: a.fromRules.map(r => ({ from: r.from, ...agentOrAgents(uniq(r.agents)) })) } : {}),
    ...(a.urgentRules.length ? { urgent_rules: a.urgentRules.map(r => ({ from: r.from, subject_prefix: r.subjectPrefix, max_per_hour: r.maxPerHour })) } : {}),
  }
}

/**
 * Keys only a newer gateway knows (0.2.17 refuses unknown keys): `max_sends_per_day` (G14, feature "send-cap") and
 * `from_name`/`signature` in send_as (G13, feature "sender-identity"). The pinned release says which it has.
 */
export type GatewayFeatures = readonly string[]
const PINNED_FEATURES: GatewayFeatures = (release as { features: string[] }).features

/** The Send switch of an address: G5's mode when set, else phase 1's On/Off */
export const sendModeOf = (a: EmailAddressSettings): SendMode => a.sendMode ?? (a.send ? 'live' : 'off')
/** Which addresses get a send_as entry: Trial and Live with G5 ("send-mode"), only On without it */
const sends = (a: EmailAddressSettings, features: GatewayFeatures) => (features.includes('send-mode') ? sendModeOf(a) !== 'off' : a.send)
/** Which addresses keep MAIL_SMTP_MODE live: the env mode is the ceiling, send_as modes choose below it */
export const anySends = (mbs: MailboxSettings[], features: GatewayFeatures) => mbs.some(m => m.addresses.some(a => sends(a, features)))
/**
 * Gateway G9 as built (0.2.21 defaultSmtpSecurity): STARTTLS on 587 only, implicit TLS on every other port; a choice
 * the person made wins. Written out so the file says what the gateway does.
 */
export const smtpSecurity = (smtp: { port: number; security?: 'tls' | 'starttls' }): 'tls' | 'starttls' =>
  smtp.security ?? (smtp.port === 587 ? 'starttls' : 'tls')

function mailbox(mb: MailboxSettings, tenant: string, features: GatewayFeatures): Record<string, unknown> {
  const groups: Record<string, { schedule: string; aliases: string[]; default?: true }> = {
    [DEFAULT_SCHEDULE]: { schedule: DEFAULT_SCHEDULE, aliases: [], default: true },
  }
  for (const a of mb.addresses) {
    const g = scheduleName(a.schedule)
    ;(groups[g] ??= { schedule: g, aliases: [] }).aliases.push(a.address)
  }
  const smtp = mb.addresses.some(a => sends(a, features))
  const live = [
    ...mb.addresses.flatMap(a => liveAlias(a.address, a.live)),
    ...liveAlias('default', mb.defaultLive),
  ]
  return {
    tenant,
    host: mb.imap.host,
    port: mb.imap.port,
    credential: mb.name,
    authserv_id: mb.authservId,
    folder: mb.folder,
    spam: { folder: 'auto', mode: mb.spam },
    groups,
    default_agent: mb.defaultAgent,
    ...(mb.operatorSenders.length ? { operator_senders: mb.operatorSenders } : {}),
    ...(mb.fullBodySenders.length ? { full_body_senders: mb.fullBodySenders } : {}),
    ...(mb.alerts.bounce.length || mb.alerts.complaint.length
      ? { alerts: { ...(mb.alerts.bounce.length ? { bounce: mb.alerts.bounce } : {}), ...(mb.alerts.complaint.length ? { complaint: mb.alerts.complaint } : {}) } }
      : {}),
    // Written only when an address may send (spec 3.1)
    ...(smtp ? { smtp: { host: mb.smtp.host, port: mb.smtp.port, ...(features.includes('starttls') ? { security: smtpSecurity(mb.smtp) } : {}) } } : {}),
    ...(live.length ? { live_aliases: live } : {}),
    ...mb.caps,
    // Gateway G14: the daily send cap
    ...(mb.maxSendsPerDay > 0 && features.includes('send-cap') ? { max_sends_per_day: mb.maxSendsPerDay } : {}),
  }
}

function timers(s: EmailSettings): Record<string, unknown> | null {
  const urgent = s.mailboxes.flatMap(m => m.addresses).filter(a => a.urgent && a.urgentEscalateTo?.length)
  const out: Record<string, unknown> = {}
  // One watchdog for every urgent address: the shortest time and every agent chosen (spec 3.1)
  if (urgent.length) {
    out.watchdog = {
      ack_within: `${Math.min(...urgent.map(a => a.urgentAckMinutes ?? 15))}m`,
      escalate_to: uniq(urgent.flatMap(a => a.urgentEscalateTo ?? [])),
    }
  }
  if (s.digest) out.postmaster_digest = { at: s.digest.at, to: s.digest.to }
  if (s.sentReport) out.sent_report = { day: s.sentReport.day, at: s.sentReport.at, to: s.sentReport.to }
  return Object.keys(out).length ? out : null
}

/** The routing document as an object: the routes, the imap section and the outbound rules */
export function buildRouting(s: EmailSettings, tenant: string, features: GatewayFeatures = PINNED_FEATURES): Record<string, unknown> {
  const identity = features.includes('sender-identity')
  const routes: Record<string, unknown> = {}
  for (const mb of s.mailboxes) for (const a of mb.addresses) routes[a.address] = route(a)

  const schedules: Record<string, unknown> = { 'every-5m': { every: '5m' }, 'every-30m': { every: '30m' } }
  if (s.businessHours) {
    schedules['every-5m-business'] = { every: '5m', window: 'business_hours' }
    schedules['every-30m-business'] = { every: '30m', window: 'business_hours' }
  }

  const sendAs: Record<string, unknown> = {}
  for (const mb of s.mailboxes) {
    for (const a of mb.addresses.filter(x => sends(x, features))) {
      sendAs[a.address] = {
        mailbox: mb.name,
        agents: uniq([a.agent, ...a.sendAgents]),
        // Gateway G5: shadow records what the agent would send, live sends
        ...(features.includes('send-mode') ? { mode: sendModeOf(a) } : {}),
        // Gateway G13: applied to every send from the address; the agent cannot drop them
        ...(identity && a.fromName ? { from_name: a.fromName } : {}),
        ...(identity && a.signature ? { signature: a.signature } : {}),
      }
    }
  }
  const outbound = {
    ...(Object.keys(sendAs).length ? { send_as: sendAs } : {}),
    ...(s.allowedRecipients ? { allowed_recipients: s.allowedRecipients } : {}),
  }
  const t = timers(s)

  return {
    routes,
    imap: {
      timezone: s.timezone,
      ...(s.businessHours ? { business_hours: s.businessHours } : {}),
      schedules,
      ...(s.hold.length ? { hold: s.hold } : {}),
      mailboxes: Object.fromEntries(s.mailboxes.map(mb => [mb.name, mailbox(mb, tenant, features)])),
      ...(Object.keys(outbound).length ? { outbound } : {}),
      ...(t ? { timers: t } : {}),
    },
  }
}

export function routingYaml(s: EmailSettings, tenant: string, features?: GatewayFeatures): string {
  return stringify(buildRouting(s, tenant, features), { lineWidth: 0 })
}

// ---------- the local check (until the gateway's own validator, G3, is in the pinned release) ----------

const ADDRESS = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/
const PATTERN = (v: unknown) => typeof v === 'string' && (ADDRESS.test(v) || /^@[^@\s]+\.[^@\s]+$/.test(v))
const NAME = /^[a-zA-Z0-9_-]+$/
const SECRET_KEY = /(^|_)(password|passwd|pass|secret|token|apikey|api_key|private_key)$/i
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)

export class RoutingError extends Error {
  // The gateway's own messages already start with the path
  constructor(readonly path: string, message: string) { super(message.startsWith(path) ? message : `${path}: ${message}`) }
}

function names(raw: unknown, where: string): string[] {
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]
  for (const a of list) if (typeof a !== 'string' || !NAME.test(a)) throw new RoutingError(where, `agent names may hold letters, digits, "_" and "-" only`)
  return list
}

function secretPaths(v: unknown, at = ''): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => secretPaths(x, `${at}[${i}]`))
  if (!isObj(v)) return []
  return Object.entries(v).flatMap(([k, x]) => [...(SECRET_KEY.test(k) ? [`${at}${at ? '.' : ''}${k}`] : []), ...secretPaths(x, `${at}${at ? '.' : ''}${k}`)])
}

/**
 * The rules of the gateway's parseRouting (email-gateway src/mail-config.ts, 0.2.17) that a page-made file can break.
 * A subset of the gateway's checks: the fallback when the installed gateway has no --validate-routing.
 */
export function checkRoutingLocally(doc: unknown): void {
  if (!isObj(doc)) throw new RoutingError('routing file', 'must be a map')
  const secrets = secretPaths(doc)
  if (secrets.length) throw new RoutingError(secrets[0], 'secrets do not belong in the routing file')
  const routes = isObj(doc.routes) ? doc.routes : {}
  for (const [addr, r] of Object.entries(routes)) {
    const w = `routes."${addr}"`
    if (!ADDRESS.test(addr)) throw new RoutingError(w, 'not an email address')
    if (!isObj(r)) throw new RoutingError(w, 'must be { agent } or { agents }')
    if (r.agent !== undefined && r.agents !== undefined) throw new RoutingError(w, 'give agent or agents, not both')
    if (names(r.agent ?? r.agents, w).length === 0) throw new RoutingError(w, 'no agent')
    for (const [i, fr] of (r.from_rules ?? []).entries()) {
      if (!PATTERN(fr.from)) throw new RoutingError(`${w}.from_rules[${i}]`, '"from" must be an address or @domain')
      if (fr.agent !== undefined && fr.agents !== undefined) throw new RoutingError(`${w}.from_rules[${i}]`, 'give agent or agents, not both')
      if (names(fr.agent ?? fr.agents, `${w}.from_rules[${i}]`).length === 0) throw new RoutingError(`${w}.from_rules[${i}]`, 'no agent')
    }
    for (const [i, ur] of (r.urgent_rules ?? []).entries()) {
      if (!PATTERN(ur.from)) throw new RoutingError(`${w}.urgent_rules[${i}]`, '"from" must be an address or @domain')
      if (!Number.isInteger(ur.max_per_hour) || ur.max_per_hour < 1) throw new RoutingError(`${w}.urgent_rules[${i}].max_per_hour`, 'must be a whole number of at least 1')
      if (typeof ur.subject_prefix !== 'string' || !ur.subject_prefix.trim()) throw new RoutingError(`${w}.urgent_rules[${i}].subject_prefix`, 'is required')
    }
  }
  const imap = doc.imap
  if (!isObj(imap)) return
  try { new Intl.DateTimeFormat('en-US', { timeZone: imap.timezone }) } catch { throw new RoutingError('imap.timezone', 'not an IANA time zone') }
  names(imap.hold, 'imap.hold')
  const mailboxes = isObj(imap.mailboxes) ? imap.mailboxes : {}
  for (const [name, mb] of Object.entries(mailboxes)) {
    const w = `imap.mailboxes.${name}`
    if (!NAME.test(name)) throw new RoutingError(w, 'the name may hold letters, digits, "_" and "-" only')
    for (const k of ['tenant', 'host', 'credential', 'authserv_id']) {
      if (typeof mb[k] !== 'string' || !mb[k].trim()) throw new RoutingError(`${w}.${k}`, 'is required')
    }
    const seen = new Set<string>()
    let defaults = 0
    for (const [g, grp] of Object.entries(mb.groups ?? {}) as [string, any][]) {
      if (!isObj(imap.schedules?.[grp.schedule])) throw new RoutingError(`${w}.groups.${g}.schedule`, `unknown schedule "${grp.schedule}"`)
      if (imap.schedules[grp.schedule].window && !imap.business_hours) throw new RoutingError(`${w}.groups.${g}.schedule`, 'uses business_hours, but imap.business_hours is not set')
      if (grp.default === true) defaults++
      for (const a of grp.aliases ?? []) {
        if (seen.has(a)) throw new RoutingError(w, `alias ${a} is in two groups`)
        if (!routes[a]) throw new RoutingError(`${w}.groups.${g}`, `alias ${a} has no route`)
        seen.add(a)
      }
    }
    if (defaults !== 1) throw new RoutingError(`${w}.groups`, `exactly one group must be default: true (found ${defaults})`)
    if (names(mb.default_agent, `${w}.default_agent`).length === 0) throw new RoutingError(w, 'unmatched mail has nowhere to go (set default_agent)')
    for (const [i, l] of (mb.live_aliases ?? []).entries()) {
      if (l.alias !== 'default' && !seen.has(l.alias)) throw new RoutingError(`${w}.live_aliases[${i}].alias`, `${l.alias} is in no group of this mailbox`)
      if (!Number.isInteger(l.from_uid) || l.from_uid < 0) throw new RoutingError(`${w}.live_aliases[${i}].from_uid`, 'must be a whole number')
      if (l.until_uid !== undefined && (!Number.isInteger(l.until_uid) || l.until_uid < l.from_uid)) throw new RoutingError(`${w}.live_aliases[${i}].until_uid`, 'must be a whole number not below from_uid')
    }
    for (const k of ['operator_senders', 'full_body_senders']) {
      for (const [i, p] of (mb[k] ?? []).entries()) if (!PATTERN(p)) throw new RoutingError(`${w}.${k}[${i}]`, 'must be an address or @domain')
    }
  }
  const outbound = imap.outbound
  if (outbound !== undefined) {
    for (const [alias, e] of Object.entries(outbound.send_as ?? {}) as [string, any][]) {
      const w = `imap.outbound.send_as."${alias}"`
      const mb = mailboxes[e.mailbox]
      if (!mb) throw new RoutingError(`${w}.mailbox`, `"${e.mailbox}" is not a valid mailbox`)
      if (!mb.smtp) throw new RoutingError(`${w}.mailbox`, `${e.mailbox} has no smtp`)
      if (names(e.agents, `${w}.agents`).length === 0) throw new RoutingError(`${w}.agents`, 'at least one agent')
      if (e.mode !== undefined && !['off', 'shadow', 'live'].includes(e.mode)) throw new RoutingError(`${w}.mode`, 'must be off, shadow or live')
    }
    for (const [name, mb] of Object.entries(mailboxes) as [string, any][]) {
      if (mb.smtp?.security !== undefined && !['tls', 'starttls'].includes(mb.smtp.security)) throw new RoutingError(`imap.mailboxes.${name}.smtp.security`, 'must be tls or starttls')
    }
    if (outbound.allowed_recipients !== undefined) {
      if (!Array.isArray(outbound.allowed_recipients) || outbound.allowed_recipients.length === 0) throw new RoutingError('imap.outbound.allowed_recipients', 'must be a list of addresses or @domains')
      for (const [i, p] of outbound.allowed_recipients.entries()) if (!PATTERN(p)) throw new RoutingError(`imap.outbound.allowed_recipients[${i}]`, 'must be an address or @domain')
    }
  }
}

// ---------- the child's environment (spec 3.2) and its credentials (3.3, G2) ----------

export interface ChildEnvInput {
  port: number
  maestroPort: number
  identity: { address: string; tenant: string }
  signingKeyFile: string
  dirs: { state: string; attachments: string; routing: string }
  smtpLive: boolean
  /** "Start from now" or an import: set for one start only */
  firstRun?: boolean
  /** Gateway G1: rotated refresh tokens come back on fd 4 */
  tokenUpdates?: boolean
  /** Gateway G10: the mesh URLs of the other hosts, where an agent's AMP attachment may live */
  attachmentOrigins?: string[]
}

/** http(s) origins only: the gateway refuses to start on an entry it cannot parse, so a bad host URL is left out */
export function attachmentOrigins(urls: (string | undefined)[]): string[] {
  const out = new Set<string>()
  for (const u of urls) {
    try {
      const o = new URL(u ?? '')
      // The list is comma-separated: an origin holding a comma would split into two bad entries
      if ((o.protocol === 'http:' || o.protocol === 'https:') && !o.origin.includes(',')) out.add(o.origin)
    } catch { /* not a URL */ }
  }
  return [...out]
}

/** Only what the gateway needs: AI Maestro's own environment (and anything secret in it) is not passed on */
export function buildChildEnv(i: ChildEnvInput, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const maestro = `http://127.0.0.1:${i.maestroPort}`
  return {
    ...(base.HOME ? { HOME: base.HOME } : {}),
    ...(base.PATH ? { PATH: base.PATH } : {}),
    ...(base.SYSTEMROOT ? { SYSTEMROOT: base.SYSTEMROOT } : {}),
    NODE_ENV: 'production',
    PORT: String(i.port),
    BIND_ADDRESS: '127.0.0.1',
    AIMAESTRO_URL: maestro,
    AMP_MAESTRO_URL: maestro,
    AMP_AGENT_ADDRESS: i.identity.address,
    AMP_TENANT: i.identity.tenant,
    AMP_SIGNING_KEY_FILE: i.signingKeyFile,
    AMP_AUTO_BOOTSTRAP: 'false',
    OUTBOUND_SOURCE: 'amp-pending',
    MAIL_IMAP_MODE: 'live',
    MAIL_SMTP_MODE: i.smtpLive ? 'live' : 'off',
    STATE_DIR: i.dirs.state,
    ATTACHMENTS_PATH: i.dirs.attachments,
    ROUTING_FILE: i.dirs.routing,
    CREDENTIALS_FD: '3',
    SETTINGS_READ_ONLY: 'true',
    OPERATOR_EMAILS: '',
    ...(i.firstRun ? { MAIL_ALLOW_FIRST_RUN: 'true' } : {}),
    ...(i.tokenUpdates ? { TOKEN_UPDATES_FD: '4' } : {}),
    ...(i.attachmentOrigins?.length ? { AMP_ATTACHMENT_ORIGINS: i.attachmentOrigins.join(',') } : {}),
  }
}

/** One mailbox's sign-in for the gateway: an app password, or OAuth (gateway G1) */
export type MailboxCredential = { password: string } | { oauth: OAuthEntry }
/** The gateway's mailbox entry: {username, app_password} or {username, oauth:{…}} (fd 3, and one-shots' --credential-stdin) */
export const credentialEntry = (username: string, c: MailboxCredential) =>
  'oauth' in c ? { username, oauth: c.oauth } : { username, app_password: c.password }

/** The credentials document written to fd 3 (gateway 0.2.19: JSON; its admin_token and amp.api_key win over the environment) */
export function credentialsJson(mailboxes: ({ name: string; username: string } & MailboxCredential)[], ampApiKey: string, adminToken: string): string {
  return JSON.stringify({
    mailboxes: Object.fromEntries(mailboxes.map(m => [m.name, credentialEntry(m.username, m)])),
    amp: { api_key: ampApiKey },
    admin_token: adminToken,
  })
}
