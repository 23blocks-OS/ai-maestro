/**
 * Push to a person's phone through Expo's push service.
 *
 * AI Maestro runs no server of its own for this: the host sends one HTTPS POST to Expo with the
 * phone's token, and Expo delivers through Apple/Google with the app owner's key, which never
 * sits on a host. A host without internet sends nothing and says so in the log; the app keeps
 * working as before.
 *
 * What is sent is deliberately thin: the agent's name and a fixed sentence. Never command text,
 * file paths, message bodies or card text. The app opens the right screen from `data`.
 *
 * Each phone gets its own language (PersonDevice.language, docs/SPEC-LANGUAGES.md).
 */

import { loadDevices, clearPushToken, clearRing } from '@/lib/person-devices-registry'
import { getAgent, getAgentBySession } from '@/lib/agent-registry'
import { getSelfHostId } from '@/lib/hosts-config'
import { getPerson } from '@/lib/people-registry'
import { ENGLISH, FINISHED, LANGUAGES, makeT, msg, pickLanguage, type T } from '@/lib/i18n/languages'
import { USAGE_ALERT_PERCENT } from '@/lib/status-format'
import type { PersonDevice, PushType } from '@/types/person-device'

const SEND_URL = 'https://exp.host/--/api/v2/push/send'
const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts'
const BATCH = 100 // Expo's limit per request
const TIMEOUT_MS = 10_000
const RECEIPT_DELAY_MS = 15 * 60_000 // Expo asks for receipts no sooner than this
/** One push per agent per type in this window, so a flapping agent does not buzz the phone */
export const COOLDOWN_MS = 60_000
/** One ring per callee in this window, so a loop of call starts does not ring the phone non-stop */
export const CALL_COOLDOWN_MS = 15_000
const RECEIPTS_BATCH = 1_000 // Expo's limit per receipts request

interface PendingReceipt { id: string; deviceId: string; token: string }
const g = globalThis as unknown as {
  _pushLastSent?: Map<string, number>
  _pushOfflineLogged?: boolean
  _pushReceipts?: { pending: PendingReceipt[]; timer: ReturnType<typeof setTimeout> | null }
}
const lastSent = (g._pushLastSent ||= new Map<string, number>())
const receipts = (g._pushReceipts ||= { pending: [], timer: null })

/** True (and records the send) when `key` has not been sent within `windowMs`. Old keys are dropped. */
function claimSlot(key: string, windowMs: number, now = Date.now()): boolean {
  for (const [k, at] of lastSent) if (now - at >= Math.max(COOLDOWN_MS, CALL_COOLDOWN_MS)) lastSent.delete(k)
  if (now - (lastSent.get(key) ?? -Infinity) < windowMs) return false
  lastSent.set(key, now)
  return true
}

interface ExpoMessage {
  to: string
  /** Absent on a data-only push (F033 expo-data): the app posts its own notification */
  title?: string
  body?: string
  data: { type: PushType; agentId?: string; callId?: string; callerAgentId?: string; from?: string; video?: boolean; expiresAt?: string; hostId: string; personId?: string; messageId?: string; agentAddress?: string; requestId?: string }
  channelId?: string
  /** Seconds Expo keeps trying to deliver; a call that has stopped ringing is not worth delivering */
  ttl?: number
  priority: 'high'
  sound?: 'default'
  interruptionLevel?: 'time-sensitive'
}

interface Ticket { status: 'ok' | 'error'; id?: string; details?: { error?: string } }

async function post(url: string, body: unknown): Promise<{ data?: unknown } | null> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) { console.log(`[Push] Expo answered ${res.status}; nothing sent`); return null }
    g._pushOfflineLogged = false // reachable again: log the next outage too
    return await res.json()
  } catch (error) {
    // No internet, DNS, timeout: skip quietly (one line, once), the app keeps working without push
    if (!g._pushOfflineLogged) { g._pushOfflineLogged = true; console.log(`[Push] Expo unreachable (${(error as Error).message}); push skipped`) }
    return null
  }
}

const dead = (t: Ticket) => t.status === 'error' && t.details?.error === 'DeviceNotRegistered'

/**
 * Receipts report failures that tickets cannot (the token was fine when Expo took it, then
 * Apple/Google refused). One queue and one timer for every send, flushed in batches.
 */
function checkReceiptsLater(ids: PendingReceipt[]) {
  if (!ids.length) return
  receipts.pending.push(...ids)
  if (receipts.timer) return
  receipts.timer = setTimeout(async () => {
    receipts.timer = null
    const due = receipts.pending.splice(0)
    for (let i = 0; i < due.length; i += RECEIPTS_BATCH) {
      const chunk = due.slice(i, i + RECEIPTS_BATCH)
      const res = await post(RECEIPTS_URL, { ids: chunk.map(r => r.id) })
      const got = (res?.data || {}) as Record<string, Ticket>
      for (const r of chunk) if (got[r.id] && dead(got[r.id])) clearPushToken(r.deviceId, r.token)
    }
  }, RECEIPT_DELAY_MS)
  receipts.timer.unref()
}

/** The texts in a phone's language; English when it has none, or when the language is not finished */
export async function pushT(language?: string): Promise<T> {
  const lang = pickLanguage(null, language ? [language] : [], [], FINISHED)
  if (lang === 'en') return ENGLISH
  try { return makeT(lang, (await LANGUAGES[lang].load()).default) } catch { return ENGLISH }
}

/** Send one message per device to Expo, drop dead tokens. No retries. */
async function deliver(targets: PersonDevice[], make: (to: string, t: T) => ExpoMessage): Promise<void> {
  for (let i = 0; i < targets.length; i += BATCH) {
    const chunk = targets.slice(i, i + BATCH)
    const res = await post(SEND_URL, await Promise.all(chunk.map(async d => make(d.pushToken!, await pushT(d.language)))))
    const tickets = Array.isArray(res?.data) ? (res!.data as Ticket[]) : []
    const pending: PendingReceipt[] = []
    tickets.forEach((t, n) => {
      // Clear only the token we sent to: the app may have registered a new one meanwhile
      if (dead(t)) clearPushToken(chunk[n].deviceId, chunk[n].pushToken!)
      else if (t.status === 'ok' && t.id) pending.push({ id: t.id, deviceId: chunk[n].deviceId, token: chunk[n].pushToken! })
    })
    checkReceiptsLater(pending)
  }
}

/** An agent started waiting on a person. Notifies every paired device that opted in to `needs_you`. */
export async function pushNeedsYou(agentId?: string, sessionName?: string): Promise<void> {
  // The cooldown first: it is in memory, the registry and device list are files
  if (!claimSlot(`needs_you:${agentId || sessionName}`, COOLDOWN_MS)) return
  // The app opens exactly data.agentId, so a push with no agent behind it is not sent
  const agent = agentId ? getAgent(agentId) : sessionName ? getAgentBySession(sessionName) : null
  if (!agent) return
  const targets = loadDevices().filter(d => d.pushToken && d.pushTypes?.includes('needs_you'))
  if (!targets.length) return
  const name = agentHeading(agent) || sessionName
  const hostId = getSelfHostId()
  await deliver(targets, (to, t) => ({
    to,
    title: t('{name} needs you', { name: name || t('An agent') }),
    body: t('Open AI Maestro to respond.'),
    data: { type: 'needs_you', agentId: agent.id, hostId },
    channelId: 'needs_you',
    priority: 'high',
    sound: 'default',
    interruptionLevel: 'time-sensitive',
  }))
}

/**
 * An agent is stuck (F013, lib/stall-alarm.ts): it waited for a person, or showed no progress, for `minutes`. The
 * stall alarm decides when to send (once, then with a backoff); this only sends, on the needs_you channel.
 */
export async function pushStall(agentId: string, kind: 'needs-you' | 'working', minutes: number): Promise<void> {
  const agent = getAgent(agentId)
  if (!agent) return
  const targets = loadDevices().filter(d => d.pushToken && d.pushTypes?.includes('needs_you'))
  if (!targets.length) return
  const name = agentHeading(agent) || agent.name
  const hostId = getSelfHostId()
  await deliver(targets, (to, t) => ({
    to,
    title: kind === 'needs-you'
      ? t('{name} has waited for you for {n} min', { name: name || t('An agent'), n: minutes })
      : t('{name} has shown no progress for {n} min', { name: name || t('An agent'), n: minutes }),
    body: kind === 'needs-you' ? t('Open AI Maestro to respond.') : t('Open AI Maestro to check on it.'),
    data: { type: 'needs_you', agentId: agent.id, hostId },
    channelId: 'needs_you',
    priority: 'high',
    sound: 'default',
    interruptionLevel: 'time-sensitive',
  }))
}

// shortcut: in memory, so a server restart can repeat one alert per account and window; persist it if that annoys
const usageAlerted = new Map<string, number>()

/**
 * An agent's account is near its weekly limit. One push per account per weekly window (agents on one
 * account share it), on the needs_you channel: the tap opens the agent, where its model or account changes.
 */
export async function pushUsageLimit(agentId: string, week: { percent: number; resetsAt: number }, now = Date.now()): Promise<void> {
  if (!(week.percent >= USAGE_ALERT_PERCENT) || !(week.resetsAt > now)) return
  const agent = getAgent(agentId)
  if (!agent) return
  const c = agent.credential
  // Agents on one account share the alert: the vault name or config dir names it, else this host's own login
  const account = c?.secret || c?.dir || c?.account || `${c?.kind || 'host-login'}@${getSelfHostId()}`
  if (usageAlerted.get(account) === week.resetsAt) return
  usageAlerted.set(account, week.resetsAt)
  for (const [k, r] of usageAlerted) if (r <= now) usageAlerted.delete(k)
  const targets = loadDevices().filter(d => d.pushToken && d.pushTypes?.includes('needs_you'))
  if (!targets.length) return
  const name = agentHeading(agent) || agent.name
  const hostId = getSelfHostId()
  await deliver(targets, (to, t) => ({
    to,
    title: t('{name}: weekly limit at {n}%', { name: name || t('An agent'), n: Math.floor(week.percent) }),
    body: t('Resets {date}. Switch its model or account before it stops.', { date: new Date(week.resetsAt).toLocaleString(t.locale()) }),
    data: { type: 'needs_you', agentId: agent.id, hostId },
    channelId: 'needs_you',
    priority: 'high',
    sound: 'default',
  }))
}

/**
 * A message landed in a person's mailbox: notify their devices paired here that opted in to `message`.
 * Never the subject or body; the app fetches the message by id.
 */
export async function pushMessage(m: { personId: string; messageId: string; agentAddress: string; agentId?: string; senderName: string }): Promise<void> {
  if (!claimSlot(`message:${m.personId}:${m.agentAddress}`, COOLDOWN_MS)) return
  const targets = loadDevices().filter(d => d.personId === m.personId && d.pushToken && d.pushTypes?.includes('message'))
  if (!targets.length) return
  const name = agentHeading(m.agentId ? getAgent(m.agentId) : null) || m.senderName
  const hostId = getSelfHostId()
  await deliver(targets, (to, t) => ({
    to,
    title: t('{name} sent you a message', { name }),
    body: t('Open AI Maestro to read it.'),
    data: { type: 'message', personId: m.personId, messageId: m.messageId, agentAddress: m.agentAddress, hostId, ...(m.agentId && { agentId: m.agentId }) },
    channelId: 'message',
    priority: 'high',
    sound: 'default',
  }))
}

/** "George (AI Maestro product owner)": the name people know the agent by (its label), then its title */
export function agentHeading(agent: { label?: string; name?: string; title?: string } | null | undefined): string | null {
  const name = agent?.label?.trim() || agent?.name?.trim()
  if (!name) return null
  const title = agent?.title?.trim()
  return title ? `${name} (${title})` : name
}

/** "person:<id>" → the person id; anything else (an agent, an address) is not a paired phone */
const personOf = (party: string) => party.startsWith('person:') ? party.slice('person:'.length) : null

/** A call started: ring the callee's paired phones that opted in to `call`. Only people have phones. */
export async function pushCall(call: { callId: string; caller: string; callee: string; expiresAt: string; video?: boolean }): Promise<void> {
  const personId = personOf(call.callee)
  if (!personId) return
  if (!claimSlot(`call:${personId}`, CALL_COOLDOWN_MS)) return
  // A phone rings through the ring relay (apns-voip) or Expo; the push token alone was the only way before F033
  const targets = loadDevices().filter(d => d.personId === personId &&
    (d.ring?.kind === 'apns-voip' || (d.pushToken && d.pushTypes?.includes('call'))))
  // Which devices rang and when they last paired: a stale pairing rings a phone whose app no longer answers (2026-11-30)
  console.log(`[Push] call ${call.callId} -> ${targets.length} device(s): ${targets.map(d => `${d.deviceId} (${d.ring?.kind || 'alert'}, last seen ${d.lastSeenAt || '?'})`).join(', ') || 'none'}`)
  if (!targets.length) return
  const ttl = Math.floor((Date.parse(call.expiresAt) - Date.now()) / 1000)
  if (ttl < 1) return
  // Only names this host knows: the caller string is chosen by whoever starts the call
  const callerAgent = call.caller.startsWith('agent:') ? getAgent(call.caller.slice(6)) : null
  const known = agentHeading(callerAgent) ||
    (call.caller.startsWith('person:') && getPerson(call.caller.slice(7))?.displayName)
  const callerName = (t: T) => (known || t('Someone')).slice(0, 79)
  const video = call.video === true
  const hostId = getSelfHostId()

  // iOS: the ring relay wakes CallKit; only these five fields pass it. Anything but 200 falls back to the alert.
  const alerts: PersonDevice[] = []
  const dataOnly: PersonDevice[] = []
  for (const d of targets) {
    if (d.ring?.kind === 'apns-voip') {
      const status = await ringRelay(d.ring.url, {
        ring: d.ring.ring,
        call: { id: call.callId, from: callerName(await pushT(d.language)), ...(callerAgent && { agentId: callerAgent.id }), video, expiresAt: call.expiresAt },
      })
      console.log(`[Push] call ${call.callId}: ring relay for ${d.deviceId} answered ${status ?? 'nothing'}`)
      if (status === 200) continue
      if (status === 410) clearRing(d.deviceId, d.ring.ring)
    } else if (d.ring?.kind === 'expo-data' && d.pushToken) { dataOnly.push(d); continue }
    if (d.pushToken && d.pushTypes?.includes('call')) alerts.push(d)
  }
  // Android: data only, the app posts its own ringing notification
  if (dataOnly.length) await deliver(dataOnly, (to, t) => ({
    to,
    data: { type: 'call', callId: call.callId, ...(callerAgent && { callerAgentId: callerAgent.id }), from: callerName(t), video, expiresAt: call.expiresAt, hostId },
    priority: 'high',
    ttl,
  }))
  if (alerts.length) await deliver(alerts, (to, t) => ({
    to,
    title: t('{name} is calling', { name: callerName(t) }),
    body: t('Open AI Maestro to answer.'),
    data: { type: 'call', callId: call.callId, hostId, ...(callerAgent && { callerAgentId: callerAgent.id }) },
    channelId: 'call',
    priority: 'high',
    sound: 'default',
    interruptionLevel: 'time-sensitive',
    ttl,
  }))
}

/** POST a call to the ring relay: its HTTP status, or null when it could not be reached. The sealed token is never logged. */
async function ringRelay(url: string, body: unknown): Promise<number | null> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) })
    return res.status
  } catch {
    return null
  }
}

/** What an approval can be for, by the words `ACTION_WORDS` (lib/policy.ts) gives it */
const ACTIONS: Record<string, string> = {
  message: msg('{name} wants to message {name2}'),
  call: msg('{name} wants to call {name2}'),
  create: msg('{name} wants to create {name2}'),
  delete: msg('{name} wants to delete {name2}'),
  move: msg('{name} wants to move {name2}'),
  'raise the permission mode of': msg('{name} wants to raise the permission mode of {name2}'),
  'give a new credential to': msg('{name} wants to give a new credential to {name2}'),
}
const words = Object.keys(ACTIONS).join('|')
/** The English of lib/policy-check.ts and services/provider-notices.ts. It can come from another host, so it is read, not passed as fields. */
const APPROVALS = [
  new RegExp(`^(?<from>.+) wants to (?<action>${words}) (?<to>.+)$`),
  /^(?<action>message|call) from (?<from>.+) to (?<to>.+)$/,
  new RegExp(`^(?<action>${words}) (?<to>.+) \\(asked by (?<from>.+)\\)$`),
]

/** Words it does not know stay in English */
function approvalText(what: string, t: T): string {
  const found = t.lang === 'en' ? undefined : APPROVALS.map(re => re.exec(what)?.groups).find(Boolean)
  return found ? t(ACTIONS[found.action], { name: found.from, name2: found.to }) : what
}

/**
 * A quarantine entry (F118 step 2, AMP 07) names these people as approvers: notify their devices paired here that opted in to
 * `approval`, or to `needs_you` (an app that predates `approval`). Only the parties' labels, never message text.
 * `*` (any person) notifies every device that opted in.
 */
export async function pushApproval(a: { personIds: string[]; quarantineId: string; what: string }): Promise<number> {
  if (!claimSlot(`approval:${a.quarantineId}:${a.personIds.join(',')}`, COOLDOWN_MS)) return -1
  const anyone = a.personIds.includes('*')
  const targets = loadDevices().filter(d => (anyone || a.personIds.includes(d.personId)) && d.pushToken && (d.pushTypes?.includes('approval') || d.pushTypes?.includes('needs_you')))
  if (!targets.length) return 0
  const hostId = getSelfHostId()
  await deliver(targets, (to, t) => ({
    to,
    title: t('Approval needed'),
    body: t('{what}. Open AI Maestro to answer.', { what: approvalText(a.what, t) }),
    data: { type: 'approval', quarantine_id: a.quarantineId, hostId },
    channelId: 'needs_you',
    priority: 'high',
    sound: 'default',
    interruptionLevel: 'time-sensitive',
  }))
  return targets.length
}
