/**
 * The dashboard inbox of a remote agent (deployment provider 'remote'). Its own machine holds the mail it fetched
 * itself (amp-fetch); this host's folder holds what was stored here for it. Both are read and merged by message id,
 * and the agent server's copy wins (its read state is the agent's). The agent server is asked through
 * lib/remote-agent-client.ts, with the agent's bearer, timeouts and response caps. When it cannot be reached the
 * host's copy is shown with an `unreachable` marker, never an error.
 *
 * The agent server is not an AI Maestro host: it reads its own files and calls nothing back, so no loop is possible.
 */
import { getAgent, loadAgents } from '@/lib/agent-registry'
import { isRemoteAgent, remoteClientFor, RemoteAgentError, type RemoteAgentClient } from '@/lib/remote-agent-client'
import { afterCursor, cursorOf, messageFromRemoteStore, newestFirst, summaryOf, type Message, type MessageSummary } from '@/lib/messageQueue'
import type { Agent } from '@/types/agent'

/** The agent server's own cap on one listing */
export const REMOTE_INBOX_MAX = 500
/** After a failed count, that agent server is asked for a count again only after this */
export const COUNT_RETRY_MS = 60_000
/** A count is polled (sidebar, header, inbox): a machine that does not answer must not hold the poll for long */
export const COUNT_TIMEOUT_MS = 3_000

type Filter = { status?: Message['status']; priority?: Message['priority']; from?: string; limit?: number; previewLength?: number; cursor?: string | null }
const norm = (id: string) => id.replace(/_/g, '-')

/** The registry agent behind an id when it is a remote agent, else null */
export function remoteAgentOf(agentId: string | null | undefined): Agent | null {
  const agent = agentId ? getAgent(agentId) : null
  return agent && isRemoteAgent(agent) ? agent : null
}

/** Every remote agent of this host's registry */
export function remoteAgents(): Agent[] {
  return loadAgents().filter(a => !a.deletedAt && isRemoteAgent(a))
}

function logFailure(agent: Agent, what: string, err: unknown) {
  console.warn(`[Remote inbox] ${what} for ${agent.name || agent.id}: ${(err as Error).message}`)
}

/**
 * The host's list (one page, after filter.cursor) merged with the agent server's, newest first, `limit` at most;
 * `unreachable` when it did not answer. The agent server has no cursor: past the first page it is asked for its
 * newest REMOTE_INBOX_MAX and the merge is paged here. `hostNext`: the host page's nextCursor (from its index), null on
 * its last page.
 */
export async function mergedInbox(
  agent: Agent,
  host: MessageSummary[],
  filter: Filter = {},
  client?: RemoteAgentClient,
  hostNext: string | null = null,
): Promise<{ messages: MessageSummary[]; unreachable: boolean; nextCursor: string | null; hasMore: boolean }> {
  // one more than the page, so the merge knows whether more follow
  const limit = filter.limit && filter.limit > 0 && !filter.cursor ? Math.min(filter.limit + 1, REMOTE_INBOX_MAX) : REMOTE_INBOX_MAX
  let answer
  try {
    answer = await (client ?? remoteClientFor(agent)).inbox({ limit, status: filter.status })
  } catch (err) {
    logFailure(agent, 'inbox not read', err)
    return { messages: host, unreachable: true, nextCursor: hostNext, hasMore: hostNext !== null }
  }
  const statuses = answer?.statuses && typeof answer.statuses === 'object' ? answer.statuses : {}
  const out: MessageSummary[] = []
  const seen = new Set<string>()
  // An id on both sides keeps the host's copy (its trust and sender labels), with the machine's read state
  for (const m of host) {
    const id = norm(m.id)
    if (seen.has(id)) continue
    seen.add(id)
    const status = Object.prototype.hasOwnProperty.call(statuses, id) ? statuses[id] : undefined
    out.push(status === 'unread' || status === 'read' || status === 'archived' ? { ...m, status } : m)
  }
  for (const raw of Array.isArray(answer?.messages) ? answer.messages.slice(0, REMOTE_INBOX_MAX) : []) {
    const msg = messageFromRemoteStore(raw)
    if (!msg) continue
    const i = out.findIndex(m => norm(m.id) === msg.id)
    if (i >= 0) { out[i] = { ...out[i], status: msg.status }; continue }
    if (seen.has(msg.id)) continue
    seen.add(msg.id)
    out.push(summaryOf(msg, filter.previewLength))
  }
  const kept = out.filter(m =>
    (!filter.status || m.status === filter.status) &&
    (!filter.priority || m.priority === filter.priority) &&
    (!filter.from || m.from === filter.from || m.fromAlias === filter.from) &&
    afterCursor(m, filter.cursor) &&
    // nothing older than the host page's end: the host's next page starts there (a host file gone since indexing
    // must not let an older machine message take its slot and move the cursor past host messages not shown yet)
    (hostNext === null || !afterCursor(m, hostNext)))
  kept.sort(newestFirst)
  const messages = filter.limit && filter.limit > 0 ? kept.slice(0, filter.limit) : kept
  const hasMore = hostNext !== null || kept.length > messages.length
  return { messages, unreachable: false, nextCursor: !hasMore ? null : messages.length ? cursorOf(messages[messages.length - 1]) : hostNext, hasMore }
}

const countFailedAt = new Map<string, number>()
/** For tests: forget the failed counts */
export const forgetCountFailures = () => countFailedAt.clear()

/**
 * Unread messages of the agent: the agent server's, plus the host's that it does not hold. `hostUnread` is the host's
 * unread list. An agent server that just failed is not asked again for a minute (the counts are polled).
 */
export async function mergedUnreadCount(
  agent: Agent,
  hostUnread: MessageSummary[],
  opts: { client?: RemoteAgentClient; now?: number } = {},
): Promise<{ count: number; unreachable: boolean }> {
  const now = opts.now ?? Date.now()
  if (now - (countFailedAt.get(agent.id) ?? -Infinity) < COUNT_RETRY_MS) return { count: hostUnread.length, unreachable: true }
  try {
    const answer = await (opts.client ?? remoteClientFor(agent, { timeoutMs: COUNT_TIMEOUT_MS })).inbox({ limit: 0 })
    countFailedAt.delete(agent.id)
    const statuses = answer?.statuses && typeof answer.statuses === 'object' ? answer.statuses : {}
    const remote = Number.isFinite(answer?.unread) ? Math.min(Math.max(0, Math.floor(answer!.unread!)), 1_000_000) : 0
    return { count: remote + hostUnread.filter(m => !Object.prototype.hasOwnProperty.call(statuses, norm(m.id))).length, unreachable: false }
  } catch (err) {
    countFailedAt.set(agent.id, now)
    logFailure(agent, 'unread count not read', err)
    return { count: hostUnread.length, unreachable: true }
  }
}

/** One message from the agent server: the message, null when it has none, 'unreachable' when it did not answer */
export async function remoteInboxMessage(agent: Agent, id: string, client?: RemoteAgentClient): Promise<Message | null | 'unreachable'> {
  try {
    return messageFromRemoteStore(await (client ?? remoteClientFor(agent)).inboxMessage(id))
  } catch (err) {
    if (err instanceof RemoteAgentError && (err.status === 404 || err.status === 400)) return null
    logFailure(agent, 'message not read', err)
    return 'unreachable'
  }
}

/** Mark read, archive or delete on the agent server: true when done, false when it has no such message */
export async function updateRemoteInbox(
  agent: Agent,
  id: string,
  action: 'read' | 'archive' | 'delete',
  client?: RemoteAgentClient,
): Promise<boolean | 'unreachable'> {
  try {
    await (client ?? remoteClientFor(agent)).updateInbox(id, action)
    return true
  } catch (err) {
    if (err instanceof RemoteAgentError && (err.status === 404 || err.status === 400)) return false
    logFailure(agent, `${action} not done`, err)
    return 'unreachable'
  }
}
