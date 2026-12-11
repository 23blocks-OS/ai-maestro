/**
 * The attention queue: one list of what needs the operator, across every agent and host, longest
 * waiting first. It only RANKS and MERGES signals that already exist; it decides nothing itself:
 *
 *  - an agent in the "Needs you" state. The status comes from the server feed through the single
 *    browser store (`presenceOf` in hooks/useSessionActivity.ts); the page passes it in as
 *    `presence`, this module never works a status out from anything else;
 *  - a card waiting on the operator (status waiting, waitingOn operator);
 *  - a card in review.
 *
 * Multi-host: an agent id is unique across hosts, and the same card can be reported by more than one
 * host, so cards are deduplicated by id (the most recently updated copy wins) and agents by id.
 * A host that did not answer is the caller's to name; this module only groups what it is given.
 */

import { agentRoleLine } from '@/lib/agent-role-line'
import type { AgentPresence } from '@/lib/agent-presence'
import { dueLabel, dueState, localToday } from '@/lib/task-due'
import { isWaitingOnOperator } from '@/types/task'
import { USAGE_ALERT_PERCENT } from '@/lib/status-format'
import { msg } from '@/lib/i18n/languages'
import { getT } from '@/lib/i18n'

export type AttentionKind = 'needs-you' | 'waiting-on-you' | 'in-review' | 'overdue' | 'usage-limit' | 'messages-held'

const HELD_ALERT_MS = 15 * 60_000

export interface AttentionAgentInput {
  id: string
  name?: string
  label?: string
  alias?: string
  tags?: string[]
  hostId?: string
  hostName?: string
  /** From presenceOf(agent), the one source of agent status */
  presence: AgentPresence
  /** When the feed last heard from the agent: used as "waiting since" for a needs-you agent */
  lastActivity?: string | null
  /** The plan's weekly window from the status snapshot: percent used, resetsAt in ms */
  /** Message notices wait since then (ms): its terminal holds unsent text or a question */
  messagesHeldSince?: number
  weekLimit?: { percent: number; resetsAt: number }
}

export interface AttentionCardInput {
  id: string
  subject: string
  status: string
  agentId: string
  agentName?: string
  hostId?: string
  hostName?: string
  waitingOn?: string
  waitingNote?: string
  updatedAt?: string
  /** A calendar date, YYYY-MM-DD: an open card past it is listed as overdue */
  due?: string | null
}

export interface AttentionItem {
  /** Stable key for lists */
  key: string
  kind: AttentionKind
  agentId: string
  agentName: string
  roleLine: string
  hostId?: string
  hostName?: string
  /** What is needed, in words */
  title: string
  detail?: string
  /** The card is past its due date (it may be listed for another reason too) */
  overdue?: boolean
  /** ISO time the wait began, when known */
  since: string | null
  /** Milliseconds waited at `now`; null when the start is not known */
  waitedMs: number | null
}

const display = (a: { label?: string; name?: string; alias?: string; id: string }) => a.label || a.name || a.alias || a.id.slice(0, 8)

const ms = (iso?: string | null): number | null => {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

/** Local midnight that ends the due day: the moment a card becomes overdue */
const startOfNextDay = (due: string): number => {
  const [y, m, d] = due.split('-').map(Number)
  return new Date(y, m - 1, d + 1).getTime()
}

export function buildAttention(
  input: { agents: AttentionAgentInput[]; cards: AttentionCardInput[] },
  now: number = Date.now(),
): AttentionItem[] {
  const t = getT()
  const items: AttentionItem[] = []
  const byId = new Map<string, AttentionAgentInput>()
  for (const a of input.agents) if (!byId.has(a.id)) byId.set(a.id, a)

  for (const a of byId.values()) {
    if (a.presence !== 'needs-you') continue
    const since = ms(a.lastActivity)
    items.push({
      key: `agent:${a.id}`, kind: 'needs-you', agentId: a.id, agentName: display(a), roleLine: agentRoleLine(a.tags),
      hostId: a.hostId, hostName: a.hostName,
      title: t('Is waiting for you'), since: since === null ? null : new Date(since).toISOString(), waitedMs: since === null ? null : Math.max(0, now - since),
    })
  }

  // The typing guard holds its message notices: it hears nothing until the text in its terminal is sent or deleted
  for (const a of byId.values()) {
    const since = a.messagesHeldSince
    if (!since || now - since < HELD_ALERT_MS) continue
    items.push({
      key: `held:${a.id}`, kind: 'messages-held', agentId: a.id, agentName: display(a), roleLine: agentRoleLine(a.tags),
      hostId: a.hostId, hostName: a.hostName,
      title: t('Messages are waiting: there is unsent text or a question in its terminal'),
      detail: t('Send the text, delete it, or answer the question.'),
      since: new Date(since).toISOString(), waitedMs: now - since,
    })
  }

  // Near the weekly plan limit: switch its model or account before it stops (the phone gets one push per account)
  for (const a of byId.values()) {
    const w = a.weekLimit
    if (!w || w.percent < USAGE_ALERT_PERCENT || w.resetsAt <= now) continue
    items.push({
      key: `limit:${a.id}`, kind: 'usage-limit', agentId: a.id, agentName: display(a), roleLine: agentRoleLine(a.tags),
      hostId: a.hostId, hostName: a.hostName,
      title: t('Weekly model limit at {n}%', { n: Math.floor(w.percent) }),
      detail: t('Resets {date}. Switch its model or account before it stops.', { date: new Date(w.resetsAt).toLocaleString(t.locale()) }),
      since: null, waitedMs: null,
    })
  }

  // The same card can come from two hosts: keep the most recently updated copy
  const cards = new Map<string, AttentionCardInput>()
  for (const c of input.cards) {
    const prev = cards.get(c.id)
    if (!prev || (ms(c.updatedAt) ?? 0) > (ms(prev.updatedAt) ?? 0)) cards.set(c.id, c)
  }

  // "Today" is the reader's local calendar date; a card is overdue from the start of the day after its due date
  const today = localToday(new Date(now))
  for (const c of cards.values()) {
    const waitingOnYou = c.status === 'waiting' && isWaitingOnOperator(c.waitingOn)
    const overdue = !!c.due && c.status !== 'completed' && dueState(c.due, today).kind === 'overdue'
    if (!waitingOnYou && c.status !== 'review' && !overdue) continue
    const owner = byId.get(c.agentId)
    // How long it has waited: since its last update (waiting, review) or since it became overdue; when both
    // apply, the longer one, so a card that is overdue and in review ranks by how late it is
    const updated = ms(c.updatedAt)
    const lateSince = overdue && c.due ? startOfNextDay(c.due) : null
    // A card listed only because it is late has waited since it became overdue, not since it was last edited
    const lateOnly = !waitingOnYou && c.status !== 'review'
    const start = lateOnly ? lateSince : [updated, lateSince].filter((t): t is number => t !== null).reduce<number | null>((a, t) => (a === null || t < a ? t : a), null)
    const detail = [waitingOnYou ? c.waitingNote : undefined, overdue && c.due ? t('{overdue} (was due {date})', { overdue: dueLabel(c.due, today), date: c.due }) : undefined].filter(Boolean).join(' · ')
    items.push({
      key: `card:${c.id}`,
      kind: waitingOnYou ? 'waiting-on-you' : c.status === 'review' ? 'in-review' : 'overdue',
      agentId: c.agentId,
      agentName: owner ? display(owner) : (c.agentName || c.agentId.slice(0, 8)),
      roleLine: owner ? agentRoleLine(owner.tags) : '',
      hostId: owner?.hostId ?? c.hostId, hostName: owner?.hostName ?? c.hostName,
      title: c.subject,
      detail: detail || undefined,
      overdue,
      since: start === null ? null : new Date(start).toISOString(),
      waitedMs: start === null ? null : Math.max(0, now - start),
    })
  }

  // Longest wait first; an item whose start is not known goes after the ones that are, in a stable order
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const x = a.it.waitedMs, y = b.it.waitedMs
      if (x === null && y === null) return a.i - b.i
      if (x === null) return 1
      if (y === null) return -1
      return y - x || a.i - b.i
    })
    .map(r => r.it)
}

/** The hosts that did not answer, from the agent list and the card fetch, named once each */
export function unreachableHosts(...lists: Array<string[] | undefined>): string[] {
  return [...new Set(lists.flatMap(l => l || []).filter(Boolean))]
}

export const KIND_LABEL: Record<AttentionKind, string> = {
  'needs-you': msg('Needs you'),
  'waiting-on-you': msg('Waiting on you'),
  'in-review': msg('In review'),
  'overdue': msg('Overdue'),
  'usage-limit': msg('Weekly limit'),
  'messages-held': msg('Messages waiting'),
}
