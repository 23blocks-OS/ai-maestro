/**
 * Chat with a remote agent (another machine).
 *
 * Send: the dashboard chat (server.mjs chat:send) and the REST chat send (services/agents-chat-service.ts) both type
 * through the agent's API with the same guard and proof as a local pane: chatPreflight (a bare shell would run the
 * text; a live permission menu would take Enter as an answer), then deliverAndVerify.
 *
 * Read (F160): the chat socket stays in server.mjs and speaks the same chat:* frames; only the sources change. History
 * comes from the agent's transcript (GET /api/transcripts, parsed here by lib/chat-transcript.mjs), the card from the
 * hook state file the agent server accepted (GET /api/chat-state) and from the captured pane (the same parsers as a
 * local pane). One poll per agent, every 2 s, only while a chat socket for it is open. Claude Code only: other
 * programs keep the pane card and have no history yet. docs/CHAT-ARCHITECTURE.md
 */
import { Buffer } from 'buffer'
import { chatPreflight, deliverAndVerify, NOT_SUBMITTED_MESSAGE, withPaneLock, permissionFromPaneText } from '@/lib/chat-verify.mjs'
import { encodeProjectDirName, getAgentWorkingDir, parseJsonlLines, pageOfMessages, searchMessages, freshHookState } from '@/lib/chat-transcript.mjs'
import { approvalKindForProgram, needsPaneApprovalCard, cardWithPaneMenu } from '@/lib/pane-approval.mjs'
import { liveRuntime } from '@/lib/agent-runtime-kind.mjs'
import { remoteClientFor, remoteSessionExists, remoteProgramName, isRemoteAgent, type RemoteAgentClient, type RemoteTranscript } from '@/lib/remote-agent-client'
import { getAgent } from '@/lib/agent-registry'
import { agentActivity, remoteStates } from '@/services/shared-state'
import type { Agent } from '@/types/agent'

export type RemoteChatResult = { ok: true } | { ok: false; error: string; unreachable?: boolean }
type ChatAgent = Pick<Agent, 'id' | 'name' | 'deployment' | 'program'> & Partial<Pick<Agent, 'workingDirectory' | 'sessions' | 'preferences'>>

/** Why nothing can be typed now: the platform took the agent out of service before suspending its machine (F158) */
export function remoteStoppedReason(agent: Pick<Agent, 'name' | 'deployment'>): string | null {
  // English here, translated where it shows (lib/server-text.ts)
  return agent.deployment?.cloud?.status === 'stopped' ? `${agent.name} is stopped. Wake it, then send your message again.` : null
}

export async function sendRemoteChat(
  agent: Pick<Agent, 'id' | 'name' | 'deployment' | 'program'>,
  message: string,
  client?: RemoteAgentClient,
  answering = false
): Promise<RemoteChatResult> {
  // At once: a suspended machine would only time out
  const stopped = remoteStoppedReason(agent)
  if (stopped) return { ok: false, error: stopped }
  try {
    const remote = client ?? remoteClientFor(agent)
    const state = await remote.status()
    if (!remoteSessionExists(state)) return { ok: false, error: 'Agent session is not online' }
    // No program running in the session means its pane is a shell, which would run the text as a command
    const refusal = chatPreflight({ atShell: !state.running, paneText: await remote.capture(200), program: agent.program, answering })
    if (refusal) return { ok: false, error: refusal }
    const { submitted } = await withPaneLock(`remote:${agent.id}`, () => deliverAndVerify(message, {
      capture: () => remote.capture(200),
      deliver: () => remote.input(message, { literal: true, enter: true }),
      clear: (count: number) => remote.input('BSpace', { literal: false, enter: false, repeat: count }),
    }))
    return submitted ? { ok: true } : { ok: false, error: NOT_SUBMITTED_MESSAGE }
  } catch (err) {
    return { ok: false, unreachable: true, error: `The remote agent could not be reached: ${(err as Error).message}` }
  }
}

/** The answer to a card: one menu key, pressed as a person presses it (chat:permissionResponse) */
export async function sendRemoteKey(agent: Pick<Agent, 'id' | 'name' | 'deployment'>, key: string, client?: RemoteAgentClient): Promise<RemoteChatResult> {
  const stopped = remoteStoppedReason(agent)
  if (stopped) return { ok: false, error: stopped }
  try {
    const remote = client ?? remoteClientFor(agent)
    await withPaneLock(`remote:${agent.id}`, () => remote.input(key, { literal: true, enter: false }))
    return { ok: true }
  } catch (err) {
    return { ok: false, unreachable: true, error: `The remote agent could not be reached: ${(err as Error).message}` }
  }
}

// ---------- reading ----------

const ROTATE_QUIET_MS = 60_000
const TAIL_READ_MAX = 8 * 1024 * 1024 // the agent server's cap on one from= read

function isClaude(agent: Pick<Agent, 'program'>): boolean {
  try { return remoteProgramName(agent.program) === 'claude' } catch { return false }
}

const mtimeOf = (t: RemoteTranscript) => (typeof t.mtime === 'number' ? t.mtime : Date.parse(t.mtime)) || 0

/**
 * The agent's conversation: the newest .jsonl directly in its folder's project directory, named as Claude Code names
 * it (encodeProjectDirName, like resolveJsonlPathForDir). Without a folder, the newest in any project directory: the
 * machine is the agent's own. Subagent transcripts sit deeper and are never picked.
 */
export function newestTranscript(agent: ChatAgent, list: RemoteTranscript[]): RemoteTranscript | null {
  const dir = getAgentWorkingDir(agent)
  const re = dir
    ? new RegExp(`^\\.claude/projects/${encodeProjectDirName(dir)}/[^/]+\\.jsonl$`)
    : /^\.claude\/projects\/[^/]+\/[^/]+\.jsonl$/
  return list.filter(t => typeof t?.path === 'string' && re.test(t.path)).sort((a, b) => mtimeOf(b) - mtimeOf(a))[0] ?? null
}

/** The transcript text this host last read, per agent, so paging and search do not read it again */
const transcripts = new Map<string, { path: string; text: string; size: number }>()

async function readWhole(agent: ChatAgent, client: RemoteAgentClient, path: string) {
  // shortcut: a whole read, capped at 50 MB by the agent server; read a tail if long conversations make opening slow
  const text = await client.readTranscript(path)
  const entry = { path, text, size: Buffer.byteLength(text) }
  transcripts.set(agent.id, entry)
  return entry
}

/**
 * The card: the hook state the agent server accepted, then the pane when it may show a menu (the hook asks, the
 * heartbeat says waiting, an agent server without chat-state, or a program other than Claude Code). The pane is the
 * live truth; nothing here is kept as an authority.
 */
async function remoteHookState(agent: ChatAgent, client: RemoteAgentClient, features: string[]): Promise<Record<string, unknown> | null> {
  const hasState = isClaude(agent) && features.includes('chat-state')
  let state = hasState ? freshHookState(await client.chatState()) : null
  const asks = state?.status === 'permission_request' || state?.status === 'waiting_for_input'
  if ((!hasState || asks || remoteStates.get(agent.id)?.state === 'waiting') && needsPaneApprovalCard(state, approvalKindForProgram(agent.program))) {
    const pane = await client.capture(200).catch(() => '')
    const fromPane = pane ? permissionFromPaneText(pane, agent.program) : null
    if (fromPane) state = cardWithPaneMenu(state, fromPane)
  }
  return state
}

/** The chat:history data of a remote agent: the newest page of its conversation, and its card */
export async function remoteChatHistory(agent: ChatAgent, client: RemoteAgentClient = remoteClientFor(agent)) {
  const features = (await client.status()).features ?? []
  const hookState = await remoteHookState(agent, client, features).catch(() => null)
  const file = isClaude(agent) ? newestTranscript(agent, await client.listTranscripts()) : null
  if (!file) return { messages: [], hookState }
  const { text } = await readWhole(agent, client, file.path)
  const page = pageOfMessages(parseJsonlLines(text.split('\n'), Number.MAX_SAFE_INTEGER))
  return {
    messages: page.messages,
    hookState,
    conversationFile: file.path,
    lastModified: new Date(mtimeOf(file)).toISOString(),
    historyStart: page.start,
    hasMore: page.hasMore,
  }
}

async function allMessages(agent: ChatAgent, client: RemoteAgentClient, conversationFile?: string) {
  let entry = transcripts.get(agent.id)
  if (!entry || (conversationFile && entry.path !== conversationFile)) {
    const file = isClaude(agent) ? newestTranscript(agent, await client.listTranscripts()) : null
    if (!file) return null
    entry = await readWhole(agent, client, file.path)
  }
  return { path: entry.path, all: parseJsonlLines(entry.text.split('\n'), Number.MAX_SAFE_INTEGER) }
}

/** chat:historyPage for a remote agent, as getChatHistoryPage answers it */
export async function remoteChatHistoryPage(agent: ChatAgent, before: unknown, conversationFile: unknown, through?: number, client: RemoteAgentClient = remoteClientFor(agent)) {
  const end = Number(before)
  const read = Number.isInteger(end) && end > 0 && typeof conversationFile === 'string' ? await allMessages(agent, client, conversationFile) : null
  if (!read || read.path !== conversationFile) return { messages: [], start: 0, hasMore: false, before, conversationFile: read?.path ?? null }
  return { ...pageOfMessages(read.all, { end, through }), before: end, conversationFile: read.path }
}

/** chat:search for a remote agent */
export async function remoteChatSearch(agent: ChatAgent, query: string, client: RemoteAgentClient = remoteClientFor(agent)) {
  const read = await allMessages(agent, client)
  return searchMessages(read?.all ?? [], query)
}

// ---------- the poll ----------

type ChatSocket = { readyState: number; send: (data: string) => void }
export interface RemoteChatPoll { stop: () => void; tick: () => Promise<void> }
export interface RemoteChatTarget { chatClients?: Set<ChatSocket>; _remoteChat?: RemoteChatPoll }

export const REMOTE_CHAT_POLL_MS = 2000

/** Worth polling: the agent is in service and its machine beats (liveRuntime, as the listing reads it) */
export function remoteChatLive(agent: Agent): boolean {
  return !!liveRuntime(agent, { heartbeatTs: agentActivity.get(agent.id) })
}

/**
 * Start the poll of one remote agent's chat on its session state (once; a second call returns the running one). Each
 * tick: new transcript lines (from a byte offset when the agent server has transcript-from), a new conversation every
 * 5th tick, and the card. A tick does nothing while the agent is offline or stopped; with no chat socket left the poll
 * stops itself, and server.mjs stops it when the last one closes.
 */
export function startRemoteChatPoll(
  target: RemoteChatTarget,
  agentId: string,
  deps: { client?: RemoteAgentClient; getAgent?: (id: string) => Agent | null; intervalMs?: number; log?: (line: string) => void } = {}
): RemoteChatPoll {
  if (target._remoteChat) return target._remoteChat
  const lookup = deps.getAgent ?? ((id: string) => getAgent(id))
  const log = deps.log ?? ((line: string) => console.log(line))
  const known = transcripts.get(agentId) // read by the chat:history that came just before
  let path = known?.path ?? null
  let offset = known?.size ?? 0
  let features: string[] | null = null
  let lastHook: string | undefined
  let lastError = ''
  let ticks = 0
  let busy = false
  let client: RemoteAgentClient | null = deps.client ?? null

  const send = (frame: unknown) => {
    const data = JSON.stringify(frame)
    target.chatClients?.forEach(ws => { if (ws.readyState === 1) { try { ws.send(data) } catch { /* closed */ } } })
  }
  const pushHistory = async (agent: Agent, c: RemoteAgentClient) => {
    const history = await remoteChatHistory(agent, c)
    path = history.conversationFile ?? null
    offset = transcripts.get(agentId)?.size ?? 0
    lastHook = JSON.stringify(history.hookState)
    send({ type: 'chat:history', data: history })
  }
  const broadcastLines = (lines: string[]) => {
    const messages = lines.length ? parseJsonlLines(lines, 50) : []
    if (!messages.length) return
    send({ type: 'chat:messages', data: messages })
    // The browser drops its card when an assistant message arrives: send the live card again right behind it
    lastHook = undefined
  }
  // Complete lines only: the offset never passes the last newline, so a half-written line is read again whole
  const takeLines = (bytes: Buffer) => {
    const end = bytes.lastIndexOf(0x0a) + 1
    const from = offset
    // A line longer than one read can never complete: skip it rather than stall
    offset += end || (bytes.length >= TAIL_READ_MAX ? bytes.length : 0)
    const text = bytes.subarray(0, end).toString('utf8')
    const entry = transcripts.get(agentId)
    // Only onto the copy that ends where this read began (a chat:history in between read it whole again)
    if (entry && entry.path === path && entry.size === from) { entry.text += text; entry.size = offset }
    return text.split('\n').filter((l: string) => l.trim())
  }

  const tick = async () => {
    if (busy) return
    if (!target.chatClients?.size) return stop()
    const agent = lookup(agentId)
    if (!agent || !isRemoteAgent(agent) || !remoteChatLive(agent)) return
    busy = true
    try {
      const c = (client ??= remoteClientFor(agent))
      const claude = isClaude(agent)
      if (features === null || ticks % 5 === 0) {
        features = (await c.status()).features ?? []
        if (claude) {
          const list = await c.listTranscripts()
          const newest = newestTranscript(agent, list)
          const current = path ? list.find(t => t.path === path) : undefined
          if (newest && (!path || !current)) {
            await pushHistory(agent, c)
          } else if (newest && current && newest.path !== path) {
            // A new conversation (/clear): only once the watched one has gone quiet, so a busy sidechain does not flap
            if (mtimeOf(newest) > mtimeOf(current) && Date.now() - mtimeOf(current) >= ROTATE_QUIET_MS) {
              log(`[Chat] Conversation rotated for remote agent ${agent.name}`)
              await pushHistory(agent, c)
            }
          } else if (current && !features.includes('transcript-from') && current.size !== offset) {
            // An older agent server, without from= reads: the whole file again, at most every 5th tick, when it changed
            const before = offset
            const { text, size } = await readWhole(agent, c, current.path)
            if (size < before) await pushHistory(agent, c)
            else {
              offset = size
              broadcastLines(Buffer.from(text, 'utf8').subarray(before).toString('utf8').split('\n').filter((l: string) => l.trim()))
            }
          }
        }
      }
      ticks++
      if (claude && path && features.includes('transcript-from')) {
        const r = await c.readTranscriptFrom(path, offset)
        if (Number.isFinite(r.size) && r.size < offset) await pushHistory(agent, c) // rewritten in place
        else broadcastLines(takeLines(r.bytes))
      }
      const state = await remoteHookState(agent, c, features)
      const json = JSON.stringify(state)
      if (json !== lastHook) {
        lastHook = json
        send({ type: 'chat:hookState', data: state })
      }
      lastError = ''
    } catch (err) {
      client = deps.client ?? null // a token rotation or a new address: the next tick builds the client again
      const why = (err as Error).message
      if (why !== lastError) log(`[Chat] Remote chat poll for ${agentId}: ${why.slice(0, 160)}`)
      lastError = why
    } finally {
      busy = false
    }
  }

  const timer = setInterval(() => { void tick() }, deps.intervalMs ?? REMOTE_CHAT_POLL_MS)
  ;(timer as { unref?: () => void }).unref?.() // never keeps the process alive
  const stop = () => {
    clearInterval(timer)
    if (target._remoteChat === poll) delete target._remoteChat
    transcripts.delete(agentId)
  }
  const poll: RemoteChatPoll = { stop, tick }
  target._remoteChat = poll
  return poll
}
