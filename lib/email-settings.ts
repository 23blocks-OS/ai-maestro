/**
 * Settings → Email (F170): the settings store, its defaults, the input checks and the change log.
 * docs/design/email-page.md sections 1.10, 3.3, 4.1, 4.3. No secret is ever stored here.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import type { EmailAddressSettings, EmailChange, EmailSettings, MailboxSettings } from '@/types/email'

// ---------- paths ----------

const home = () => process.env.HOME || os.homedir()
/** ~/.aimaestro/email: settings.json and changes.jsonl (no secrets) */
export const emailDir = () => path.join(home(), '.aimaestro', 'email')
/** ~/.aimaestro/email-gateway (0700): app/<version>/, state/, attachments/, logs/, keys/, routing.yaml (spec 2.1) */
export const gatewayDir = () => path.join(home(), '.aimaestro', 'email-gateway')
const settingsFile = () => path.join(emailDir(), 'settings.json')
export const changesFile = () => path.join(emailDir(), 'changes.jsonl')

export function writePrivate(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, data, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

// ---------- input checks (spec 4.3) ----------

const ADDRESS = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/
const AGENT = /^[a-zA-Z0-9_-]{1,63}$/
const HOST = /^(?=.{1,253}$)[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

export const isAddress = (v: unknown): v is string => typeof v === 'string' && v.length <= 254 && ADDRESS.test(v)
export const isAgentName = (v: unknown): v is string => typeof v === 'string' && AGENT.test(v)
export const isHostName = (v: unknown): v is string => typeof v === 'string' && HOST.test(v)
export const isPort = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 65535
/** An address or @domain: sender rules, trusted senders, allowed recipients */
export const isSenderPattern = (v: unknown): v is string => typeof v === 'string' && v.length <= 254 && (ADDRESS.test(v) || /^@[^@\s<>"]+\.[^@\s<>"]+$/.test(v))
export const isHhmm = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v)
export const isDay = (v: unknown): v is string => typeof v === 'string' && DAYS.includes(v)
/** Plain one-line text (a sender name, a signature, a user name): no line breaks or control characters */
export const isLine = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length <= max && !CONTROL.test(v)
export function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || !v) return false
  try { new Intl.DateTimeFormat('en-US', { timeZone: v }); return true } catch { return false }
}

// ---------- names (spec 3.1, 3.3) ----------

/** desk@acme.example → desk-acme-example (the gateway's mailbox and credential name) */
export function mailboxNameFor(address: string): string {
  return address.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63)
}

const VAULT_PREFIX = 'AIM_EMAIL_'
export const GATEWAY_AMP_KEY_SECRET = 'AIM_EMAIL_GATEWAY_AMP_KEY'
export const GATEWAY_ADMIN_TOKEN_SECRET = 'AIM_EMAIL_GATEWAY_ADMIN_TOKEN'

/**
 * The vault name of a mailbox's password (`_PASSWORD`) or its OAuth secrets (`_OAUTH`): upper case, every other
 * character `_`, a second mailbox with the same name gets `_2` (then `_3`), and the whole name fits the vault's 64 characters.
 */
export function vaultNameFor(mailbox: string, taken: Iterable<string>, kind: 'password' | 'oauth' = 'password'): string {
  const VAULT_SUFFIX = kind === 'oauth' ? '_OAUTH' : '_PASSWORD'
  const used = new Set(taken)
  const base = mailbox.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const room = 64 - VAULT_PREFIX.length - VAULT_SUFFIX.length
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '' : `_${n}`
    const name = `${VAULT_PREFIX}${base.slice(0, room - tail.length)}${tail}${VAULT_SUFFIX}`
    if (!used.has(name)) return name
  }
}

/** The gateway's AMP name on this host (spec 2.5): unique across the network because host ids are */
export function gatewayAgentName(hostId: string): string {
  const id = hostId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  return `email-gateway-${id}`.slice(0, 63).replace(/-+$/, '')
}

// ---------- the store ----------

export function emptySettings(): EmailSettings {
  let timezone = 'UTC'
  try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { /* UTC */ }
  return {
    version: 1, timezone, businessHours: null, hold: [], allowedRecipients: null, digest: null, sentReport: null,
    mailboxes: [], vaultNames: {}, gateway: { version: null, previousVersion: null }, identity: null,
  }
}

/**
 * No file is no setup. A file that cannot be read is kept as a copy and nothing is saved over it (the mailbox,
 * its vault names and the gateway's identity are in it) until a person moves it away.
 */
export function loadEmailSettings(): EmailSettings {
  let text: string
  try { text = fs.readFileSync(settingsFile(), 'utf8') } catch { return emptySettings() }
  try {
    return { ...emptySettings(), ...JSON.parse(text) }
  } catch {
    const copy = `${settingsFile()}.bad`
    try { if (!fs.existsSync(copy)) fs.copyFileSync(settingsFile(), copy) } catch { /* the original stays anyway */ }
    console.error(`[Email] ${settingsFile()} cannot be read; a copy is in ${copy}. Email settings are not saved until it is fixed or moved away.`)
    return { ...emptySettings(), unreadable: true } as EmailSettings
  }
}

export function saveEmailSettings(s: EmailSettings): void {
  if ((s as { unreadable?: boolean }).unreadable) throw new Error(`${settingsFile()} cannot be read; fix it or move it away first`)
  writePrivate(settingsFile(), JSON.stringify(s, null, 2) + '\n')
}

// ---------- defaults (spec 1.10) ----------

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** "Ana from Acme" and "Ana · AI team member, Acme" from the agent's first name and the organization */
export function senderDefaults(agentLabel: string, organization: string): { fromName: string; signature: string } {
  const first = title((agentLabel.trim().split(/[\s_-]+/)[0] || agentLabel).slice(0, 60))
  const company = title(organization.split('-').join(' ').slice(0, 60))
  return { fromName: `${first} from ${company}`, signature: `${first} · AI team member, ${company}` }
}

export function newAddress(address: string, agent: string, sender: { fromName: string; signature: string }): EmailAddressSettings {
  return {
    address: address.toLowerCase(), agent, copies: [], receive: 'trial', send: false, sendAgents: [],
    fromName: sender.fromName, signature: sender.signature, urgent: false, fromRules: [], urgentRules: [],
    schedule: { every: '5m', businessHours: false },
  }
}

/** Google's limit is 2,000 sends a day; the cap stays below it so the provider's own stop never hits the person's mail (spec 2.9) */
export function defaultSendCap(imapHost: string): number {
  return /(^|\.)(gmail|google|googlemail)\.com$/i.test(imapHost) ? 1800 : 0
}

export function newMailbox(input: {
  address: string; name?: string; username: string; imap: { host: string; port: number }; smtp: { host: string; port: number }
  authservId: string; defaultAgent: string; now?: Date
}): MailboxSettings {
  const address = input.address.toLowerCase()
  return {
    name: input.name ?? mailboxNameFor(address), address, domain: address.split('@')[1], username: input.username,
    imap: input.imap, smtp: input.smtp, authservId: input.authservId.toLowerCase(), folder: 'INBOX', spam: 'count',
    defaultAgent: input.defaultAgent, defaultReceive: 'off', addresses: [], operatorSenders: [], fullBodySenders: [],
    alerts: { bounce: [], complaint: [] }, maxSendsPerDay: defaultSendCap(input.imap.host), caps: {},
    connectedAt: (input.now ?? new Date()).toISOString(),
  }
}

// ---------- the change log (spec 4.1) ----------

const YEAR_MS = 365 * 24 * 3_600_000
const PRUNE_AT_BYTES = 1024 * 1024

/** One line per change. Callers pass words and plain values only; the log never sees a secret. */
export function appendEmailChange(by: string, what: string, before?: unknown, after?: unknown, now = new Date()): void {
  const line: EmailChange = { at: now.toISOString(), by: by || 'unknown', what, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) }
  const file = changesFile()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.appendFileSync(file, JSON.stringify(line) + '\n', { mode: 0o600 })
  try {
    if (fs.statSync(file).size > PRUNE_AT_BYTES) {
      const keep = readChanges().filter(c => now.getTime() - Date.parse(c.at) < YEAR_MS)
      writePrivate(file, keep.map(c => JSON.stringify(c)).join('\n') + '\n')
    }
  } catch { /* the line is written; pruning waits for the next one */ }
}

function readChanges(): EmailChange[] {
  try {
    return fs.readFileSync(changesFile(), 'utf8').split('\n').filter(Boolean).flatMap(l => {
      try { return [JSON.parse(l) as EmailChange] } catch { return [] }
    })
  } catch {
    return []
  }
}

/** The newest first */
export function listEmailChanges(limit = 50): EmailChange[] {
  return readChanges().reverse().slice(0, limit)
}
