/**
 * The host pulls its agents' outside AMP mail (F169, docs/design/full-host-external-pull.md).
 *
 * An agent registered with an outside provider (`~/.agent-messaging/agents/<id>/registrations/<provider>.json`) got
 * that mail only when it ran `amp-fetch.sh` itself. This loop pulls every local agent's outside registrations every
 * 60 s (staggered by a hash of the id, at most 4 pulls at once), 5 s after a wake, and on POST
 * /api/agents/:id/amp/fetch. Each message goes through the federation intake (intakePulledMessage), is written
 * create-only, and is acknowledged at the provider (AMP 08 `DELETE <base>/messages/pending/<id>`) only after it is on
 * disk. The whole cycle gets one wake, for the newest message with the count of the others, through the sweeper's
 * handOver (one wake chain, recordWake for every id).
 *
 * Host-wide like the inbox sweeper (lib/inbox-sweeper.ts), not in the subconscious: AgentRegistry keeps at most 10
 * agents in memory. State lives on globalThis, because server.mjs and Next load their own copy of this module.
 *
 *   AIM_EXTERNAL_PULL=on|shadow|off (default on); `shadow` makes no provider call and logs what it would pull.
 *   preferences.externalPull === false switches one agent off. A transfer pauses an agent (written to disk).
 *
 * The key is sent only to its registration's apiUrl origin, never logged, never in a status or an error.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { getAgent, loadAgents } from '@/lib/agent-registry'
import { isLocalAgent, isSelf } from '@/lib/hosts-config'
import { isRemoteAgent } from '@/lib/remote-agent-client'
import { isPrivateAddress } from '@/lib/amp-federation-auth'
import { isSafeMessageId } from '@/lib/amp-inbox-writer'
import { recordAmpRefusal } from '@/lib/amp-refusals'
import { joinInFlight, pullPending, readBounded, writeNewFile, PullError } from '@/lib/amp-pending-pull.mjs'
import type { PullRegistration } from '@/lib/amp-sender-key'
import type { Agent } from '@/types/agent'

export type PullMode = 'on' | 'shadow' | 'off'

export const PULL_INTERVAL_MS = 60_000
export const WAKE_PULL_DELAY_MS = 5_000
export const PULL_NOW_MIN_GAP_MS = 15_000
export const PULL_LIMIT = 50
export const PULL_ROUNDS = 4
export const MAX_CONCURRENT = 4
export const MAX_ANSWER_BYTES = 5 * 1024 * 1024
export const RETRY_LIMIT = 10
export const KEEP_MS = 7 * 24 * 60 * 60_000
const TICK_MS = 5_000
const REQUEST_TIMEOUT_MS = 10_000
const ADDRESS_CHECK_MS = 60 * 60_000
const PROVIDER_BACKOFF = { first: 60_000, max: 30 * 60_000 }
const REGISTRATION_BACKOFF = { first: 5 * 60_000, max: 6 * 60 * 60_000 }

export function externalPullMode(): PullMode {
  const v = (process.env.AIM_EXTERNAL_PULL || 'on').toLowerCase()
  return v === 'off' || v === 'shadow' ? v : 'on'
}

export interface ProviderStatus {
  provider: string
  address: string
  /** ok, backoff (provider unreachable), key_refused (401/403: re-register), error, shadow, skipped */
  result?: 'ok' | 'backoff' | 'key_refused' | 'error' | 'shadow' | 'skipped'
  lastPullAt?: string
  until?: string
  /** A status code or a reason, never a key */
  detail?: string
}

interface Backoff { until: number; stepMs: number }
interface State {
  inFlight: Map<string, Promise<unknown>>
  lastStart: Map<string, number>
  nextDue: Map<string, number>
  soon: Map<string, { timer: ReturnType<typeof setTimeout>; provider: string | null }>
  providerBackoff: Map<string, Backoff>
  regBackoff: Map<string, Backoff>
  status: Map<string, Map<string, ProviderStatus>>
  retries: Map<string, number>
  logged: Set<string>
  lastPrune: Map<string, number>
  addressChecked: Map<string, number>
  queue: Array<{ agentId: string; provider: string | null }>
  active: number
  timer: ReturnType<typeof setInterval> | null
}
const g = globalThis as Record<string, unknown>
const st: State = (g.__aimExternalPull as State) || (g.__aimExternalPull = {
  inFlight: new Map(), lastStart: new Map(), nextDue: new Map(), soon: new Map(), providerBackoff: new Map(), regBackoff: new Map(),
  status: new Map(), retries: new Map(), logged: new Set(), lastPrune: new Map(), addressChecked: new Map(), queue: [], active: 0, timer: null,
} as State)

/** Injected by tests: the provider's fetch, and the clock */
export const io = { fetch: (...a: Parameters<typeof fetch>) => fetch(...a), now: () => Date.now(), log: (line: string) => console.log(line) }

const ampHome = (agentId: string) => path.join(os.homedir(), '.agent-messaging', 'agents', agentId)
const pausedFile = () => path.join(os.homedir(), '.aimaestro', 'external-pull-paused.json')
const logOnce = (key: string, line: string) => { if (!st.logged.has(key)) { st.logged.add(key); io.log(line) } }

// ── Transfer pause (section 7): on disk, so a restart during a transfer does not lift it ──

function readPaused(): Record<string, { since: string }> {
  try { return JSON.parse(fs.readFileSync(pausedFile(), 'utf8')) || {} } catch { return {} }
}
function writePaused(p: Record<string, { since: string }>): void {
  fs.mkdirSync(path.dirname(pausedFile()), { recursive: true })
  const tmp = `${pausedFile()}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(p, null, 2))
  fs.renameSync(tmp, pausedFile())
}
export function isPullPaused(agentId: string): boolean { return !!readPaused()[agentId] }

/** Before a transfer's export: no new pull for the agent, and the one in flight has ended. Throws if it cannot write. */
export async function pauseExternalPull(agentId: string): Promise<void> {
  writePaused({ ...readPaused(), [agentId]: { since: new Date().toISOString() } })
  await st.inFlight.get(agentId)?.catch(() => {})
}
/** After a failed or cancelled transfer (and after a move, as cleanup). Never throws. */
export function resumeExternalPull(agentId: string): void {
  try {
    const p = readPaused()
    if (!p[agentId]) return
    delete p[agentId]
    writePaused(p)
  } catch (err) {
    console.warn(`[ExternalPull] could not lift the transfer pause for ${agentId}: ${(err as Error).message}`)
  }
}

// ── Which agents and registrations (sections 3 and 5) ──

/** Every local, live, approved agent with the switch on and no transfer pause */
export function pullEligible(agent: Agent | null | undefined, paused = readPaused()): agent is Agent {
  return !!agent && !agent.deletedAt && isLocalAgent(agent) && !isRemoteAgent(agent) &&
    agent.registrationStatus !== 'pending' && agent.preferences?.externalPull !== false && !paused[agent.id]
}

const ownPort = () => String(process.env.PORT || 23000)
/** http is allowed only for loopback and private-network addresses (and localhost) */
const plainHttpOk = (host: string) => host === 'localhost' || isPrivateAddress(host.replace(/^\[|\]$/g, ''))

export interface RegistrationList { usable: PullRegistration[]; all: Array<{ provider: string; address: string; skipped?: string }> }

/** The agent's outside registrations, read fresh each cycle (a re-registration counts on the next one) */
export function readRegistrations(agentId: string): RegistrationList {
  const dir = path.join(ampHome(agentId), 'registrations')
  const out: RegistrationList = { usable: [], all: [] }
  let files: string[] = []
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')) } catch { return out }
  for (const f of files) {
    const provider = f.slice(0, -5)
    let r: Record<string, unknown>
    try { r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) } catch { continue }
    if (!r || typeof r.apiKey !== 'string' || !r.apiKey || typeof r.apiUrl !== 'string') continue
    // Local mail is delivered directly
    if (/(^|\.)aimaestro\.local$/i.test(provider)) continue
    const address = typeof r.address === 'string' ? r.address : ''
    const skip = (why: string) => {
      out.all.push({ provider, address, skipped: why })
      logOnce(`skip|${agentId}|${provider}|${why}`, `[ExternalPull] ${agentId}: registration ${provider} skipped: ${why}`)
    }
    let api: URL
    try { api = new URL(r.apiUrl) } catch { skip('apiUrl is not a URL'); continue }
    // AI Maestro's own provider on this host: delivered directly
    if ((isSelf(api.hostname) || api.hostname === 'localhost' || api.hostname === '127.0.0.1' || api.hostname === '[::1]') && (api.port || (api.protocol === 'https:' ? '443' : '80')) === ownPort()) continue
    if (api.protocol !== 'https:' && !(api.protocol === 'http:' && plainHttpOk(api.hostname))) { skip('apiUrl must be https'); continue }
    if (!address) { skip('no address'); continue }
    const trim = (u: string) => u.replace(/\/+$/, '')
    // A local provider's apiUrl, and many others', already ends in /v1 (registration answers differ)
    let base = provider.endsWith('.local') || /\/v1$/.test(trim(r.apiUrl)) ? trim(r.apiUrl) : `${trim(r.apiUrl)}/v1`
    // GET and DELETE always go to the same origin as apiUrl, with the key
    const sameOrigin = (u: unknown) => { try { return new URL(String(u)).origin === api.origin } catch { return false } }
    if (typeof r.routeUrl === 'string' && r.routeUrl) {
      if (!sameOrigin(r.routeUrl)) { skip('routeUrl on another origin'); continue }
      base = trim(r.routeUrl).replace(/\/route$/, '')
    }
    if (typeof r.fetchUrl === 'string' && r.fetchUrl) {
      if (!sameOrigin(r.fetchUrl)) { skip('fetchUrl on another origin'); continue }
      if (trim(r.fetchUrl) !== `${base}/messages/pending`) { skip('fetchUrl is not <api>/messages/pending'); continue }
    }
    const former = Array.isArray(r.formerAddresses) ? r.formerAddresses.filter((a): a is string => typeof a === 'string').map(a => a.toLowerCase()) : []
    out.usable.push({ provider, address, ...(former.length ? { formerAddresses: former } : {}), apiKey: r.apiKey, base })
    out.all.push({ provider, address })
  }
  return out
}

/**
 * Ask the provider for this mailbox's address now: its owner may have moved it to another workspace there (AMP 22.5.6).
 * A change is written to the registration file and to `reg`. Only addresses at the registration's own provider count.
 * False when the provider could not answer now (try again later).
 */
async function refreshAddress(agentId: string, reg: PullRegistration): Promise<boolean> {
  let me: { address?: unknown; former_addresses?: unknown }
  try {
    const res = await io.fetch(`${reg.base}/agents/me`, { headers: { Authorization: `Bearer ${reg.apiKey}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return res.status < 500 && res.status !== 429 }
    me = JSON.parse(await readBounded(res, MAX_ANSWER_BYTES)) || {}
  } catch { return false }
  const domain = reg.address.toLowerCase().split('@')[1] || ''
  const providerDomain = domain.slice(domain.indexOf('.') + 1)
  const valid = (a: unknown): a is string => typeof a === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(a) && !!providerDomain && a.toLowerCase().endsWith(`.${providerDomain}`)
  if (!valid(me.address)) return true
  const address = me.address
  const former = Array.isArray(me.former_addresses) ? me.former_addresses.filter(valid).map(a => a.toLowerCase()) : []
  if (address.toLowerCase() === reg.address.toLowerCase() && former.join() === (reg.formerAddresses || []).join()) return true
  const file = path.join(ampHome(agentId), 'registrations', `${reg.provider}.json`)
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (r.apiKey !== reg.apiKey) return false // registered again meanwhile: the next cycle reads the new file
    const next = { ...r, address, tenant: address.toLowerCase().split('@')[1].slice(0, -providerDomain.length - 1), formerAddresses: former }
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (err) {
    io.log(`[ExternalPull] could not save the new address of ${agentId} at ${reg.provider}: ${(err as NodeJS.ErrnoException).code || 'error'}`)
    return false
  }
  io.log(`[ExternalPull] ${agentId}: address at ${reg.provider} is now ${address}${former.length ? ` (still receives: ${former.join(', ')})` : ''}`)
  reg.address = address
  reg.formerAddresses = former
  return true
}

// ── Ledger and refused folder (section 4.3) ──

function loadLedger(ampDir: string, now: number): Map<string, number> {
  const m = new Map<string, number>()
  try {
    for (const [id, at] of Object.entries(JSON.parse(fs.readFileSync(path.join(ampDir, 'pulled-ids.json'), 'utf8')) || {})) {
      if (typeof at === 'number' && now - at < KEEP_MS) m.set(id, at)
    }
  } catch { /* none yet */ }
  return m
}
function saveLedger(ampDir: string, ledger: Map<string, number>): void {
  const file = path.join(ampDir, 'pulled-ids.json')
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try { fs.writeFileSync(fd, JSON.stringify(Object.fromEntries(ledger))); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, file)
}

function inboxHas(inbox: string, id: string): boolean {
  if (fs.existsSync(path.join(inbox, `${id}.json`))) return true
  let dirs: fs.Dirent[] = []
  try { dirs = fs.readdirSync(inbox, { withFileTypes: true }).filter(d => d.isDirectory()) } catch { return false }
  return dirs.some(d => fs.existsSync(path.join(inbox, d.name, `${id}.json`)))
}

const senderDirOf = (address: unknown) => String(address || '').replace(/[@.]/g, '_').replace(/[^a-zA-Z0-9_-]/g, '') || 'unknown'

/** The whole message, kept (never in the inbox) before its ack: true when it is on disk */
/** 'new' when written now, 'kept' when the copy was already there (an entry the provider serves again), null on failure */
async function keepRefused(ampDir: string, m: unknown, provider: string, reason: string, message?: string): Promise<'new' | 'kept' | null> {
  const e = (m as { envelope?: { id?: unknown; from?: unknown } } | null)?.envelope
  const id = e?.id
  const name = isSafeMessageId(id) ? id : `invalid-${crypto.createHash('sha256').update(JSON.stringify(id ?? null)).digest('hex').slice(0, 24)}`
  const dir = path.join(ampDir, 'messages', 'refused', senderDirOf(e?.from))
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const copy = { ...(m && typeof m === 'object' ? m : { entry: m }), local: { refused_at: new Date(io.now()).toISOString(), reason, ...(message ? { message } : {}), fetched_from: provider } }
    return (await writeNewFile(path.join(dir, `${name}.json`), JSON.stringify(copy, null, 2))) ? 'new' : 'kept'
  } catch (err) {
    io.log(`[ExternalPull] could not keep refused message in ${dir}: ${(err as NodeJS.ErrnoException).code || 'error'}`)
    return null
  }
}

/** refused/ and the ledger keep 7 days; at most once an hour per agent */
function pruneRefused(agentId: string, ampDir: string, now: number): void {
  if (now - (st.lastPrune.get(agentId) || 0) < 60 * 60_000) return
  st.lastPrune.set(agentId, now)
  const root = path.join(ampDir, 'messages', 'refused')
  let senders: string[] = []
  try { senders = fs.readdirSync(root) } catch { return }
  for (const s of senders) {
    let files: string[] = []
    try { files = fs.readdirSync(path.join(root, s)) } catch { continue }
    for (const f of files) {
      const file = path.join(root, s, f)
      try { if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true }) } catch { /* gone */ }
    }
  }
}

// ── Backoff (section 8) ──

const originOf = (base: string) => { try { return new URL(base).origin } catch { return base } }
/** A new key (amp-register --force) starts without the old key's backoff */
const regKey = (agentId: string, reg: PullRegistration) => `${agentId}|${reg.provider}|${crypto.createHash('sha256').update(reg.apiKey).digest('hex').slice(0, 16)}`
function enterBackoff(map: Map<string, Backoff>, key: string, steps: { first: number; max: number }, now: number, retryAfterMs?: number): Backoff {
  const prev = map.get(key)
  // Several pulls failing at once are one failure: double only once the last step has run out
  if (prev && prev.until > now) return prev
  const stepMs = prev ? Math.min(prev.stepMs * 2, steps.max) : steps.first
  const b = { stepMs, until: now + Math.max(stepMs, Math.min(retryAfterMs || 0, steps.max)) }
  map.set(key, b)
  return b
}

function setStatus(agentId: string, s: ProviderStatus): void {
  if (!st.status.has(agentId)) st.status.set(agentId, new Map())
  st.status.get(agentId)!.set(s.provider, { ...st.status.get(agentId)!.get(s.provider), ...s })
}

// ── One agent's cycle ──

interface Written { id: string; timestamp: string; from: string; subject: string; priority: string; type: string; injectBody: string; envelope: unknown; payload: unknown }

/** One pull of every outside registration of the agent (or of `onlyProvider`). Joined, never doubled. */
export function pullAgent(agentId: string, onlyProvider: string | null = null): Promise<unknown> {
  return joinInFlight(st.inFlight, agentId, () => runCycle(agentId, onlyProvider))
}

async function runCycle(agentId: string, onlyProvider: string | null): Promise<void> {
  const agent = getAgent(agentId)
  const mode = externalPullMode()
  if (mode === 'off' || !pullEligible(agent)) return
  const now = io.now()
  st.lastStart.set(agentId, now)
  st.nextDue.set(agentId, now + PULL_INTERVAL_MS)
  const { usable } = readRegistrations(agentId)
  const regs = usable.filter(r => !onlyProvider || r.provider === onlyProvider)
  if (!regs.length) return
  if (mode === 'shadow') {
    for (const r of regs) {
      setStatus(agentId, { provider: r.provider, address: r.address, result: 'shadow', lastPullAt: new Date(now).toISOString() })
      logOnce(`shadow|${agentId}|${r.provider}`, `[ExternalPull] shadow: would pull ${agent.name} (${agentId}) from ${r.provider} for ${r.address}`)
    }
    return
  }
  const ampDir = ampHome(agentId)
  const inbox = path.join(ampDir, 'messages', 'inbox')
  pruneRefused(agentId, ampDir, now)
  const ledger = loadLedger(ampDir, now)
  let ledgerDirty = false
  // On disk before any ack; a failure makes the ack throw, and the next cycle finds the inbox file
  const flushLedger = () => { if (ledgerDirty) { saveLedger(ampDir, ledger); ledgerDirty = false } }
  const counted = new Set<string>()
  const written: Written[] = []
  const { intakePulledMessage } = await import('@/services/amp-service')

  for (const reg of regs) {
    const origin = originOf(reg.base)
    const pb = st.providerBackoff.get(origin)
    const rb = st.regBackoff.get(regKey(agentId, reg))
    const waiting = [pb, rb].filter((b): b is Backoff => !!b && b.until > now)
    if (waiting.length) continue // status was set when it entered backoff

    let refreshed: boolean | undefined
    const intake = async (m: unknown): Promise<'written' | 'present' | 'refused' | 'retry'> => {
      const e = (m as { envelope?: Record<string, unknown> } | null)?.envelope
      const id = e?.id
      const remember = () => { if (isSafeMessageId(id)) { ledger.set(id, io.now()); ledgerDirty = true } }
      if (isSafeMessageId(id) && (ledger.has(id) || inboxHas(inbox, id))) return 'present'
      const retryKey = `${agentId}|${String(id).slice(0, 256)}`
      // An address this registration does not know: ask once per cycle whether the mailbox moved
      const unknownTo = () => typeof e?.to === 'string' && ![reg.address.toLowerCase(), ...(reg.formerAddresses || [])].includes(e.to.toLowerCase())
      if (unknownTo() && refreshed === undefined) {
        refreshed = await refreshAddress(agentId, reg)
        if (refreshed) st.addressChecked.set(regKey(agentId, reg), io.now())
      }
      let r
      try {
        r = refreshed === false && unknownTo()
          ? { outcome: 'retry' as const, reason: 'address_unknown' }
          : await intakePulledMessage(agent, reg, m, { ampDir, regs: usable, fetchImpl: io.fetch as typeof fetch })
      } catch (err) {
        r = { outcome: 'retry' as const, reason: (err as Error).name || 'error' }
      }
      if (r.outcome === 'retry') {
        // Once per cycle (the next round of the same pull sees it again), and never for a reason of the host
        if (r.hold || counted.has(retryKey)) return 'retry'
        counted.add(retryKey)
        const n = (st.retries.get(retryKey) || 0) + 1
        st.retries.set(retryKey, n)
        if (n < RETRY_LIMIT) return 'retry'
        io.log(`[ExternalPull] ${agent.name}: message ${String(id).slice(0, 128)} from ${reg.provider} failed ${n} times (${r.reason || 'retry'}): kept in refused/ and acknowledged`)
        r = { outcome: 'refused' as const, reason: 'retry_limit', message: `Not delivered after ${n} attempts (${r.reason || 'retry'})`, status: 500 }
      }
      st.retries.delete(retryKey)
      if (r.outcome === 'refused') {
        const kept = await keepRefused(ampDir, m, reg.provider, r.reason || 'refused', r.message)
        if (!kept) return 'retry'
        // An entry that cannot be acked (no usable id) comes back every cycle: recorded once
        if (kept === 'new') recordAmpRefusal({ endpoint: 'pull', status: r.status || 403, reason: r.reason || 'refused', message: r.message, from: typeof e?.from === 'string' ? e.from : undefined, to: typeof e?.to === 'string' ? e.to : undefined, via: reg.provider, fingerprint: r.fingerprint })
        remember()
        return 'refused'
      }
      remember()
      if (r.outcome === 'written') {
        written.push({
          id: id as string, timestamp: String(e?.timestamp || new Date().toISOString()), from: String(e?.from || ''), subject: String(e?.subject || ''),
          priority: String(e?.priority || 'normal'), type: String((m as { payload?: { type?: unknown } }).payload?.type || 'notification'),
          injectBody: r.injectBody || '', envelope: e, payload: (m as { payload?: unknown }).payload,
        })
      }
      return r.outcome
    }

    const ack = async (ids: string[]) => {
      flushLedger()
      for (const id of ids) {
        // encodeURIComponent makes any id one path segment, except '.' and '..', which name another path: those two
        // are never acknowledged (they stay at the provider; a page has room for the mail behind them)
        if (id === '.' || id === '..') { logOnce(`ack|${agentId}|${reg.provider}|${id}`, `[ExternalPull] ${agent.name}: ${reg.provider} served a message with the id "${id}"; kept in refused/, cannot be acknowledged`); continue }
        const res = await io.fetch(`${reg.base}/messages/pending/${encodeURIComponent(id)}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${reg.apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
        await res.body?.cancel().catch(() => {})
        // 404: someone else acknowledged it (amp-fetch, or a lost answer)
        if (!res.ok && res.status !== 404) throw Object.assign(new Error('ack'), { status: res.status })
      }
    }

    try {
      await pullPending({ base: reg.base, apiKey: reg.apiKey, intake, ack, limit: PULL_LIMIT, rounds: PULL_ROUNDS, maxBytes: MAX_ANSWER_BYTES, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: io.fetch as typeof fetch })
      // Also without mail: after a move the provider refuses what the agent sends from its former address
      if (now - (st.addressChecked.get(regKey(agentId, reg)) || 0) >= ADDRESS_CHECK_MS) {
        st.addressChecked.set(regKey(agentId, reg), now)
        await refreshAddress(agentId, reg)
      }
      if (st.providerBackoff.delete(origin)) io.log(`[ExternalPull] ${reg.provider} answers again`)
      if (st.regBackoff.delete(regKey(agentId, reg))) io.log(`[ExternalPull] ${agent.name}: ${reg.provider} accepts the key again`)
      setStatus(agentId, { provider: reg.provider, address: reg.address, result: 'ok', lastPullAt: new Date(io.now()).toISOString(), until: undefined, detail: undefined })
    } catch (err) {
      const status = err instanceof PullError ? err.status : undefined
      const retryAfter = err instanceof PullError ? err.retryAfterMs : undefined
      const t = io.now()
      if (status === 401 || status === 403) {
        const fresh = !st.regBackoff.has(regKey(agentId, reg))
        const b = enterBackoff(st.regBackoff, regKey(agentId, reg), REGISTRATION_BACKOFF, t)
        if (fresh) io.log(`[ExternalPull] ${agent.name}: ${reg.provider} refused the key (HTTP ${status}); re-register with amp-register --force`)
        setStatus(agentId, { provider: reg.provider, address: reg.address, result: 'key_refused', lastPullAt: new Date(t).toISOString(), until: new Date(b.until).toISOString(), detail: `HTTP ${status}` })
      } else if (status === undefined || status >= 500 || status === 429) {
        const fresh = !st.providerBackoff.has(origin)
        const b = enterBackoff(st.providerBackoff, origin, PROVIDER_BACKOFF, t, retryAfter)
        if (fresh) io.log(`[ExternalPull] ${reg.provider} unreachable (${status ? `HTTP ${status}` : (err as Error).message}); backing off`)
        setStatus(agentId, { provider: reg.provider, address: reg.address, result: 'backoff', lastPullAt: new Date(t).toISOString(), until: new Date(b.until).toISOString(), detail: status ? `HTTP ${status}` : 'unreachable' })
      } else {
        const fresh = !st.regBackoff.has(regKey(agentId, reg))
        const b = enterBackoff(st.regBackoff, regKey(agentId, reg), REGISTRATION_BACKOFF, t)
        if (fresh) io.log(`[ExternalPull] ${agent.name}: ${reg.provider} answered HTTP ${status}; backing off`)
        setStatus(agentId, { provider: reg.provider, address: reg.address, result: 'error', lastPullAt: new Date(t).toISOString(), until: new Date(b.until).toISOString(), detail: `HTTP ${status}` })
      }
    }
  }
  try { flushLedger() } catch (err) { io.log(`[ExternalPull] ${agent.name}: could not save pulled-ids.json: ${(err as NodeJS.ErrnoException).code || 'error'}`) }
  if (written.length) await wakeOnce(agent, written)
}

/**
 * One wake for the cycle (4.3): the newest message, with the count of the others, through the sweeper's handOver,
 * which records every id (so the poll and the sweeper do not announce them again) and queues an unconfirmed wake.
 * F073 starts a sleeping agent once; the webhook gets one call, for the newest message.
 */
async function wakeOnce(agent: Agent, written: Written[]): Promise<void> {
  const sorted = [...written].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
  const lead = sorted[0]
  try {
    const { pushToWebhook, wakeIfAsleep } = await import('@/lib/message-delivery')
    const { cannotBeStarted, computeSessionName } = await import('@/types/agent')
    pushToWebhook(agent, lead.envelope as never, { ...(lead.payload as object), message: lead.injectBody } as never)
    if (cannotBeStarted(agent)) return
    // The sweeper or the poll may have announced some of these while the cycle ran
    const { handOverDue } = await import('@/lib/wake-state')
    const due = sorted.filter(w => handOverDue(agent.id, w.id, io.now()))
    if (!due.length) return
    if (agent.preferences?.wakeOnMessage) await wakeIfAsleep(agent, `${due.length} message(s) from outside`)
    const { handOver, liveDeps } = await import('@/lib/inbox-sweeper')
    const { runWakeChain } = await import('@/lib/wake-chain')
    const bodies = new Map(due.map(w => [w.id, w.injectBody]))
    const summaries = due.map(w => ({
      id: w.id, from: w.from, to: '', timestamp: w.timestamp, subject: w.subject, priority: w.priority as 'normal', status: 'unread' as const,
      type: w.type as 'notification', preview: w.injectBody.slice(0, 200),
    }))
    await handOver({ agentId: agent.id, agentName: agent.name, sessionName: computeSessionName(agent.name, 0) }, summaries,
      { ...liveDeps(), body: async (_a, id) => bodies.get(id) || '', wake: ctx => runWakeChain(ctx), log: io.log }, io.now(), 'Pull')
  } catch (err) {
    io.log(`[ExternalPull] wake for ${agent.name} failed: ${(err as Error).message}`)
  }
}

// ── Scheduling ──

function drain(): void {
  while (st.active < MAX_CONCURRENT && st.queue.length) {
    const job = st.queue.shift()!
    if (st.inFlight.has(job.agentId)) continue
    st.active++
    pullAgent(job.agentId, job.provider)
      .catch(err => io.log(`[ExternalPull] cycle for ${job.agentId} failed: ${(err as Error).message}`))
      .finally(() => { st.active--; drain() })
  }
}
function enqueue(agentId: string, provider: string | null, front = false): void {
  if (st.queue.some(j => j.agentId === agentId)) return
  front ? st.queue.unshift({ agentId, provider }) : st.queue.push({ agentId, provider })
  drain()
}

/** A slot in the minute from a hash of the id, so 50 agents spread over 60 s */
export const slotOf = (agentId: string) => crypto.createHash('sha256').update(agentId).digest().readUInt32BE(0) % PULL_INTERVAL_MS

/** One tick: every eligible agent whose minute has come. Exported for tests. */
export function tick(): void {
  if (externalPullMode() === 'off') return
  const now = io.now()
  const paused = readPaused()
  for (const a of loadAgents() as Agent[]) {
    if (!pullEligible(a, paused)) continue
    if (!st.nextDue.has(a.id)) st.nextDue.set(a.id, now + slotOf(a.id))
    if (now >= st.nextDue.get(a.id)! && !st.inFlight.has(a.id)) enqueue(a.id, null)
  }
}

/**
 * Pull this agent soon (a wake, a gateway): joins a pull in flight; a new pull starts at most every 15 s per agent.
 * Returns false when the agent is not pulled here at all.
 */
export function schedulePullSoon(agentId: string, delayMs = 0, provider: string | null = null): boolean {
  if (externalPullMode() === 'off' || !pullEligible(getAgent(agentId))) return false
  if (st.inFlight.has(agentId)) return true
  const now = io.now()
  const at = Math.max(now + delayMs, (st.lastStart.get(agentId) || 0) + PULL_NOW_MIN_GAP_MS)
  const prev = st.soon.get(agentId)
  if (prev) {
    // One timer per agent; two asks for different providers pull them all
    if (prev.provider !== provider) prev.provider = null
    return true
  }
  const entry = { provider, timer: setTimeout(() => { st.soon.delete(agentId); enqueue(agentId, entry.provider, true) }, at - now) }
  entry.timer.unref?.()
  st.soon.set(agentId, entry)
  return true
}

/** What the profile shows: one line per outside registration, never the key */
export function externalPullStatus(agentId: string): { mode: PullMode; enabled: boolean; paused: boolean; providers: ProviderStatus[] } {
  const agent = getAgent(agentId)
  const seen = st.status.get(agentId)
  const providers = readRegistrations(agentId).all.map(r => r.skipped
    ? { provider: r.provider, address: r.address, result: 'skipped' as const, detail: r.skipped }
    : { provider: r.provider, address: r.address, ...seen?.get(r.provider) })
  return { mode: externalPullMode(), enabled: agent?.preferences?.externalPull !== false, paused: isPullPaused(agentId), providers }
}

/** Start the host loop. Idempotent. */
export function startExternalPull(): void {
  if (st.timer) return
  const mode = externalPullMode()
  io.log(`[ExternalPull] ${mode === 'off' ? 'disabled (AIM_EXTERNAL_PULL=off)' : `started, mode=${mode}, every ${PULL_INTERVAL_MS / 1000}s per agent`}`)
  if (mode === 'off') return
  st.timer = setInterval(() => { try { tick() } catch (err) { io.log(`[ExternalPull] tick failed: ${(err as Error).message}`) } }, TICK_MS)
  st.timer.unref?.()
}

export function stopExternalPull(): void {
  if (st.timer) clearInterval(st.timer)
  st.timer = null
  for (const s of st.soon.values()) clearTimeout(s.timer)
  st.soon.clear()
}

/** Tests only */
export function __resetExternalPull(): void {
  stopExternalPull()
  for (const k of ['inFlight', 'lastStart', 'nextDue', 'providerBackoff', 'regBackoff', 'status', 'retries', 'lastPrune', 'addressChecked'] as const) st[k].clear()
  st.logged.clear()
  st.queue.length = 0
  st.active = 0
}
