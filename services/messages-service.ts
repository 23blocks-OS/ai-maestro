/**
 * Messages & Meetings Service
 *
 * Pure business logic extracted from app/api/messages/** and app/api/meetings/** routes.
 * No HTTP concepts (Request, Response, NextResponse, headers) leak into this module.
 * API routes become thin wrappers that call these functions.
 *
 * Covers:
 *   GET    /api/messages                 -> getMessages
 *   POST   /api/messages                 -> sendMessage
 *   PATCH  /api/messages                 -> updateMessage
 *   DELETE /api/messages                 -> removeMessage
 *   POST   /api/messages/forward         -> forwardMessage
 *   GET    /api/messages/meeting         -> getMeetingMessages
 *   GET    /api/meetings                 -> listMeetings
 *   POST   /api/meetings                 -> createNewMeeting
 *   GET    /api/meetings/[id]            -> getMeetingById
 *   PATCH  /api/meetings/[id]            -> updateExistingMeeting
 *   DELETE /api/meetings/[id]            -> deleteExistingMeeting
 */

import {
  listInboxMessages,
  listSentMessages,
  cursorOf,
  getSentCount,
  getMessage,
  markMessageAsRead,
  archiveMessage,
  deleteMessage,
  getUnreadCount,
  getMessageStats,
  listAgentsWithMessages,
  getUnreadCountsOnHost,
  resolveAgentIdentifier,
} from '@/lib/messageQueue'
import type { MessageSummary } from '@/lib/messageQueue'
import { sendFromUI } from '@/lib/message-send'
import { forwardFromUI } from '@/lib/message-send'
import { PolicyDeniedError, policyDeniedResult } from '@/lib/policy'
import { searchAgents, getAgent as getLocalAgent } from '@/lib/agent-registry'
import { findPeerHostUrl } from '@/lib/owning-host'
import { getSelfHostId, getSelfHost } from '@/lib/hosts-config'
import {
  loadMeetings,
  createMeeting,
  getMeeting,
  updateMeeting,
  deleteMeeting,
} from '@/lib/meeting-registry'
import type { SidebarMode } from '@/types/team'
import { type ServiceResult, serviceError, missingField, notFound, invalidRequest, operationFailed } from '@/services/service-errors'
import { queueFullRefusal } from '@/lib/amp-relay'
import { remoteAgentOf, remoteAgents, mergedInbox, mergedUnreadCount, remoteInboxMessage, updateRemoteInbox } from '@/lib/remote-agent-inbox'
import type { Agent } from '@/types/agent'
import { type Caller, checkMailbox, checkNotAgent, checkSender, refusal, sameAgent, senderViaOf } from '@/lib/caller-identity'

/** A mailbox or sender name -> the local agent's id, for the caller checks */
const agentIdOf = (identifier: string) => resolveAgentIdentifier(identifier)?.agentId ?? null

/** The remote agent (provider 'remote') behind a mailbox name, whose own machine also holds mail; else null */
const remoteMailbox = (identifier: string | null | undefined): Agent | null =>
  identifier ? remoteAgentOf(agentIdOf(identifier)) : null

/** The host's unread messages of an agent, by id (the merge needs the ids, not only the count) */
const hostUnread = (agentId: string) => listInboxMessages(agentId, { status: 'unread', limit: 0 })

// ---------------------------------------------------------------------------
// Messages: GET /api/messages
// ---------------------------------------------------------------------------

export interface GetMessagesParams {
  agent?: string | null
  id?: string | null
  action?: string | null
  box?: string | null
  limit?: string | null
  /** nextCursor of the previous page: the list goes on after that message */
  cursor?: string | null
  status?: string | null
  priority?: string | null
  from?: string | null
  to?: string | null
  /** This host's files only: a remote agent's own machine is not asked (the agent's own inbox poll, lib/agent.ts) */
  local?: string | null
}

export async function getMessages(params: GetMessagesParams, caller?: Caller): Promise<ServiceResult<any>> {
  const {
    id: messageId,
    action,
    box = 'inbox',
  } = params
  let agentIdentifier = params.agent

  // Resolve agent info (exact match)
  if (action === 'resolve' && agentIdentifier) {
    const resolved = resolveAgentIdentifier(agentIdentifier)
    if (!resolved) {
      return notFound('Agent', agentIdentifier || undefined)
    }
    return { data: { resolved }, status: 200 }
  }

  // Search agents (partial/fuzzy match)
  if (action === 'search' && agentIdentifier) {
    const matches = searchAgents(agentIdentifier)
    const selfHostId = getSelfHostId()
    const selfHost = getSelfHost()

    const results = matches.map(agent => ({
      agentId: agent.id,
      alias: agent.alias || agent.name,
      name: agent.name,
      label: agent.label,
      displayName: agent.label || agent.alias || agent.name,
      hostId: selfHostId,
      hostUrl: selfHost?.url || `http://localhost:23000`,
    }))

    return {
      data: {
        query: agentIdentifier,
        count: results.length,
        results,
      },
      status: 200,
    }
  }

  // Everything below reads a mailbox: an agent reads its own (the default when it names none)
  if (action === 'agents' || action === 'sessions' || action === 'unread-counts') {
    const refused = checkNotAgent(caller)
    if (refused) return refused
  } else {
    if (!agentIdentifier && caller?.kind === 'agent') agentIdentifier = caller.agentId
    const refused = checkMailbox(caller, agentIdentifier, agentIdOf)
    if (refused) return refused
  }

  const remote = params.local === '1' ? null : remoteMailbox(agentIdentifier)

  // Get specific message: the host's copy first, then the remote agent's machine
  if (agentIdentifier && messageId) {
    let message = await getMessage(agentIdentifier, messageId, box as 'inbox' | 'sent')
    if (!message && remote && box !== 'sent') {
      const fromMachine = await remoteInboxMessage(remote, messageId)
      if (fromMachine === 'unreachable') return machineUnreachable()
      message = fromMachine
    }
    if (!message) {
      return notFound('Message', messageId)
    }
    return { data: message, status: 200 }
  }

  // Get unread count (inbox only)
  if (action === 'unread-count' && agentIdentifier) {
    if (remote) {
      const { count, unreachable } = await mergedUnreadCount(remote, await hostUnread(remote.id))
      return { data: { count, ...(unreachable ? { unreachable: [remote.id] } : {}) }, status: 200 }
    }
    const count = await getUnreadCount(agentIdentifier)
    return { data: { count }, status: 200 }
  }

  // Get sent count
  if (action === 'sent-count' && agentIdentifier) {
    const count = await getSentCount(agentIdentifier)
    return { data: { count }, status: 200 }
  }

  // Get message stats
  if (action === 'stats' && agentIdentifier) {
    const stats = await getMessageStats(agentIdentifier)
    return { data: stats, status: 200 }
  }

  // Unread counts of every agent on this host, one request per host (the sidebar)
  if (action === 'unread-counts') {
    const counts = await getUnreadCountsOnHost()
    // Remote agents: their machines too, in parallel; one that just failed is skipped for a minute (the poll is 10 s)
    await Promise.all(remoteAgents().map(async (agent) => {
      const { count } = await mergedUnreadCount(agent, await hostUnread(agent.id))
      if (count > 0) counts[agent.id] = count
      else delete counts[agent.id]
    }))
    return { data: { counts }, status: 200 }
  }

  // List all agents with messages
  if (action === 'agents' || action === 'sessions') {
    const agents = await listAgentsWithMessages()
    return { data: { agents, sessions: agents }, status: 200 }
  }

  // List messages for an agent
  if (!agentIdentifier) {
    return missingField('agent')
  }

  // Parse limit parameter (default: 25 for performance, 0 = unlimited)
  const limit = params.limit === null || params.limit === undefined
    ? 25
    : parseInt(params.limit, 10) || 0
  const cursor = params.cursor || null
  // One more than the page shows, so the page knows whether more follow
  const paged = async (list: (limit: number) => Promise<MessageSummary[]>) => {
    const got = await list(limit > 0 ? limit + 1 : 0)
    const hasMore = limit > 0 && got.length > limit
    const messages = hasMore ? got.slice(0, limit) : got
    return { messages, hasMore, nextCursor: hasMore ? cursorOf(messages[messages.length - 1]) : null }
  }

  // List sent messages
  if (box === 'sent') {
    const priority = params.priority as 'low' | 'normal' | 'high' | 'urgent' | undefined
    const to = params.to || undefined

    const page = await paged(n => listSentMessages(agentIdentifier, { priority, to, limit: n, cursor }))
    return { data: { ...page, limit }, status: 200 }
  }

  // List inbox messages (default)
  const status = params.status as 'unread' | 'read' | 'archived' | undefined
  const priority = params.priority as 'low' | 'normal' | 'high' | 'urgent' | undefined
  const from = params.from || undefined

  const page = await paged(n => listInboxMessages(agentIdentifier, { status, priority, from, limit: n, cursor }))
  if (remote) {
    // The agent server's inbox has no cursor: the merged list is paged here, and its total is not known
    const merged = await mergedInbox(remote, page.messages, { status, priority, from, limit, cursor }, undefined, page.hasMore)
    return { data: { messages: merged.messages, limit, nextCursor: merged.nextCursor, hasMore: merged.hasMore, ...(merged.unreachable ? { unreachable: [remote.id] } : {}) }, status: 200 }
  }
  return { data: { ...page, limit }, status: 200 }
}

// ---------------------------------------------------------------------------
// Messages: POST /api/messages
// ---------------------------------------------------------------------------

export interface SendMessageParams {
  from: string
  to: string
  subject: string
  content: {
    type: 'request' | 'response' | 'notification' | 'update'
    message: string
    context?: Record<string, any>
    attachments?: Array<{ name: string; path: string; type: string }>
  }
  priority?: 'low' | 'normal' | 'high' | 'urgent'
  inReplyTo?: string
  fromHost?: string
  toHost?: string
  fromAlias?: string
  toAlias?: string
  fromLabel?: string
  toLabel?: string
}

export async function sendMessage(params: SendMessageParams, caller?: Caller): Promise<ServiceResult<any>> {
  const { to, subject, content } = params

  // The sender is the caller when the server knows it, never only what the body says
  const sender = checkSender(caller, params.from, agentIdOf)
  if (sender.refused) return sender.refused
  const from = sender.from as string
  const asAgent = caller?.kind === 'agent'

  // Validate required fields
  if (!from || !to || !subject || !content) {
    return invalidRequest('Missing required fields: from, to, subject, content')
  }

  // Validate content structure
  if (!content.type || !content.message) {
    return invalidRequest('Content must have type and message fields')
  }

  try {
    const result = await sendFromUI({
      from,
      to,
      subject,
      content,
      priority: params.priority,
      inReplyTo: params.inReplyTo,
      // An agent's name, host and label come from the registry: the alias becomes the AMP address
      fromHost: asAgent ? undefined : params.fromHost,
      toHost: params.toHost,
      fromAlias: asAgent ? undefined : params.fromAlias,
      toAlias: params.toAlias,
      fromLabel: asAgent ? undefined : params.fromLabel,
      toLabel: params.toLabel,
      ...(asAgent ? { fromVerified: true } : {}),
      ...(senderViaOf(caller) ? { senderVia: senderViaOf(caller) } : {}),
    })

    return {
      data: {
        message: result.message,
        notified: result.notified,
        // Wake outcome: `notified` only means a route accepted it. `verified`
        // means a route PROVED the agent received it. Surface both so callers
        // can tell the difference instead of assuming.
        verified: result.verified ?? false,
        ...(result.verifiedBy ? { verifiedBy: result.verifiedBy } : {}),
        ...(result.deferred ? { deferred: true } : {}),
        // Stored for the agent to pull (a remote agent): not delivered yet
        ...(result.queued ? { queued: true } : {}),
        ...(result.wakeAttempts ? { wakeAttempts: result.wakeAttempts } : {}),
      },
      status: 201,
    }
  } catch (error) {
    console.error('Error sending message:', error)
    if (error instanceof PolicyDeniedError) return policyDeniedResult(error.decision)
    const full = queueFullRefusal(error)
    if (full) return full
    return operationFailed('send message', (error as Error).message)
  }
}

/** The message is not on this host and the agent's own machine did not answer */
const machineUnreachable = () =>
  serviceError('operation_failed', 'The agent\'s machine did not answer; the message may be there. Try again later.', 503)

// ---------------------------------------------------------------------------
// Messages: PATCH /api/messages
// ---------------------------------------------------------------------------

export async function updateMessage(
  agentIdentifier: string | null,
  messageId: string | null,
  action: string | null,
  caller?: Caller,
): Promise<ServiceResult<{ success: boolean; unreachable?: string[] }>> {
  if (!agentIdentifier && caller?.kind === 'agent') agentIdentifier = caller.agentId!
  const refused = checkMailbox(caller, agentIdentifier, agentIdOf)
  if (refused) return refused as ServiceResult<{ success: boolean; unreachable?: string[] }>
  if (!agentIdentifier || !messageId) {
    return invalidRequest('Agent identifier and message ID required')
  }

  if (action !== 'read' && action !== 'archive') return invalidRequest('Invalid action')

  try {
    // A remote agent's message may live on its own machine: the change goes there, and to the host's copy if any
    const remote = remoteMailbox(agentIdentifier)
    const onMachine = remote ? await updateRemoteInbox(remote, messageId, action) : false
    const success = action === 'read'
      ? await markMessageAsRead(agentIdentifier, messageId)
      : await archiveMessage(agentIdentifier, messageId)

    if (!success && onMachine !== true) {
      return onMachine === 'unreachable' ? machineUnreachable() : notFound('Message', messageId)
    }

    // Done here, but the machine did not answer: its copy (if any) is unchanged
    return { data: { success: true, ...(onMachine === 'unreachable' ? { unreachable: [remote!.id] } : {}) }, status: 200 }
  } catch (error) {
    console.error('Error updating message:', error)
    return operationFailed('update message', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// Messages: DELETE /api/messages
// ---------------------------------------------------------------------------

export async function removeMessage(
  agentIdentifier: string | null,
  messageId: string | null,
  caller?: Caller,
): Promise<ServiceResult<{ success: boolean; unreachable?: string[] }>> {
  if (!agentIdentifier && caller?.kind === 'agent') agentIdentifier = caller.agentId!
  const refused = checkMailbox(caller, agentIdentifier, agentIdOf)
  if (refused) return refused as ServiceResult<{ success: boolean; unreachable?: string[] }>
  if (!agentIdentifier || !messageId) {
    return invalidRequest('Agent identifier and message ID required')
  }

  try {
    const remote = remoteMailbox(agentIdentifier)
    const onMachine = remote ? await updateRemoteInbox(remote, messageId, 'delete') : false
    const success = await deleteMessage(agentIdentifier, messageId)

    if (!success && onMachine !== true) {
      return onMachine === 'unreachable' ? machineUnreachable() : notFound('Message', messageId)
    }

    return { data: { success: true, ...(onMachine === 'unreachable' ? { unreachable: [remote!.id] } : {}) }, status: 200 }
  } catch (error) {
    console.error('Error deleting message:', error)
    return operationFailed('delete message', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// Messages: POST /api/messages/forward
// ---------------------------------------------------------------------------

export interface ForwardMessageParams {
  messageId?: string
  originalMessage?: any
  fromSession: string
  toSession: string
  forwardNote?: string
}

export async function forwardMessage(params: ForwardMessageParams, caller?: Caller): Promise<ServiceResult<any>> {
  const { messageId, originalMessage, toSession, forwardNote } = params

  // The forwarder is the caller; an agent forwards a message of its own mailbox, by id
  const sender = checkSender(caller, params.fromSession, agentIdOf)
  if (sender.refused) return sender.refused
  const fromSession = sender.from as string
  if (caller?.kind === 'agent' && originalMessage) {
    return refusal(403, 'not_your_mailbox', 'An agent forwards a message from its own mailbox: send its messageId, not the message', caller.name || caller.agentId)
  }

  // Validate required fields
  if ((!messageId && !originalMessage) || !fromSession || !toSession) {
    return invalidRequest('Either messageId or originalMessage, plus fromSession and toSession are required')
  }

  // Validate that from and to sessions are different
  if (fromSession === toSession) {
    return invalidRequest('Cannot forward message to the same session')
  }

  try {
    const result = await forwardFromUI({
      originalMessageId: messageId || '',
      fromAgent: fromSession,
      toAgent: toSession,
      forwardNote: forwardNote || undefined,
      providedOriginalMessage: originalMessage || undefined,
    })

    return {
      data: {
        success: true,
        message: 'Message forwarded successfully',
        forwardedMessage: {
          id: result.message.id,
          to: result.message.to,
          subject: result.message.subject,
        },
      },
      status: 200,
    }
  } catch (error) {
    console.error('Error forwarding message:', error)
    if (error instanceof PolicyDeniedError) return policyDeniedResult(error.decision)
    const full = queueFullRefusal(error)
    if (full) return full
    return operationFailed('forward message', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// Messages: GET /api/messages/meeting
// ---------------------------------------------------------------------------

export interface GetMeetingMessagesParams {
  meetingId: string | null
  participants: string | null
  since: string | null
  /** Set by a peer that already split the participants: answer for this host only, never forward */
  local?: string | null
}

export async function getMeetingMessages(
  params: GetMeetingMessagesParams,
  caller?: Caller,
): Promise<ServiceResult<{ meetingId: string; messages: MessageSummary[]; count: number; unreachable?: string[] }>> {
  const { meetingId, participants: participantsParam, since } = params
  type Result = ServiceResult<{ meetingId: string; messages: MessageSummary[]; count: number; unreachable?: string[] }>

  if (!meetingId) {
    return missingField('meetingId')
  }
  if (!participantsParam) {
    return missingField('participants')
  }

  let participantIds = participantsParam.split(',').filter(Boolean)
  const asAgent = caller?.kind === 'agent' && caller.mode !== 'off'
  if (asAgent) {
    // An agent reads the meeting from its own mailbox only: what was sent to it and what it sent
    if (!participantIds.some(p => sameAgent(caller!, p, agentIdOf))) {
      return checkMailbox(caller, null, agentIdOf) as Result
    }
    participantIds = [caller!.agentId!]
  }

  // Participants this host does not hold live on a peer: ask the owning host for their side of the
  // conversation, and say so when one cannot be reached (an empty list would look like silence).
  const remoteIds = params.local || asAgent ? [] : participantIds.filter(id => !getLocalAgent(id))
  const localIds = participantIds.filter(id => !remoteIds.includes(id))
  const remote = await fetchRemoteMeetingMessages(meetingId, remoteIds, since)

  // Include 'maestro' as a pseudo-participant
  const allParticipants = asAgent ? localIds : [...new Set([...localIds, 'maestro'])]

  const seenIds = new Set<string>()
  const meetingMessages: MessageSummary[] = []

  // Fetch inbox and sent for each participant
  for (const participantId of allParticipants) {
    try {
      const [inbox, sent] = await Promise.all([
        listInboxMessages(participantId, { limit: 0, previewLength: 2000 }),
        listSentMessages(participantId, { limit: 0, previewLength: 2000 }),
      ])

      const allMessages = [...inbox, ...sent]

      for (const msg of allMessages) {
        if (seenIds.has(msg.id)) continue
        // Check if message belongs to this meeting (subject prefix or context tag)
        if (msg.subject.startsWith(`[MEETING:${meetingId}]`)) {
          if (since && new Date(msg.timestamp) <= new Date(since)) continue
          seenIds.add(msg.id)
          meetingMessages.push(msg)
        }
      }
    } catch {
      // Skip participants that can't be resolved
    }
  }

  for (const msg of remote.messages) {
    if (seenIds.has(msg.id)) continue
    seenIds.add(msg.id)
    meetingMessages.push(msg)
  }

  // Sort chronologically (oldest first for chat display)
  meetingMessages.sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  )

  // Deduplicate broadcast messages: same sender + same preview + similar timestamp -> keep one
  const deduped: MessageSummary[] = []
  const broadcastSeen = new Set<string>()
  for (const msg of meetingMessages) {
    // Create a key from sender + preview + second-level timestamp
    const ts = msg.timestamp.slice(0, 19) // trim to second precision
    const dedupeKey = `${msg.from}|${msg.preview}|${ts}`
    if (broadcastSeen.has(dedupeKey)) continue
    broadcastSeen.add(dedupeKey)
    deduped.push(msg)
  }

  return {
    data: {
      meetingId,
      messages: deduped,
      count: deduped.length,
      ...(remote.unreachable.length > 0 ? { unreachable: remote.unreachable } : {}),
    },
    status: 200,
  }
}

/** The meeting messages of participants that live on other hosts, one request per owning host */
async function fetchRemoteMeetingMessages(
  meetingId: string,
  remoteIds: string[],
  since: string | null,
): Promise<{ messages: MessageSummary[]; unreachable: string[] }> {
  const out: MessageSummary[] = []
  const unreachable: string[] = []
  if (remoteIds.length === 0) return { messages: out, unreachable }

  const byHost = new Map<string, string[]>()
  await Promise.all(remoteIds.map(async (id) => {
    const url = await findPeerHostUrl(id)
    if (!url) { unreachable.push(id); return }
    byHost.set(url, [...(byHost.get(url) || []), id])
  }))

  await Promise.all([...byHost.entries()].map(async ([url, ids]) => {
    try {
      const q = new URLSearchParams({ meetingId, participants: ids.join(','), local: '1' })
      if (since) q.set('since', since)
      const res = await fetch(`${url.replace(/\/$/, '')}/api/messages/meeting?${q}`, { signal: AbortSignal.timeout(5000) })
      if (!res.ok) throw new Error(String(res.status))
      const data = await res.json()
      out.push(...((data.messages as MessageSummary[]) || []))
    } catch {
      unreachable.push(...ids)
    }
  }))
  return { messages: out, unreachable }
}

// ---------------------------------------------------------------------------
// Meetings: GET /api/meetings
// ---------------------------------------------------------------------------

export function listMeetings(statusFilter?: string | null): ServiceResult<{ meetings: any[] }> {
  let meetings = loadMeetings()
  if (statusFilter) {
    meetings = meetings.filter(m => m.status === statusFilter)
  }
  return { data: { meetings }, status: 200 }
}

// ---------------------------------------------------------------------------
// Meetings: POST /api/meetings
// ---------------------------------------------------------------------------

export interface CreateMeetingParams {
  name: string
  agentIds: string[]
  teamId?: string | null
  sidebarMode?: SidebarMode
}

export function createNewMeeting(
  params: CreateMeetingParams,
): ServiceResult<{ meeting: any }> {
  const { name, agentIds, teamId, sidebarMode } = params

  if (!name || typeof name !== 'string') {
    return missingField('name')
  }

  if (!agentIds || !Array.isArray(agentIds) || agentIds.length === 0) {
    return invalidRequest('At least one agent is required')
  }

  try {
    const meeting = createMeeting({
      name,
      agentIds,
      teamId: teamId || null,
      sidebarMode,
    })
    return { data: { meeting }, status: 201 }
  } catch (error) {
    console.error('Failed to create meeting:', error)
    return operationFailed('create meeting', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// Meetings: GET /api/meetings/[id]
// ---------------------------------------------------------------------------

export function getMeetingById(id: string): ServiceResult<{ meeting: any }> {
  const meeting = getMeeting(id)
  if (!meeting) {
    return notFound('Meeting', id)
  }
  return { data: { meeting }, status: 200 }
}

// ---------------------------------------------------------------------------
// Meetings: PATCH /api/meetings/[id]
// ---------------------------------------------------------------------------

export interface UpdateMeetingParams {
  name?: string
  agentIds?: string[]
  status?: string
  activeAgentId?: string | null
  sidebarMode?: SidebarMode
  lastActiveAt?: string
  endedAt?: string
  teamId?: string | null
}

export function updateExistingMeeting(
  id: string,
  updates: UpdateMeetingParams,
): ServiceResult<{ meeting: any }> {
  try {
    const meeting = updateMeeting(id, {
      name: updates.name,
      agentIds: updates.agentIds,
      status: updates.status as any,
      activeAgentId: updates.activeAgentId,
      sidebarMode: updates.sidebarMode,
      lastActiveAt: updates.lastActiveAt,
      endedAt: updates.endedAt,
      teamId: updates.teamId,
    })
    if (!meeting) {
      return notFound('Meeting', id)
    }

    return { data: { meeting }, status: 200 }
  } catch (error) {
    console.error('Failed to update meeting:', error)
    return operationFailed('update meeting', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// Meetings: DELETE /api/meetings/[id]
// ---------------------------------------------------------------------------

export function deleteExistingMeeting(id: string): ServiceResult<{ success: boolean }> {
  const deleted = deleteMeeting(id)
  if (!deleted) {
    return notFound('Meeting', id)
  }
  return { data: { success: true }, status: 200 }
}
