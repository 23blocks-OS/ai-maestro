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
import { chatPreflight, deliverAndVerify, NOT_SUBMITTED_MESSAGE, withPaneLock, permissionFromPaneText, cardFromPaneText, answerKeyAllowed, cardIdentity, cardStillCurrent, CARD_CHANGED_MESSAGE, answerArrowMenu } from '@/lib/chat-verify.mjs'
import { encodeProjectDirName, getAgentWorkingDir, parseJsonlLines, pageOfMessages, searchMessages, freshHookState } from '@/lib/chat-transcript.mjs'
import { approvalKindForProgram, needsPaneApprovalCard, cardWithPaneMenu } from '@/lib/pane-approval.mjs'
import { liveRuntime } from '@/lib/agent-runtime-kind.mjs'
import { typeLoginCode } from '@/lib/pane-login.mjs'
import { remoteClientFor, remoteSessionExists, remoteProgramName, isRemoteAgent, type RemoteAgentClient, type RemoteAgentError, type RemoteTranscript } from '@/lib/remote-agent-client'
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
      enter: () => remote.input('Enter', { literal: false, enter: false }),
    }))
    return submitted ? { ok: true } : { ok: false, error: NOT_SUBMITTED_MESSAGE }
  } catch (err) {
    return { ok: false, unreachable: true, error: `The remote agent could not be reached: ${(err as Error).message}` }
  }
}

/** The answer to a card: one menu key, pressed as a person presses it (chat:permissionResponse) */
const ANSWER_SETTLE_MS = 500
export const NO_MENU_MESSAGE = 'No question or menu is on the agent\'s screen now, so the key was not sent.'

export async function sendRemoteKey(agent: Pick<Agent, 'id' | 'name' | 'deployment' | 'program'>, key: string, client?: RemoteAgentClient, cardId?: string): Promise<RemoteChatResult> {
  const stopped = remoteStoppedReason(agent)
  if (stopped) return { ok: false, error: stopped }
  try {
    const remote = client ?? remoteClientFor(agent)
    // A card the browser still shows may be over: press the key only while the pane shows a menu, or it is typed as text
    const pressed = await withPaneLock(`remote:${agent.id}`, async () => {
      const pane = await remote.capture(200)
      if (!answerKeyAllowed(pane, key, agent.program)) return false
      // The tapped card must still be the question on screen (as locally, in sendPermissionResponse)
      if (cardId) {
        const hook = isClaude(agent) ? freshHookState(await Promise.resolve().then(() => remote.chatState()).catch(() => null)) : null
        if (!cardStillCurrent(cardId, hook, permissionFromPaneText(pane, agent.program))) return 'changed'
      }
      // A menu without numbers takes Up/Down and Enter, never a digit (as locally)
      if (key !== 'Escape' && permissionFromPaneText(pane, agent.program)?.answerBy === 'arrows') {
        return answerArrowMenu(key, {
          capture: () => remote.capture(200),
          press: (k: string) => remote.input(k, { literal: false, enter: false }),
        }, pane)
      }
      await remote.input(key, { literal: key !== 'Escape', enter: false })
      await new Promise((r) => setTimeout(r, ANSWER_SETTLE_MS)) // the next tap sees the redrawn screen (as locally)
      return true
    })
    if (typeof pressed === 'object') return pressed
    return pressed === true ? { ok: true } : { ok: false, error: pressed === 'changed' ? CARD_CHANGED_MESSAGE : NO_MENU_MESSAGE }
  } catch (err) {
    return { ok: false, unreachable: true, error: `The remote agent could not be reached: ${(err as Error).message}` }
  }
}

/** The code from the Claude Code sign-in page (the login card), typed as locally (typeLoginCode) through /api/input */
export async function sendRemoteLoginCode(agent: Pick<Agent, 'id' | 'name' | 'deployment' | 'program'>, code: unknown, cardId?: string, client?: RemoteAgentClient): Promise<RemoteChatResult & { signedIn?: boolean }> {
  const stopped = remoteStoppedReason(agent)
  if (stopped) return { ok: false, error: stopped }
  try {
    const remote = client ?? remoteClientFor(agent)
    const result = await withPaneLock(`remote:${agent.id}`, () => typeLoginCode(code, cardId, {
      capture: () => remote.capture(200),
      type: (text: string) => remote.input(text, { literal: true, enter: false }),
      press: (key: string, repeat?: number) => remote.input(key, { literal: false, enter: false, ...(repeat && { repeat }) }),
    }))
    return result.ok ? { ok: true, signedIn: result.signedIn } : { ok: false, error: result.error ?? '' }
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

/**
 * The conversation this host last read, per agent, as parsed messages, so paging and search do not read or parse it
 * again. `size` is the bytes of complete lines (where the poll reads on). Dropped past CACHE_MAX: paging reads again.
 */
type Cached = { path: string; size: number; all: Record<string, unknown>[]; keys: Set<string> }
const transcripts = new Map<string, Cached>()
export const CACHE_MAX = 50 * 1024 * 1024

/** The browsers' own duplicate key (ChatView messageKey): uuid, else type, time and the start of the text */
const keyOf = (m: Record<string, unknown>) => String(m.uuid || `${m.type}|${m.timestamp}|${JSON.stringify(m.message ?? m.text ?? '').slice(0, 120)}`)

/** Add messages to an agent's copy once each; drop the copy when it grows past CACHE_MAX */
function addToCache(agentId: string, path: string, size: number, messages: Record<string, unknown>[]) {
  const entry = transcripts.get(agentId)
  if (!entry || entry.path !== path) return
  for (const m of messages) {
    const k = keyOf(m)
    if (!entry.keys.has(k)) { entry.keys.add(k); entry.all.push(m) }
  }
  entry.size = Math.max(entry.size, size)
  if (entry.size > CACHE_MAX) transcripts.delete(agentId)
}

async function readWhole(agent: ChatAgent, client: RemoteAgentClient, path: string): Promise<Cached> {
  // shortcut: a whole read, capped at 50 MB by the agent server and the client; read a tail if long conversations make opening slow
  const text = await client.readTranscript(path)
  // Complete lines only: a half-written last line is read whole by the poll, from `size` on
  const complete = text.slice(0, text.lastIndexOf('\n') + 1)
  const all = parseJsonlLines(complete.split('\n'), Number.MAX_SAFE_INTEGER) as Record<string, unknown>[]
  const entry: Cached = { path, size: Buffer.byteLength(complete), all, keys: new Set(all.map(keyOf)) }
  if (entry.size <= CACHE_MAX) transcripts.set(agent.id, entry)
  return entry
}

/**
 * The card: the hook state the agent server accepted, then the pane when it may show a menu (the hook asks, the
 * heartbeat says waiting, an agent server without chat-state, or a program other than Claude Code) or when `look`
 * asks for it: /login opens its screens with no hook event. The pane is the live truth; nothing here is kept as an
 * authority.
 */
async function remoteHookState(agent: ChatAgent, client: RemoteAgentClient, features: string[], look: boolean): Promise<Record<string, unknown> | null> {
  const hasState = isClaude(agent) && features.includes('chat-state')
  let state = hasState ? freshHookState(await client.chatState()) : null
  const raw = state
  const asks = state?.status === 'permission_request' || state?.status === 'waiting_for_input'
  if ((look || !hasState || asks || remoteStates.get(agent.id)?.state === 'waiting') && needsPaneApprovalCard(state, approvalKindForProgram(agent.program))) {
    const pane = await client.capture(200).catch(() => '')
    const fromPane = pane ? cardFromPaneText(pane, agent.program) : null // a menu, or Claude Code's sign-in screen
    if (fromPane) state = cardWithPaneMenu(state, fromPane)
  }
  return state?.status === 'permission_request' ? { ...state, cardId: cardIdentity(raw, state) } : state
}

/** The chat:history data of a remote agent: the newest page of its conversation, and its card */
export async function remoteChatHistory(agent: ChatAgent, client: RemoteAgentClient = remoteClientFor(agent)) {
  // A stopped agent's machine may be suspended: answer at once instead of waiting for a timeout
  if (remoteStoppedReason(agent)) return { messages: [], hookState: null }
  const features = (await client.status()).features ?? []
  const hookState = await remoteHookState(agent, client, features, true).catch(() => null)
  const file = isClaude(agent) ? newestTranscript(agent, await client.listTranscripts()) : null
  if (!file) return { messages: [], hookState }
  const { all } = await readWhole(agent, client, file.path)
  const page = pageOfMessages(all)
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
    if (remoteStoppedReason(agent)) return null
    const file = isClaude(agent) ? newestTranscript(agent, await client.listTranscripts()) : null
    if (!file) return null
    entry = await readWhole(agent, client, file.path)
  }
  return { path: entry.path, all: entry.all }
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
export interface RemoteChatPoll { stop: () => void; tick: () => Promise<void>; resendCard: () => void }
export interface RemoteChatTarget { chatClients?: Set<ChatSocket>; _remoteChat?: RemoteChatPoll }

export const REMOTE_CHAT_POLL_MS = 2000
const MAX_SKIP_TICKS = 15 // with 2 s ticks: one tick in about 30 s while the machine keeps failing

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
  let paneCard = false
  let lastError = ''
  let ticks = 0
  let busy = false
  let stopped = false
  let errors = 0
  let skip = 0
  let client: RemoteAgentClient | null = deps.client ?? null

  const send = (frame: unknown) => {
    const data = JSON.stringify(frame)
    target.chatClients?.forEach(ws => { if (ws.readyState === 1) { try { ws.send(data) } catch { /* closed */ } } })
  }
  const pushHistory = async (agent: Agent, c: RemoteAgentClient) => {
    const history = await remoteChatHistory(agent, c)
    if (stopped) return
    path = history.conversationFile ?? null
    offset = transcripts.get(agentId)?.size ?? 0
    lastHook = JSON.stringify(history.hookState)
    paneCard = history.hookState?.source === 'pane'
    send({ type: 'chat:history', data: history })
  }
  const broadcast = (messages: Record<string, unknown>[]) => {
    if (!messages.length) return
    send({ type: 'chat:messages', data: messages.slice(-50) })
    // The browser drops its card when an assistant message arrives: send the live card again right behind it
    lastHook = undefined
  }
  // Complete lines only: the offset never passes the last newline, so a half-written line is read again whole
  const takeLines = (bytes: Buffer) => {
    const end = bytes.lastIndexOf(0x0a) + 1
    // A line longer than one read can never complete: skip it rather than stall
    offset += end || (bytes.length >= TAIL_READ_MAX ? bytes.length : 0)
    const lines = bytes.subarray(0, end).toString('utf8').split('\n').filter((l: string) => l.trim())
    const messages = lines.length ? parseJsonlLines(lines, Number.MAX_SAFE_INTEGER) as Record<string, unknown>[] : []
    if (path) addToCache(agentId, path, offset, messages)
    return messages
  }
  // The client is built again only when the token or the record may have changed, not on every failure
  const rebuilds = (err: unknown) => {
    const e = err as RemoteAgentError
    return e?.code === 'token' || e?.code === 'config' || (e?.code === 'http' && (e.status === 401 || e.status === 403))
  }

  const tick = async () => {
    if (busy || stopped) return
    if (!target.chatClients?.size) return stop()
    if (skip > 0) { skip--; return } // backing off after errors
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
            const known = transcripts.get(agentId)?.keys
            const before = offset
            const whole = await readWhole(agent, c, current.path)
            if (stopped) return
            if (whole.size < before) await pushHistory(agent, c)
            else {
              offset = whole.size
              broadcast(known ? whole.all.filter(m => !known.has(keyOf(m))) : whole.all)
            }
          }
        }
      }
      ticks++
      if (claude && path && features.includes('transcript-from')) {
        const r = await c.readTranscriptFrom(path, offset)
        if (stopped) return
        if (Number.isFinite(r.size) && r.size < offset) await pushHistory(agent, c) // rewritten in place
        else broadcast(takeLines(r.bytes))
      }
      // Every 5th tick, and every tick while a card read from the pane is up, so it goes when its screen goes
      const state = await remoteHookState(agent, c, features, paneCard || ticks % 5 === 1)
      paneCard = state?.source === 'pane'
      const json = JSON.stringify(state)
      if (json !== lastHook && !stopped) {
        lastHook = json
        send({ type: 'chat:hookState', data: state })
      }
      lastError = ''
      errors = 0
    } catch (err) {
      if (rebuilds(err)) client = deps.client ?? null
      // After 3 failures in a row, one tick in 2, 4, 8, then 15 (about 30 s): a machine that went away is not hammered
      errors++
      if (errors >= 3) skip = Math.min(2 ** (errors - 2), MAX_SKIP_TICKS) - 1
      const why = (err as Error).message
      if (why !== lastError) log(`[Chat] Remote chat poll for ${agentId}: ${why.slice(0, 160)}`)
      lastError = why
    } finally {
      busy = false
      // A tick that ended after stop() leaves nothing behind
      if (stopped) transcripts.delete(agentId)
    }
  }

  const timer = setInterval(() => { void tick() }, deps.intervalMs ?? REMOTE_CHAT_POLL_MS)
  ;(timer as { unref?: () => void }).unref?.() // never keeps the process alive
  const stop = () => {
    stopped = true
    clearInterval(timer)
    if (target._remoteChat === poll) delete target._remoteChat
    transcripts.delete(agentId)
  }
  const poll: RemoteChatPoll = { stop, tick, resendCard: () => { lastHook = undefined } }
  target._remoteChat = poll
  return poll
}
