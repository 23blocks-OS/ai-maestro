/**
 * Settings → Email (F170, docs/design/email-page.md). What AI Maestro keeps in ~/.aimaestro/email/settings.json.
 * No secret is ever in these types: passwords, the gateway's AMP key and its admin token live in the vault.
 */

/** The Receive switch of one address (spec 1.3) */
export type ReceiveMode = 'off' | 'trial' | 'live'

/** The Send switch with gateway G5 (`send_as.<addr>.mode`) */
export type SendMode = 'off' | 'shadow' | 'live'

/** How AI Maestro signs in to a mailbox: a password (no `auth`), or Sign in with Google or Microsoft (phase 2) */
export interface MailboxOAuth { kind: 'oauth'; provider: 'google' | 'microsoft'; clientId: string; tenant?: string }

/** Spam folder (spec 1.5); the gateway's `spam.mode` */
export type SpamMode = 'ignore' | 'count' | 'deliver'

/** "Check this address every" (spec 1.4): the four schedules the writer makes */
export interface CheckSchedule { every: '5m' | '30m'; businessHours: boolean }

/**
 * The cut-over of one address to Live (spec 2.6). `pending`: written, the gateway has not taken it yet;
 * `accepted`: taken; `ending`: going back, `untilUid` set, removed once the cursor passed it.
 */
export interface LiveEntry {
  fromUid: number
  untilUid?: number
  state: 'pending' | 'accepted' | 'ending'
  /** How many UIDNEXT reads this cut-over took (at most 3, spec 2.6 step 4) */
  tries: number
  requestedAt: string
  since?: string
}

export interface FromRule { from: string; agents: string[] }
export interface UrgentRule { from: string; subjectPrefix: string; maxPerHour: number }

export interface EmailAddressSettings {
  /** Lower case */
  address: string
  /** The owner: a bare agent name (spec 3.1) */
  agent: string
  /** "Also send a copy to" (bare names); written as `agents: [owner, ...copies]` */
  copies: string[]
  receive: ReceiveMode
  /** Send On: only after the From test passed (spec 1.3). With gateway G5, the same as sendMode 'live'. */
  send: boolean
  /** Gateway G5 (feature "send-mode"): Trial ('shadow') records what the agent would send and sends nothing */
  sendMode?: SendMode
  /** Other agents that may send as this address; the owner always may */
  sendAgents: string[]
  /** Sender name and the AI signature line (spec 1.4, gateway G13); an empty signature is off */
  fromName: string
  signature: string
  urgent: boolean
  /** Minutes before the watchdog tells `urgentEscalateTo` (spec 1.4) */
  urgentAckMinutes?: number
  urgentEscalateTo?: string[]
  fromRules: FromRule[]
  urgentRules: UrgentRule[]
  schedule: CheckSchedule
  live?: LiveEntry
  /** A plain note for the row, e.g. after a server change sent it back to Trial */
  note?: string
}

export interface MailboxSettings {
  /** Made from the address: desk@acme.example → desk-acme-example */
  name: string
  address: string
  /** The address's domain, lower case */
  domain: string
  username: string
  /** Absent: a password. The refresh token (and a Google client secret) are in the vault, never here. */
  auth?: MailboxOAuth
  imap: { host: string; port: number }
  /** security: the person's choice; left out, 587 is STARTTLS and every other port implicit TLS (gateway G9) */
  smtp: { host: string; port: number; security?: 'tls' | 'starttls' }
  /** Filled by the check (spec 3.1 `authserv_id`) */
  authservId: string
  folder: string
  spam: SpamMode
  /** "All other mail" (spec 1.3) */
  defaultAgent: string
  defaultReceive: ReceiveMode
  defaultLive?: LiveEntry
  addresses: EmailAddressSettings[]
  operatorSenders: string[]
  fullBodySenders: string[]
  alerts: { bounce: string[]; complaint: string[] }
  /** Daily send cap (gateway G14, spec 2.9) */
  maxSendsPerDay: number
  /** Advanced caps (`max_*` of the gateway); unset keeps the gateway's default */
  caps: Partial<Record<'max_fetch_bytes' | 'max_header_bytes' | 'max_attachment_bytes' | 'max_attachments' | 'max_body_chars' | 'max_send_retries', number>>
  connectedAt: string
}

export interface EmailSettings {
  version: 1
  timezone: string
  businessHours: { days: string[]; start: string; end: string } | null
  /** "Pause these agents" */
  hold: string[]
  /** "Who may receive mail from your agents": null is Anyone */
  allowedRecipients: string[] | null
  digest: { at: string; to: string } | null
  sentReport: { day: string; at: string; to: string } | null
  mailboxes: MailboxSettings[]
  /** mailbox name → vault name of its password, or of its OAuth secrets (spec 3.3) */
  vaultNames: Record<string, string>
  /** The installed gateway version, and the one before it (for the rollback of an update) */
  gateway: { version: string | null; previousVersion: string | null }
  /** The gateway's AMP identity on this host (spec 2.5); its API key is in the vault */
  identity: { name: string; address: string; agentId: string; tenant: string } | null
}

/** One line of ~/.aimaestro/email/changes.jsonl (spec 4.1). Never a secret, never mail content. */
export interface EmailChange {
  at: string
  /** The browser's address */
  by: string
  what: string
  before?: unknown
  after?: unknown
}

/** The page's status line of one mailbox (spec 2.7): a plain text plus what the page can offer */
export interface MailboxStatus {
  level: 'ok' | 'warn' | 'error' | 'off'
  text: string
  action?: 'change-password' | 'sign-in-again' | 'restart' | 'start-from-now'
  /** A config-error path, for the control that matches it */
  path?: string
  lastLoginOkAt?: string | null
  pendingUids?: number
  notes: string[]
}

export type GatewayState = 'not-installed' | 'installing' | 'stopped' | 'starting' | 'running' | 'failing'
