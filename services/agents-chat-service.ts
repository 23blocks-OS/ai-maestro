/**
 * Agents Chat Service
 *
 * Business logic for reading agent conversations and sending messages.
 * Routes are thin wrappers that call these functions.
 */

import { agentParty, checkPolicy, holdForApproval } from '@/lib/policy-check'
import { policyDeniedResult } from '@/lib/policy'
import { getAgent } from '@/lib/agent-registry'
import { getRuntime } from '@/lib/agent-runtime'
import { isPaneAtBareShell, BARE_SHELL_MESSAGE } from '@/lib/pane-occupant'
import { deliverAndVerify, NOT_SUBMITTED_MESSAGE, withPaneLock, chatPreflight } from '@/lib/chat-verify.mjs'
import { paneSafeText } from '@/lib/pane-text.mjs'
import { typingHoldFor } from '@/lib/typing-guard'
import {
  enqueueForSession,
  shouldUseAdditionalContext,
  sanitizeForRawInject,
  wrapAsBracketedPaste,
} from '@/lib/meeting-inject-queue'
import { type ServiceResult, notFound, invalidRequest, missingField, operationFailed } from '@/services/service-errors'
// Shared transcript logic — single source of truth with server.mjs (do not fork;
// the underscore path-encoding bug had to be fixed in 3 copies once already)
import { resolveJsonlPath, parseJsonlLines, readHookState, encodeProjectDirName } from '@/lib/chat-transcript.mjs'
import { isRemoteAgent, remoteClientFor, type RemoteAgentClient } from '@/lib/remote-agent-client'
import { sendRemoteChat } from '@/lib/remote-agent-chat'
import type { Agent } from '@/types/agent'
import { withSpeaking, speakingEntries } from '@/lib/speaking-log.mjs'
import { linesBackward } from '@/lib/jsonl-backward.mjs'
import { pageLimit } from '@/lib/messageQueue'

/** Chat messages when the caller names no limit, and the most one call returns (limit 0: the whole transcript) */
const CHAT_PAGE_SIZE = 100
const CHAT_PAGE_MAX = 1000

/**
 * The newest transcript messages: lines are read from the end of the file until they parse into more
 * than `limit` messages (the oldest may be half of a message cut at the edge, and slice(-limit) drops
 * it), or reach back past `since`. limit <= 0 reads everything. Same parser as the chat (parseJsonlLines).
 */
export async function readTailMessages(filePath: string, limit: number, since?: string | null): Promise<any[]> {
  const sinceTime = since ? new Date(since).getTime() : NaN
  const lines: string[] = [] // newest first
  const parse = () => parseJsonlLines(lines.slice().reverse(), Number.MAX_SAFE_INTEGER)
  const enough = (msgs: any[]) => msgs.length > limit ||
    (Number.isFinite(sinceTime) && !!msgs[0]?.timestamp && new Date(msgs[0].timestamp).getTime() <= sinceTime)
  let target = 256
  for await (const { line } of linesBackward(filePath)) {
    lines.push(line)
    if (limit > 0 && lines.length >= target) {
      const msgs = parse()
      if (enough(msgs)) return msgs
      target *= 2
    }
  }
  return parse()
}

// ── Public Functions ────────────────────────────────────────────────────────

/**
 * Get messages from the agent's current conversation JSONL file.
 */
export async function getConversationMessages(
  agentId: string,
  options: { since?: string | null; limit?: unknown }
): Promise<ServiceResult<Record<string, unknown>>> {
  const agent = getAgent(agentId)
  if (!agent) {
    return notFound('Agent', agentId)
  }

  const { since } = options
  const limit = pageLimit(options.limit, CHAT_PAGE_SIZE, CHAT_PAGE_MAX)

  if (isRemoteAgent(agent)) return getRemoteConversationMessages(agent, { since, limit })

  const workingDir = agent.workingDirectory ||
                     agent.sessions?.[0]?.workingDirectory ||
                     agent.preferences?.defaultWorkingDirectory

  if (!workingDir) {
    return invalidRequest('Agent has no working directory configured')
  }

  // Find the current conversation JSONL (shared logic with server.mjs)
  const currentConversation = resolveJsonlPath(agent) // dispatches by program (claude / codex / grok / copilot)
  if (!currentConversation) {
    return {
      data: {
        success: true,
        messages: [],
        conversationFile: null,
        message: 'No conversation found for this project'
      },
      status: 200
    }
  }

  // Only the end of the file: a transcript can be hundreds of MB and this answers with `limit` messages
  const tail = await readTailMessages(currentConversation.path, limit, since)

  // The speaking side's turns (F100) join the conversation by time
  let messages: any[] = withSpeaking(tail, speakingEntries(agent.id))
  if (since) {
    const sinceTime = new Date(since).getTime()
    messages = messages.filter(m =>
      !m.timestamp || new Date(m.timestamp).getTime() > sinceTime
    )
  }

  const limitedMessages = messages.slice(-limit)

  // Read hook state file (shared logic with server.mjs)
  const hookState: any = readHookState(workingDir)

  // Capture tmux to detect prompts waiting for input
  let terminalPrompt: string | null = null
  let promptType: 'permission' | 'input' | null = null
  const hasOnlineSession = agent.sessions?.some((s: any) => s.status === 'online')
  if (hasOnlineSession) {
    const sessionName = agent.name || agent.alias
    if (sessionName) {
      try {
        const runtime = getRuntime()
        const stdout = await runtime.capturePane(sessionName, 40)
        const tmuxLines = stdout.trim().split('\n')
        const recentLines = tmuxLines.slice(-10)
        const recentText = recentLines.join('\n').toLowerCase()

        const isThinking = recentText.includes('elucidating') ||
                           recentText.includes('thinking') ||
                           recentText.includes('analyzing') ||
                           recentText.includes('generating') ||
                           recentText.includes('processing') ||
                           (recentText.includes('esc to interrupt') && !recentText.includes('esc to cancel'))

        if (!isThinking) {
          const separators: number[] = []

          for (let i = recentLines.length - 1; i >= 0; i--) {
            const line = recentLines[i].trim()
            if (line.match(/^[─╌═]{10,}$/)) {
              separators.push(i)
              if (separators.length === 2) break
            }
          }

          let promptContent: string[] = []
          if (separators.length === 2) {
            const [bottomSep, topSep] = separators
            promptContent = recentLines.slice(topSep + 1, bottomSep)
              .map(l => l.trim())
              .filter(l => l)
          }

          const promptText = promptContent.join('\n')
          const isOnlyInputPrompt = promptContent.length === 1 && promptContent[0].match(/^>\s*$/)

          const hasPermissionIndicator = promptContent.some(line =>
            line.startsWith('Do you want to') ||
            line.match(/^❯\s*\d+\./) ||
            line.match(/^\d+\.\s+(Yes|No|Type|Skip)/) ||
            line.startsWith('Esc to cancel')
          )

          if (hasPermissionIndicator && promptContent.length > 0) {
            terminalPrompt = promptText
            promptType = 'permission'
          } else if (isOnlyInputPrompt) {
            terminalPrompt = 'Ready for input'
            promptType = 'input'
          }
        }
      } catch {
        // Ignore tmux capture errors
      }
    }
  }

  return {
    data: {
      success: true,
      messages: limitedMessages,
      conversationFile: currentConversation.path,
      totalMessages: messages.length,
      lastModified: currentConversation.mtime.toISOString(),
      hookState,
      terminalPrompt,
      promptType
    },
    status: 200
  }
}

/** A remote agent works in /workspace in its machine unless its record names another folder */
export const REMOTE_DEFAULT_CWD = '/workspace'

/**
 * Pick the current Claude Code conversation from a remote agent's transcript list: the newest .jsonl directly in
 * .claude/projects/<encoded cwd>/. Codex, Gemini and the other programs are not read for remote agents yet.
 */
export function pickRemoteClaudeTranscript(
  list: { path: string; size: number; mtime: string | number }[],
  cwd: string
): { path: string; mtime: Date; size: number } | null {
  const dir = `.claude/projects/${encodeProjectDirName(cwd)}/`
  const found = list
    .filter(t => typeof t?.path === 'string' && t.path.startsWith(dir) && t.path.endsWith('.jsonl') && !t.path.slice(dir.length).includes('/'))
    .map(t => ({ path: t.path, mtime: new Date(t.mtime), size: Number(t.size) || 0 }))
    .filter(t => !Number.isNaN(t.mtime.getTime()))
    .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
  return found[0] || null
}

/**
 * The last transcript read per remote agent, kept while its path, mtime and size are unchanged: the chat polls
 * every few seconds and a transcript can be tens of MB. One entry per agent.
 */
const remoteTranscriptCache = new Map<string, { key: string; lines: string[] }>()

/** Read a remote transcript, or reuse the copy read at the same path, mtime and size. Exported for tests. */
export async function readRemoteTranscriptCached(
  agentId: string,
  remote: Pick<RemoteAgentClient, 'readTranscript'>,
  t: { path: string; mtime: Date; size: number }
): Promise<string[]> {
  const key = `${t.path}\u0000${t.mtime.getTime()}\u0000${t.size}`
  const hit = remoteTranscriptCache.get(agentId)
  if (hit && hit.key === key) return hit.lines
  const lines = (await remote.readTranscript(t.path)).split('\n')
  remoteTranscriptCache.set(agentId, { key, lines })
  return lines
}

/** The chat view of a remote agent, read through its API (Claude Code transcripts only) */
async function getRemoteConversationMessages(
  agent: Agent,
  { since, limit, client }: { since?: string | null; limit: number; client?: RemoteAgentClient }
): Promise<ServiceResult<Record<string, unknown>>> {
  try {
    const remote = client ?? remoteClientFor(agent)
    const current = pickRemoteClaudeTranscript(await remote.listTranscripts(), agent.workingDirectory || REMOTE_DEFAULT_CWD)
    if (!current) {
      return { data: { success: true, messages: [], conversationFile: null, message: 'No conversation found for this project' }, status: 200 }
    }
    const lines = await readRemoteTranscriptCached(agent.id, remote, current)
    let messages: any[] = withSpeaking(parseJsonlLines(lines, Number.MAX_SAFE_INTEGER), speakingEntries(agent.id))
    if (since) {
      const sinceTime = new Date(since).getTime()
      messages = messages.filter(m => !m.timestamp || new Date(m.timestamp).getTime() > sinceTime)
    }
    return {
      data: {
        success: true,
        messages: messages.slice(-limit),
        conversationFile: current.path,
        totalMessages: messages.length,
        lastModified: current.mtime.toISOString(),
        hookState: null,
        terminalPrompt: null,
        promptType: null,
      },
      status: 200,
    }
  } catch (err) {
    console.error(`[Chat Service] Remote agent ${agent.name}: transcript read failed: ${(err as Error).message}`)
    return operationFailed("read the remote agent's transcript", (err as Error).message)
  }
}

/**
 * Send a message to the agent's Claude session via tmux.
 */
/** Polls per send attempt, ~250ms apart: a TUI can take a moment to echo. */
const CHAT_VERIFY_POLLS = 12
const CHAT_POLL_INTERVAL_MS = 250
/** One retry. If a modal is holding the keyboard, a third try will not help. */
const CHAT_MAX_SENDS = 2

/** @deprecated import NOT_SUBMITTED_MESSAGE from '@/lib/chat-verify.mjs' */
export const CHAT_NOT_SUBMITTED_MESSAGE =
  'Your message reached the agent\'s input box but was never submitted — something in the ' +
  'terminal is holding the keyboard, usually a prompt or dialog waiting for an answer. ' +
  'Open this agent\'s terminal, clear whatever is waiting, and send again.'

export async function sendChatMessage(
  agentId: string,
  message: string,
  /** approved: the held message this send delivers (F118), its one pass through the policy check. answering: a person said it (chatPreflight) */
  opts: { approved?: string; answering?: boolean } = {}
): Promise<ServiceResult<Record<string, unknown>>> {
  if (!message || typeof message !== 'string') {
    return missingField('message')
  }
  // Voice transcripts, approved held messages and API callers type here: control characters would act as keys
  message = paneSafeText(message)

  const agent = getAgent(agentId)
  if (!agent) {
    return notFound('Agent', agentId)
  }

  // F042: like the dashboard chat, the sender is a person this host cannot name
  const from = { kind: 'person' as const }
  const to = agentParty(agent)
  let decision = checkPolicy(from, to, 'message', { approved: opts.approved })
  if (decision.effect === 'ask') decision = holdForApproval(decision, from, to, 'message', { path: 'chat', payload: { agentId, sessionName: agent.name || agent.alias, message } })
  if (!decision.allowed) return policyDeniedResult(decision)

  const sessionName = agent.name || agent.alias
  if (!sessionName) {
    return invalidRequest('Agent has no session name')
  }

  // A remote agent's pane is in its machine: the same checks and proof, through its API
  if (isRemoteAgent(agent)) {
    const r = await sendRemoteChat(agent, message, undefined, opts.answering)
    if (r.ok) return { data: { success: true, message: 'Message sent to session', sessionName, verified: true }, status: 200 }
    return r.unreachable ? operationFailed('reach the remote agent', r.error) : invalidRequest(r.error)
  }

  // The live tmux session decides, not the registry's stored list: that list is not refreshed for an existing agent,
  // so a running agent whose record had no sessions refused every message (and every file upload)
  const runtime = getRuntime()
  if (!(await runtime.sessionExists(sessionName))) {
    return invalidRequest('Agent session is not online')
  }

  // `online` means the tmux session EXISTS, not that an agent is running in it.
  // Without this guard a pane sitting at a shell prompt accepts the message and
  // bash executes it — reported on a fresh install (#426) as
  // "Steve: command not found".
  // and Enter on a live permission menu answers it: the same check the dashboard chat makes (lib/chat-verify)
  const paneText = (await Promise.resolve(runtime.capturePane?.(sessionName, 200)).catch(() => '')) || ''
  const refusal = chatPreflight({ atShell: await isPaneAtBareShell(sessionName), paneText, program: agent.program, answering: opts.answering })
  if (refusal) {
    console.warn(`[Chat Service] Refusing to send to ${sessionName}: ${refusal.slice(0, 60)}`)
    return invalidRequest(refusal)
  }

  const { submitted } = await withPaneLock(sessionName, async () => {
    await runtime.cancelCopyMode(sessionName)

    // Type it, then PROVE it was submitted — shared with the chat path, see
    // lib/chat-verify. Delivery stays local because this path types through the
    // runtime abstraction its tests mock, while the chat path pastes via a tmux
    // buffer. Both are legitimate; the proof is what had to stop being duplicated.
    return deliverAndVerify(message, {
      capture: () => runtime.capturePaneRaw(sessionName),
      deliver: () => runtime.sendKeys(sessionName, message, { literal: true, enter: true }),
      clear: (count: number) => runtime.repeatKey(sessionName, 'BSpace', count),
      enter: () => runtime.sendKeys(sessionName, 'Enter'),
    })
  })

  if (submitted) {
    return {
      data: { success: true, message: 'Message sent to session', sessionName, verified: true },
      status: 200,
    }
  }

  console.warn(`[Chat Service] ${sessionName}: typed but never submitted`)
  return invalidRequest(NOT_SUBMITTED_MESSAGE)
}

const heldBack = (sessionName: string, why: string) => {
  console.warn(`[Meeting Inject] Not typed into ${sessionName}: ${why}`)
  return invalidRequest(`Not sent to ${sessionName}: ${why}`)
}

/**
 * Inject a meeting prompt into an agent's session.
 *
 * Hybrid dispatch:
 * - If the agent's program supports additionalContext (feature-gated),
 *   the text is queued and a wake-ping ("." + Enter) is sent so the hook
 *   drains the queue on the next idle_prompt.
 * - Otherwise, legacy path: sanitize + bracketed-paste + send-keys.
 */
export async function injectMeetingPrompt(
  params: { agentId?: string; agentName?: string; injection: string }
): Promise<ServiceResult<Record<string, unknown>>> {
  const { injection } = params
  if (!injection) {
    return missingField('injection')
  }

  // Resolve agent
  let agent = params.agentId ? getAgent(params.agentId) : null
  if (!agent && params.agentName) {
    // Search by name in registry
    const { getAgentByName } = await import('@/lib/agent-registry')
    agent = getAgentByName(params.agentName)
  }
  if (!agent) {
    return notFound('Agent', params.agentId || params.agentName || 'unknown')
  }

  const sessionName = agent.name || agent.alias
  if (!sessionName) {
    return invalidRequest('Agent has no session name')
  }

  const runtime = getRuntime()
  const exists = await runtime.sessionExists(sessionName)
  if (!exists) {
    return invalidRequest(`Session ${sessionName} is not active`)
  }

  // Determine program for kind detection
  const program = (agent as any).program || agent.name

  if (shouldUseAdditionalContext(program)) {
    // ── Queue path: enqueue + wake-ping ─────────────────────────────
    // "." wakes Claude Code (bare Enter is a no-op); hook drains on next turn
    const held = await withPaneLock(sessionName, async () => {
      const why = await typingHoldFor(sessionName, program)
      if (why) return why
      enqueueForSession(sessionName, injection)
      await runtime.cancelCopyMode(sessionName)
      await runtime.sendKeys(sessionName, '.', { literal: true, enter: true })
      return null
    })
    if (held) return heldBack(sessionName, held)

    console.log(`[Meeting Inject] Queued for ${sessionName} (additionalContext path)`)
    return {
      data: { success: true, queued: true, sessionName },
      status: 200
    }
  }

  // Same guard as the chat path: a meeting prompt typed into a shell is
  // executed, not read.
  if (await isPaneAtBareShell(sessionName)) {
    console.warn(`[Meeting Inject] Refusing to inject into ${sessionName}: pane is at a bare shell`)
    return invalidRequest(BARE_SHELL_MESSAGE)
  }

  // ── Legacy path: sanitize + bracketed paste + send-keys ───────────
  const safe = wrapAsBracketedPaste(sanitizeForRawInject(injection))
  const held = await withPaneLock(sessionName, async () => {
    const why = await typingHoldFor(sessionName, program)
    if (why) return why
    await runtime.cancelCopyMode(sessionName)
    await runtime.sendKeys(sessionName, safe, { literal: true, enter: true })
    return null
  })
  if (held) return heldBack(sessionName, held)

  console.log(`[Meeting Inject] Injected into ${sessionName} (legacy send-keys path)`)
  return {
    data: { success: true, injected: true, sessionName },
    status: 200
  }
}
