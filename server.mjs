import { createServer } from 'http'
import { claimPtySize } from './lib/pty-size.mjs'
import { parse } from 'url'
import { WebSocketServer } from 'ws'
import WebSocket from 'ws'
import pty from 'node-pty'
import os from 'os'
import fs from 'fs'
import path from 'path'
import { getHostById, getLocalIPs, isSelf, getHosts as getConfiguredHosts, getSelfAliases } from './lib/hosts-config-server.mjs'
import { createOriginGuard, buildKnownHostnames, parseTrustedOrigins } from './lib/origin-guard.mjs'
import { installPeerTokens, parsePeerPath, forwardToPeer } from './lib/peer-calls.mjs'
import { createAccessGate, accessPage, unavailablePage, parseForm, cookieHeader, clearCookieHeader, safeNext, isSecure, wantsPage, insecurePage, tokenTransportSafe, hostAuthHeaders, ACCESS_PATH, LOGOUT_PATH, PAIR_PATH, SUBJECT_HEADER, HEALTH_FULL_HEADER, MESH_OK_HEADER, MESH_OK_WHY, CLIENT_ADDRESS_HEADER, claimedAgent, stripInternalHeaders, setInternalHeader, isLoopback } from './lib/access-token.mjs'
import { verifierDeclared } from './lib/modules.mjs'
import { paneSafeText } from './lib/pane-text.mjs'
import { hostHints } from './lib/host-hints-server.mjs'
import { cerebellumOf } from './lib/agent-brain.mjs'
import { resolveBindHost } from './lib/bind-host.mjs'
import { compressJson } from './lib/json-compression.mjs'
// Grok Build / Codex keep approval prompts in the terminal only; parse them from the pane.
import { approvalKindForProgram, chatCardForState } from './lib/pane-approval.mjs'
import { deliverAndVerify, NOT_SUBMITTED_MESSAGE, withPaneLock, chatPreflight, paneShowsPermission, permissionFromPaneText, cardFromPaneText, answerKeyAllowed, PERMISSION_PENDING_MESSAGE, cardIdentity, cardStillCurrent, CARD_CHANGED_MESSAGE, answerArrowMenu } from './lib/chat-verify.mjs'
import { isValidSessionName } from './lib/tmux-safe.mjs'
import { memberRefusal, memberSocketRefusal, closeKeys, serveAsMember } from './lib/member-access.mjs'
import { accessKind, recordAccess } from './lib/access-log.mjs'
import { protocolFrame, chatFrameFailure, addChatClient, sweepChatClients, endTerminal, readWhenReady } from './lib/term-socket.mjs'
// F026 Phase 0: every tmux call in this file goes through lib/tmux-runtime.mjs
// (argv only, target validated there). tests/no-shell-tmux.test.ts fails if a
// shell-string or direct child_process call to tmux comes back.
import * as tmuxRt from './lib/tmux-runtime.mjs'
import { loginCardFromPane, typeLoginCode } from './lib/pane-login.mjs'
import {
  resolveJsonlPath,
  searchMessages,
  getAgentWorkingDir,
  parseJsonlLines,
  pageOfMessages,
  readHookState,
  hookStateFilePath,
} from './lib/chat-transcript.mjs'
import { linesForwardSync } from './lib/jsonl-backward.mjs'
import { withSpeaking, speakingEntries } from './lib/speaking-log.mjs'
import { askUserQuestionIn } from './lib/question-state.mjs'
// F004 Phase 2: a codex agent has no AI Maestro hook, so its live "working"
// indicator is derived from the turn-lifecycle events in its own transcript.
import { codexLiveStatus, codexLiveStatusFromFile } from './lib/transcript-codex.mjs'
import { copilotLiveStatus, copilotLiveStatusFromFile, copilotPendingAskUser, copilotPendingAskUserFromFile, askUserCard, isCopilotAgent } from './lib/transcript-copilot.mjs'
const isCodexProgram = (agent) => (agent?.program || '').toLowerCase().includes('codex')
import {
  getOrCreateStreamSession,
  getStreamSession,
  destroyAllStreamSessions,
} from './lib/streaming-runtime.mjs'
import { resumableSessionId, claimStart, releaseStart, canStart, isRemoteDeployment } from './lib/agent-runtime-kind.mjs'
import {
  sessionActivity,
  terminalSessions,
  statusSubscribers,
  broadcastStatusUpdate,
  broadcastChatEvent,
  observedExpired,
  peerActivity,
  peerAgents,
  peerSessions,
  peerSnapshots,
  peerPeople,
  peerWorldEvents,
  peerFeed
} from './services/shared-state-bridge.mjs'
import { createMesh } from './lib/mesh-sync.mjs'

// =============================================================================
// GLOBAL ERROR HANDLERS - Must be first to catch all errors
// =============================================================================
// These handlers prevent the server from crashing on unhandled errors.
// On Ubuntu 24.04 and other Linux systems, native modules (node-pty, cozo-node)
// can occasionally throw errors that would otherwise crash the process.

process.on('uncaughtException', (error, origin) => {
  console.error(`[CRASH-GUARD] Uncaught exception from ${origin}:`)
  console.error(error)

  // Log to file for debugging
  const crashLogPath = path.join(process.cwd(), 'logs', 'crash.log')
  const timestamp = new Date().toISOString()
  const logEntry = `[${timestamp}] Uncaught exception (${origin}):\n${error.stack || error}\n\n`

  try {
    fs.appendFileSync(crashLogPath, logEntry)
  } catch (fsError) {
    // Ignore file write errors
  }

  // Don't exit - allow the server to continue running
  // Only exit for truly fatal errors
  if (error.code === 'EADDRINUSE' || error.code === 'EACCES') {
    console.error('[CRASH-GUARD] Fatal error, exiting...')
    process.exit(1)
  }
})

process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRASH-GUARD] Unhandled promise rejection:')
  console.error('Reason:', reason)

  // Log to file for debugging
  const crashLogPath = path.join(process.cwd(), 'logs', 'crash.log')
  const timestamp = new Date().toISOString()
  const logEntry = `[${timestamp}] Unhandled rejection:\n${reason?.stack || reason}\n\n`

  try {
    fs.appendFileSync(crashLogPath, logEntry)
  } catch (fsError) {
    // Ignore file write errors
  }

  // Don't exit - allow the server to continue running
})

// Catch SIGPIPE errors (common on Linux when clients disconnect abruptly)
process.on('SIGPIPE', () => {
  console.log('[CRASH-GUARD] SIGPIPE received (client disconnected), ignoring')
})

// =============================================================================

const dev = process.env.NODE_ENV !== 'production'
// The version this process started with: a deploy changes version.json before the restart (Doctor app-version)
try { process.env.AIM_RUNNING_VERSION = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'version.json'), 'utf8')).version } catch {}
const hostname = resolveBindHost() // 0.0.0.0 allows network access; HOSTNAME overrides it (see lib/bind-host.mjs)
const port = parseInt(process.env.PORT || '23000', 10)

// Server mode: 'full' (default) = Next.js + UI, 'headless' = API-only (no Next.js)
const MAESTRO_MODE = process.env.MAESTRO_MODE || 'full'

// Global logging master switch - set ENABLE_LOGGING=true to enable all logging
const globalLoggingEnabled = process.env.ENABLE_LOGGING === 'true'

// Session state management
// sessionActivity, terminalSessions, statusSubscribers, broadcastStatusUpdate
// are imported from shared-state-bridge.mjs (backed by globalThis._sharedState)
const idleTimers = new Map() // sessionName -> { timer, wasActive }

// Idle threshold in milliseconds (30 seconds)
const IDLE_THRESHOLD_MS = 30 * 1000

// PTY cleanup grace period (30 seconds)
const PTY_CLEANUP_GRACE_MS = 30 * 1000

// Periodic orphaned PTY cleanup interval (5 minutes)
const ORPHAN_CLEANUP_INTERVAL_MS = 5 * 60 * 1000

/**
 * Safely kill a PTY process
 * Based on node-pty best practices from GitHub issues #333, #382
 *
 * Key learnings:
 * - Use ptyProcess.kill() first (not process.kill)
 * - Wrap in try-catch because killing already-dead process throws
 * - Use SIGKILL as fallback after timeout
 * - Process group kill (-pid) is unreliable with node-pty
 *
 * @returns true if kill was attempted, false if process was already dead
 */
function killPtyProcess(ptyProcess, sessionName, alreadyExited = false) {
  if (!ptyProcess) {
    return false
  }

  // If process already exited via onExit, don't try to kill again
  if (alreadyExited) {
    console.log(`[PTY] Skipping kill for ${sessionName} - already exited`)
    return true
  }

  const pid = ptyProcess.pid
  if (!pid) {
    return false
  }

  console.log(`[PTY] Killing PTY for ${sessionName} (pid: ${pid})`)

  // Method 1: Use node-pty's kill() - recommended approach
  // This properly handles the underlying PTY cleanup
  try {
    ptyProcess.kill()
    console.log(`[PTY] Sent SIGTERM to ${sessionName} via ptyProcess.kill()`)
  } catch (e) {
    // Process might already be dead - this is expected
    console.log(`[PTY] ptyProcess.kill() failed for ${sessionName}: ${e.message}`)
  }

  // Schedule a SIGKILL as a fallback if SIGTERM didn't work
  // This ensures we don't leave zombie processes
  setTimeout(() => {
    try {
      // Check if process still exists (signal 0 just checks existence)
      process.kill(pid, 0)
      // Still alive after 3 seconds, force kill
      console.log(`[PTY] Force killing ${sessionName} (pid: ${pid}) - SIGTERM didn't work`)
      try {
        ptyProcess.kill('SIGKILL')
      } catch (e) {
        // Fallback to process.kill if ptyProcess.kill fails
        try { process.kill(pid, 'SIGKILL') } catch (e2) {}
      }
    } catch (e) {
      // Process doesn't exist anymore - good!
    }
  }, 3000)

  return true
}

// =============================================================================
// CHAT PROTOCOL HELPERS — getChatHistory, JSONL watcher, broadcast updates
// =============================================================================

// resolveJsonlPath / parseJsonlLines / readHookState now live in
// lib/chat-transcript.mjs (shared with the TypeScript services — do not fork).

/**
 * Get chat history for a session (messages + hookState).
 * Called on chat:requestHistory.
 */
async function getChatHistory(sessionName, agentId) {
  const { getAgent, getAgentByName } = await import('./lib/agent-registry.ts')
  // Try agentId first, fall back to sessionName (remote hosts won't have the local agentId)
  const agent = (agentId && getAgent(agentId)) || getAgentByName(sessionName)
  if (!agent) {
    return { messages: [], hookState: null }
  }
  // F160: a remote agent's conversation and card are on its machine; the same frames, read through its API
  if (isRemoteDeployment(agent)) return (await import('./lib/remote-agent-chat.ts')).remoteChatHistory(agent)

  const file = resolveJsonlPath(agent)
  if (!file) {
    return { messages: [], hookState: null }
  }

  // Codex and Copilot also read their live status from the lines, so they need the whole list
  const lines = isCodexProgram(agent) || isCopilotAgent(agent) ? [...linesForwardSync(file.path)] : linesForwardSync(file.path)
  // The newest page, counted in conversation messages (tool calls do not use it up); older pages
  // come from getChatHistoryPage. historyStart is where this page begins, the cursor for the next one.
  // The speaking side's turns (F100) join the conversation by time, so the chat has no holes
  const page = pageOfMessages(withSpeaking(parseJsonlLines(lines, Number.MAX_SAFE_INTEGER), speakingEntries(agent.id)))
  const messages = page.messages

  const workingDir = getAgentWorkingDir(agent)
  let hookState = readHookState(workingDir)
  const program = isCopilotAgent(agent) ? 'copilot' : agent.program
  const approvalKind = approvalKindForProgram(program)
  {
    const st = terminalSessions.get(sessionName)
    if (st) st._program = program
  }

  // F004 Phase 2: codex has no hook-written state. Derive its live "working"
  // pulse from the turn-lifecycle events in the transcript we just parsed.
  // 'working' → an amber indicator; anything else falls through to ChatView's
  // message heuristic (last message ⇒ idle).
  if (isCodexProgram(agent)) {
    hookState = codexLiveStatus(lines) === 'working' ? { status: 'working', source: 'codex' } : null
  }
  // F038: Copilot has no AI Maestro hook either; its events.jsonl says whether a turn is open.
  // The approval card (below) still comes from the pane, which replaces this when a menu is up.
  if (isCopilotAgent(agent)) {
    hookState = copilotLiveStatus(lines, { ageMs: Date.now() - file.mtime.getTime() }) === 'working'
      ? { status: 'working', source: 'copilot' }
      : null
    // #664: an open ask_user is a wait for the person, not work. The pane has no menu for it, so the card
    // comes from the event log (a pane menu, if one is up, still replaces this below).
    const ask = copilotPendingAskUser(lines)
    if (ask) hookState = askUserCard(ask)
  }

  // If the file no longer has permission_request but the server remembers one,
  // serve the remembered one — this is what keeps a pending approval visible
  // across a tab switch, when the component unmounts and remounts.
  //
  // But only if the pane still shows the prompt. The remembered state is cleared
  // only when a new assistant message arrives, so a false positive would pin a
  // permission card in the chat forever — which is exactly what people report as
  // "that question panel is back again". The pane is the ground truth.
  const rawHookState = hookState // which question the card answers (cardIdentity)
  if (approvalKind) {
    // Grok / Codex: the pane is the only source of the menu (options + keys), and
    // it is live truth. A hook permission_request without options is replaced by
    // the pane card; with no menu on the pane nothing is resurrected from cache.
    const fromPane = detectPermissionFromPane(sessionName, program)
    const sessionState = terminalSessions.get(sessionName)
    if (fromPane) {
      hookState = fromPane
      if (sessionState) sessionState._lastPermission = fromPane
    } else if (sessionState?._lastPermission) {
      sessionState._lastPermission = null
    }
  } else if (hookState?.status === 'permission_request') {
    // Claude Code: the hook's report has no options. Without this a chat that reconnects during a
    // pending question (a tab switch to the terminal) showed its text with no buttons.
    hookState = chatCardFromHookState(sessionName, hookState, program, approvalKind)
  } else {
    const sessionState = terminalSessions.get(sessionName)
    if (sessionState?._lastPermission) {
      if (isAgentAtPermissionPrompt(sessionName)) {
        hookState = sessionState._lastPermission
      } else {
        console.log(`[Chat] ${sessionName}: dropping stale permission card — pane shows no prompt`)
        sessionState._lastPermission = null
      }
    }
  }

  if (hookState?.status === 'permission_request') hookState = { ...hookState, cardId: cardIdentity(rawHookState, hookState) }
  // Claude Code's sign-in screen (/login) has no hook event: the pane is its only source
  else if (!approvalKind) {
    try { hookState = loginCardFromPane(tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 })) || hookState } catch { /* unreadable */ }
  }
  return {
    messages,
    hookState,
    conversationFile: file.path,
    lastModified: file.mtime.toISOString(),
    historyStart: page.start,
    hasMore: page.hasMore,
  }
}

/**
 * An older page of the conversation, ending just before `before` (a historyStart the client got).
 * An empty page when the conversation changed since (another file), so the client stops asking.
 */
async function getChatHistoryPage(sessionName, agentId, before, conversationFile, through) {
  const { getAgent, getAgentByName } = await import('./lib/agent-registry.ts')
  const agent = (agentId && getAgent(agentId)) || getAgentByName(sessionName)
  if (isRemoteDeployment(agent)) return (await import('./lib/remote-agent-chat.ts')).remoteChatHistoryPage(agent, before, conversationFile, through)
  const file = agent && resolveJsonlPath(agent)
  const end = Number(before)
  if (!file || file.path !== conversationFile || !Number.isInteger(end) || end <= 0) {
    return { messages: [], start: 0, hasMore: false, before, conversationFile: file?.path || null }
  }
  const all = withSpeaking(parseJsonlLines(linesForwardSync(file.path), Number.MAX_SAFE_INTEGER), speakingEntries(agent.id))
  return { ...pageOfMessages(all, { end, through }), before: end, conversationFile: file.path }
}

/** Answers chat:search: over the whole conversation, on the agent's own host, so paged history is covered. */
async function sendChatSearch(ws, sessionName, parsed) {
  let data
  try {
    const { getAgent, getAgentByName } = await import('./lib/agent-registry.ts')
    const agent = (parsed.agentId && getAgent(parsed.agentId)) || getAgentByName(sessionName)
    if (isRemoteDeployment(agent)) {
      data = { query: parsed.query, ...(await (await import('./lib/remote-agent-chat.ts')).remoteChatSearch(agent, parsed.query)) }
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:searchResults', data }))
      return
    }
    const file = agent && resolveJsonlPath(agent)
    const all = file ? withSpeaking(parseJsonlLines(linesForwardSync(file.path), Number.MAX_SAFE_INTEGER), speakingEntries(agent.id)) : []
    data = { query: parsed.query, ...searchMessages(all, parsed.query) }
  } catch {
    data = { query: parsed.query, results: [], total: 0, failed: true }
  }
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:searchResults', data }))
}

/** Answers chat:requestHistory that carries `before` (scrolling up). Both chat sockets use it. */
async function sendChatHistoryPage(ws, sessionName, parsed) {
  let data
  try {
    data = await getChatHistoryPage(sessionName, parsed.agentId, parsed.before, parsed.conversationFile, parsed.through)
  } catch {
    data = { messages: [], hasMore: true, failed: true, before: parsed.before }
  }
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:historyPage', data }))
}

/**
 * Start watching the JSONL file for a session.
 * Uses fs.watchFile (polling-based, reliable on macOS) to detect changes.
 */
function startJsonlWatcher(sessionName, sessionState, agentId) {
  // Already watching
  if (sessionState.jsonlWatcher) return

  import('./lib/agent-registry.ts').then(({ getAgent, getAgentByName }) => {
    // Try agentId first, fall back to sessionName (remote hosts won't have the local agentId)
    const agent = (agentId && getAgent(agentId)) || getAgentByName(sessionName)
    if (!agent) return
    // F160: no file here to watch; one poll of the agent's machine while a chat is open (stopped by handleClientDisconnect)
    if (isRemoteDeployment(agent)) {
      return import('./lib/remote-agent-chat.ts').then(({ startRemoteChatPoll }) => { startRemoteChatPoll(sessionState, agent.id) })
    }

    const watchJsonlFile = (filePath) => {
      sessionState.jsonlFilePath = filePath
      try {
        sessionState.jsonlFileSize = fs.statSync(filePath).size
      } catch {
        sessionState.jsonlFileSize = 0
      }
      // Poll every 1s — low overhead, reliable on macOS where fs.watch is flaky
      fs.watchFile(filePath, { interval: 1000 }, (curr) => {
        if (curr.size > sessionState.jsonlFileSize) {
          broadcastJsonlUpdates(sessionName, sessionState)
        }
        // Handle file truncation (conversation rewritten in place). Ask the file itself: a failed
        // poll reports size 0, and starting over would send the whole conversation again.
        else if (curr.size < sessionState.jsonlFileSize && truncated(filePath, sessionState.jsonlFileSize)) {
          sessionState.jsonlFileSize = 0
          broadcastJsonlUpdates(sessionName, sessionState)
        }
      })
      console.log(`[Chat] Started JSONL watcher for ${sessionName}: ${filePath}`)
    }

    const file = resolveJsonlPath(agent)
    if (file) watchJsonlFile(file.path)

    // Re-resolve the transcript path periodically: Claude Code starts a NEW
    // .jsonl file on /clear or new conversations. The old watcher would keep
    // watching the stale file forever and chat silently stopped updating.
    // On rotation: unwatch old file, send full fresh history, watch new file.
    sessionState.jsonlRotationTimer = setInterval(() => {
      if (!sessionState.chatClients || sessionState.chatClients.size === 0) return
      const current = resolveJsonlPath(agent)
      if (!current || current.path === sessionState.jsonlFilePath) return

      // Flap guard: sibling .jsonl files (subagent/sidechain transcripts) can
      // out-mtime the main conversation while BOTH are being written. Only
      // rotate when the watched file has gone quiet (no writes for 60s) —
      // a real /clear or new conversation, not a busy sidechain.
      if (sessionState.jsonlFilePath) {
        try {
          const watchedMtime = fs.statSync(sessionState.jsonlFilePath).mtimeMs
          if (Date.now() - watchedMtime < 60000) return
          if (current.mtime.getTime() <= watchedMtime) return
        } catch { /* watched file deleted — rotate */ }
      }

      console.log(`[Chat] Conversation rotated for ${sessionName}: ${sessionState.jsonlFilePath} → ${current.path}`)
      if (sessionState.jsonlFilePath) {
        try { fs.unwatchFile(sessionState.jsonlFilePath) } catch { /* ignore */ }
      }
      watchJsonlFile(current.path)

      getChatHistory(sessionName, agentId).then((history) => {
        const msg = JSON.stringify({ type: 'chat:history', data: history })
        sessionState.chatClients.forEach(ws => {
          if (ws.readyState === 1) { try { ws.send(msg) } catch { /* ignore */ } }
        })
      }).catch(() => { /* next tick will retry */ })
    }, 10000)

    sessionState.jsonlWatcher = true
    sessionState._codexAgent = isCodexProgram(agent)
    sessionState._copilotAgent = isCopilotAgent(agent)
    // A Copilot agent launched through a script has a program the pane parser cannot name: say 'copilot'.
    sessionState._program = sessionState._copilotAgent ? 'copilot' : agent.program

    // Watch hook state file for real-time permission/status updates
    const workingDir = getAgentWorkingDir(agent)
    if (workingDir) {
      sessionState._hookStateWorkingDir = workingDir
      const hookStateFile = hookStateFilePath(workingDir)
      sessionState._hookStateFile = hookStateFile

      // Use fs.watchFile (1s poll) instead of setInterval — same reliability as JSONL watcher
      fs.watchFile(hookStateFile, { interval: 1000 }, () => {
        broadcastHookState(sessionName, sessionState)
      })
      sessionState._hookStateWatcher = true
      console.log(`[Chat] Started hookState watcher for ${sessionName}: ${hookStateFile}`)
    }

    // Periodic permission poll: the hook file / post-tool_use bursts miss many
    // prompts (a permission menu appears BEFORE any JSONL tool_use is written),
    // so poll the pane directly while a chat client is watching. broadcastHookState
    // reads the hook AND falls back to the pane, and dedupes, so this only pushes
    // on an actual change. Guarantees prompts surface within ~2.5s.
    if (!sessionState._permissionPollTimer) {
      sessionState._permissionPollTimer = setInterval(() => {
        if (sessionState.chatClients && sessionState.chatClients.size > 0) {
          broadcastHookState(sessionName, sessionState)
        }
      }, 2500)
    }
  }).catch(err => {
    console.error(`[Chat] Failed to start JSONL watcher for ${sessionName}:`, err.message)
  })
}

/**
 * Detect a permission / choice menu directly from the tmux pane, as a fallback
 * for when the Claude Code hook doesn't surface it (many prompts were never
 * showing in chat because they relied solely on the hook). Parses the numbered
 * menu into the same shape as hookState so the chat renders a card either way.
 */
function detectPermissionFromPane(sessionName, program) {
  try {
    // Grok / Codex: their own menus, parsed by program (the Claude parser would mistake a numbered list for one).
    // A generous history (-200): parsePermissionMenu anchors on the menu STRUCTURE, so option 1 of a tall prompt is
    // not lost, and a truncated scrape is rejected. The remote chat (F160) reads a captured pane the same way.
    return permissionFromPaneText(tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }), program)
  } catch { return null }
}

/**
 * Read hookState and broadcast to chat clients if changed.
 * Extracted so it can be called from the file watcher AND from broadcastJsonlUpdates
 * (on tool_use messages that precede permission prompts).
 */
/** chatCardForState (lib/pane-approval.mjs) with this server's sweep verdicts and pane reader. */
function chatCardFromHookState(sessionName, state, program, approvalKind = approvalKindForProgram(program)) {
  return chatCardForState(state, {
    approvalKind,
    expiredAt: observedExpired.get(sessionName)?.at,
    // A menu, else Claude Code's sign-in screen (cardFromPaneText)
    readPane: () => {
      try { return cardFromPaneText(tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }), program) } catch { return null }
    },
  })
}

function broadcastHookState(sessionName, sessionState) {
  if (!sessionState.chatClients || sessionState.chatClients.size === 0) return

  // F004 Phase 2: codex has no hook state and no AskUserQuestion/permission menu
  // we can parse yet (Phase 2b). Its live status comes from its own transcript's
  // turn-lifecycle events. Read only the tail of the watched rollout.
  if (sessionState._codexAgent) {
    if (!sessionState.jsonlFilePath) return
    const s = codexLiveStatusFromFile(sessionState.jsonlFilePath)
    let codexState = s === 'working' ? { status: 'working', source: 'codex' } : null
    // Approval prompt: codex writes nothing to the transcript, so read the pane.
    const approval = detectPermissionFromPane(sessionName, 'codex')
    if (approval) {
      codexState = { ...approval, cardId: cardIdentity(null, approval) }
      sessionState._lastPermission = approval
    } else if (sessionState._lastPermission) {
      sessionState._lastPermission = null
    }
    const codexJson = JSON.stringify(codexState)
    if (codexJson !== sessionState._lastHookState) {
      sessionState._lastHookState = codexJson
      const msg = JSON.stringify({ type: 'chat:hookState', data: codexState })
      sessionState.chatClients.forEach(ws => { if (ws.readyState === 1) ws.send(msg) })
    }
    return
  }

  const workingDir = sessionState._hookStateWorkingDir
  if (!workingDir) return
  let state = readHookState(workingDir)
  const rawState = state // which question the card answers (cardIdentity)
  const hookJson = state ? JSON.stringify(state) : null
  // F038: no hook state for Copilot; show "working" while its event log has a turn open.
  if (!state && sessionState._copilotAgent && sessionState.jsonlFilePath &&
      copilotLiveStatusFromFile(sessionState.jsonlFilePath) === 'working') {
    state = { status: 'working', source: 'copilot' }
  }
  if (!state && sessionState._copilotAgent && sessionState.jsonlFilePath) {
    const ask = copilotPendingAskUserFromFile(sessionState.jsonlFilePath)
    if (ask) state = askUserCard(ask)
  }
  // Fallback: if the hook didn't surface a permission prompt but the pane is
  // clearly showing one, build a card from the pane so it ALWAYS shows in chat.
  // Grok and Claude Code's observe-only PermissionRequest report a permission_request without the
  // menu, so an option-less hook state is replaced by the pane card (options + keys).
  const grokKind = approvalKindForProgram(sessionState._program)
  // An observed request the terminal showed to be over (Esc, "No") is no card at all; the activity feed
  // already reports what the agent is doing now (sweepObservedPermissions). Any other state is
  // untouched, and the pane is still consulted when the hook has nothing to show.
  state = chatCardFromHookState(sessionName, state, sessionState._program, grokKind)
  // The hook state that an assistant message already cleared is stale unless the pane still shows the menu
  if (state?.status === 'permission_request' && hookJson && hookJson === sessionState._clearedHookJson) {
    if (isAgentAtPermissionPrompt(sessionName, sessionState._program)) {
      sessionState._clearedHookJson = null
    } else {
      state = null
    }
  }
  // Remember permission_request states so we can serve them on history re-requests
  if (state?.status === 'permission_request') {
    state = { ...state, cardId: cardIdentity(rawState, state) }
    sessionState._lastPermission = state
  }
  const stateJson = JSON.stringify(state)
  if (stateJson !== sessionState._lastHookState) {
    sessionState._lastHookState = stateJson
    const msg = JSON.stringify({ type: 'chat:hookState', data: state })
    sessionState.chatClients.forEach(ws => {
      if (ws.readyState === 1) ws.send(msg)
    })
    if (state?.status) {
      console.log(`[Chat] hookState broadcast for ${sessionName}: ${state.status}`)
    }
  }
}

const MAX_UPDATE_BYTES = 32 * 1024 * 1024

function truncated(filePath, knownSize) {
  try { return fs.statSync(filePath).size < knownSize } catch { return false }
}

/**
 * Read new JSONL lines since last read and broadcast to chat clients.
 */
function broadcastJsonlUpdates(sessionName, sessionState) {
  if (!sessionState.chatClients || sessionState.chatClients.size === 0) {
    return
  }
  if (sessionState._remoteChat) return // a remote agent's poll brings its lines (F160)
  if (!sessionState.jsonlFilePath) {
    console.log(`[Chat] No JSONL path for ${sessionName}, skipping broadcast`)
    return
  }

  try {
    const stat = fs.statSync(sessionState.jsonlFilePath)
    const currentSize = stat.size
    const prevSize = sessionState.jsonlFileSize || 0

    if (currentSize <= prevSize && prevSize > 0) return

    // Read only new bytes (or full file if truncated)
    // Only the last 50 messages are sent, so a very large step reads just its end
    const readStart = Math.max(currentSize < prevSize ? 0 : prevSize, currentSize - MAX_UPDATE_BYTES)
    const fd = fs.openSync(sessionState.jsonlFilePath, 'r')
    const buffer = Buffer.alloc(currentSize - readStart)
    fs.readSync(fd, buffer, 0, buffer.length, readStart)
    fs.closeSync(fd)

    // Only whole lines: the agent may still be writing the last one, and the next read starts there
    const end = buffer.lastIndexOf(0x0a) + 1
    if (end === 0) return
    sessionState.jsonlFileSize = readStart + end

    const lines = buffer.toString('utf-8', 0, end).split('\n').filter(l => l.trim())
    if (lines.length === 0) return

    const messages = parseJsonlLines(lines, 50)
    if (messages.length === 0) return

    let reassertPermission = false
    // Clear stored permission when assistant responds (permission cycle is over)
    // The browser drops its permission card on the same event (ChatView clears hookState
    // when an assistant message arrives). If the card was already pushed, the "changed?"
    // cache below would swallow the next identical read and the browser would never get it
    // back until a reconnect (the "switch agent and come back" symptom). Forget what we
    // last sent so the reads scheduled after a tool_use push the live state again.
    if (messages.some(m => m.type === 'assistant') && sessionState._lastPermission) {
      sessionState._lastPermission = null
      sessionState._lastHookState = null
      // The hook file can lag behind the agent (answered at the terminal, hook not yet
      // rewritten). Remember the hook state we cleared on: it only comes back while the pane
      // still shows the menu. A new prompt rewrites the file, so it is not held back.
      const cleared = sessionState._hookStateWorkingDir ? readHookState(sessionState._hookStateWorkingDir) : null
      sessionState._clearedHookJson = cleared ? JSON.stringify(cleared) : null
      reassertPermission = true
    }

    // Clear activity indicator when new messages arrive (tool completed, response started)
    if (messages.length > 0 && sessionState._lastActivityLabel) {
      sessionState._lastActivityLabel = null
      const clearMsg = JSON.stringify({ type: 'chat:activity', data: null })
      sessionState.chatClients.forEach(ws => {
        if (ws.readyState === 1) try { ws.send(clearMsg) } catch {}
      })
    }

    // A question card is live only while the hook says waiting_for_input, and the browser drops that
    // state when the assistant message carrying the question arrives (the same race as the approval
    // card). If the state was already pushed, push it again right behind the messages, or the
    // question shows as "answered" until a reconnect.
    if (messages.some(m => askUserQuestionIn(m)) && /"status":"waiting_for_input"/.test(sessionState._lastHookState || '')) {
      sessionState._lastHookState = null
      reassertPermission = true
    }

    const msg = JSON.stringify({ type: 'chat:messages', data: messages })
    let sentCount = 0
    sessionState.chatClients.forEach(ws => {
      if (ws.readyState === 1) {
        ws.send(msg)
        sentCount++
      }
    })
    console.log(`[Chat] Broadcast ${messages.length} messages to ${sentCount}/${sessionState.chatClients.size} clients for ${sessionName}`)
    // Right behind the messages, so a card that is still on screen at the agent does not blink off
    if (reassertPermission) broadcastHookState(sessionName, sessionState)

    // When tool_use messages appear, permission prompts follow shortly after.
    // Schedule rapid hookState reads to catch them before the file watcher's next poll.
    // Copilot's events.jsonl has no "tool_use": it writes toolRequests and permission.requested
    const hasToolUse = lines.some(l => l.includes('"tool_use"') || l.includes('"toolRequests"') || l.includes('permission.requested'))
    if (hasToolUse && sessionState._hookStateWorkingDir) {
      for (const delay of [200, 600, 1200, 2000, 3500]) {
        setTimeout(() => broadcastHookState(sessionName, sessionState), delay)
      }
    }
  } catch (err) {
    console.error(`[Chat] Error reading JSONL updates for ${sessionName}:`, err.message)
  }
}

/** The session's terminal is gone: no activity, and no idle notice, from it any more */
/** A person typed in this session's terminal: the per-agent MCP restart waits for a quiet pane (services/mcp-restart-service.ts) */
// What a terminal answers on its own (focus, cursor and device reports, OSC replies): not a person. Same as agent-server.js
const TERMINAL_REPORTS_RE = /^(\x1b\[[IO]|\x1b\[[\d;?>]*[cRnMm]|\x1b\[<[\d;]*[Mm]|\x1b\][^\x07\x1b]*(\x07|\x1b\\))+$/
function personTyped(sessionName, data) {
  if (TERMINAL_REPORTS_RE.test(String(data))) return
  (globalThis.__aimPersonTypedAt ??= new Map()).set(sessionName, Date.now())
}

function forgetActivity(sessionName) {
  sessionActivity.delete(sessionName)
  const idleTimer = idleTimers.get(sessionName)
  if (idleTimer?.timer) {
    clearTimeout(idleTimer.timer)
  }
  idleTimers.delete(sessionName)
}

/**
 * Clean up a session's PTY and resources
 * Called when last client disconnects, on error, or when PTY exits
 *
 * @param sessionName - Name of the session
 * @param sessionState - Session state object (optional, will lookup if null)
 * @param reason - Reason for cleanup (for logging)
 * @param ptyAlreadyExited - If true, PTY has already exited (don't try to kill)
 */
function cleanupSession(sessionName, sessionState, reason = 'unknown', ptyAlreadyExited = false) {
  if (!sessionState) {
    sessionState = terminalSessions.get(sessionName)
  }
  if (!sessionState) {
    return
  }

  // Prevent double cleanup
  if (sessionState.cleanedUp) {
    console.log(`[PTY] Session ${sessionName} already cleaned up, skipping`)
    return
  }

  // Only the terminal ended, and a chat is open: it stays live and follows the agent into its next terminal
  if (ptyAlreadyExited && endTerminal(sessionState)) {
    forgetActivity(sessionName)
    // What the agent was doing ended with it; the next terminal's first activity is news again
    if (sessionState._lastActivityLabel) {
      sessionState._lastActivityLabel = null
      for (const client of sessionState.chatClients) sendFrames(client, [{ type: 'chat:activity', data: null }])
    }
    console.log(`[PTY] Terminal of ${sessionName} ended (reason: ${reason}); ${sessionState.chatClients.size} chat client(s) stay`)
    return
  }
  sessionState.cleanedUp = true

  console.log(`[PTY] Cleaning up session ${sessionName} (reason: ${reason}, ptyExited: ${ptyAlreadyExited})`)

  // Clear any pending cleanup timer
  if (sessionState.cleanupTimer) {
    clearTimeout(sessionState.cleanupTimer)
    sessionState.cleanupTimer = null
  }

  // Close log stream
  if (sessionState.logStream) {
    try {
      sessionState.logStream.end()
    } catch (e) {
      // Ignore
    }
  }

  // Kill the PTY process (skip if it already exited)
  if (sessionState.ptyProcess) {
    killPtyProcess(sessionState.ptyProcess, sessionName, ptyAlreadyExited)
  }

  // Stop JSONL file watcher + rotation re-resolve timer
  if (sessionState.jsonlWatcher) {
    try {
      fs.unwatchFile(sessionState.jsonlFilePath)
    } catch { /* ignore */ }
    sessionState.jsonlWatcher = null
  }
  if (sessionState._permissionPollTimer) {
    clearInterval(sessionState._permissionPollTimer)
    sessionState._permissionPollTimer = null
  }
  sessionState._remoteChat?.stop()
  if (sessionState.jsonlRotationTimer) {
    clearInterval(sessionState.jsonlRotationTimer)
    sessionState.jsonlRotationTimer = null
  }

  // Stop hook state file watcher
  if (sessionState._hookStateWatcher && sessionState._hookStateFile) {
    try {
      fs.unwatchFile(sessionState._hookStateFile)
    } catch { /* ignore */ }
    sessionState._hookStateWatcher = null
  }

  // Close all remaining client connections
  if (sessionState.clients) {
    sessionState.clients.forEach((client) => {
      try {
        if (client.readyState === 1) { // WebSocket.OPEN
          client.close(1000, 'Session cleaned up')
        }
      } catch (e) {
        // Ignore close errors
      }
    })
    sessionState.clients.clear()
  }

  // Clear chat clients
  if (sessionState.chatClients) {
    sessionState.chatClients.clear()
  }

  // Remove from terminal sessions map
  terminalSessions.delete(sessionName)

  forgetActivity(sessionName)

  console.log(`[PTY] Session ${sessionName} cleaned up. Active sessions: ${terminalSessions.size}`)
}

/**
 * Handle client removal from a session
 * Schedules cleanup if no clients remain
 */
function handleClientDisconnect(ws, sessionName, sessionState, reason = 'close') {
  if (!sessionState) return

  // Remove this client from both regular and chat client sets
  sessionState.clients.delete(ws)
  sessionState.chatClients?.delete(ws)

  const chatCount = sessionState.chatClients?.size || 0
  // The last chat of a remote agent is gone: its poll stops now, not at the session's cleanup
  if (chatCount === 0) sessionState._remoteChat?.stop()
  console.log(`[PTY] Client disconnected from ${sessionName} (${reason}). Remaining clients: ${sessionState.clients.size} (chat: ${chatCount})`)

  // Only schedule cleanup when NO clients of ANY kind remain. A chat-only
  // client (no terminal attached) must keep the session alive — otherwise the
  // hookState/permission watchers get torn down under an open chat and
  // permission prompts stop reaching it.
  if (sessionState.clients.size === 0 && chatCount === 0) {
    console.log(`[PTY] Last client (terminal+chat) disconnected from ${sessionName}, scheduling cleanup in ${PTY_CLEANUP_GRACE_MS / 1000}s`)

    if (sessionState.cleanupTimer) {
      clearTimeout(sessionState.cleanupTimer)
    }

    sessionState.cleanupTimer = setTimeout(() => {
      // Double-check nothing reconnected (terminal OR chat)
      if (sessionState.clients.size === 0 && (sessionState.chatClients?.size || 0) === 0) {
        cleanupSession(sessionName, sessionState, 'no_clients_after_grace_period')
      }
    }, PTY_CLEANUP_GRACE_MS)
  } else if (sessionState.cleanupTimer) {
    // A client (e.g. chat) is still here — cancel any pending cleanup.
    clearTimeout(sessionState.cleanupTimer)
    sessionState.cleanupTimer = null
  }
}

/**
 * Periodic cleanup of orphaned sessions
 * Runs every ORPHAN_CLEANUP_INTERVAL_MS to catch any leaked PTYs
 */
function startOrphanedPtyCleanup() {
  setInterval(() => {
    let orphanedCount = 0

    terminalSessions.forEach((sessionState, sessionName) => {
      // Skip if already cleaned up or being cleaned up
      if (sessionState.cleanedUp) {
        return
      }

      // Check for sessions with no clients (terminal OR chat) and no pending
      // cleanup timer. A live chat client keeps the session alive.
      if (sessionState.clients.size === 0 && (sessionState.chatClients?.size || 0) === 0 && !sessionState.cleanupTimer) {
        console.log(`[PTY] Found orphaned session: ${sessionName}`)
        cleanupSession(sessionName, sessionState, 'orphan_cleanup', false)
        orphanedCount++
      }
    })

    if (orphanedCount > 0) {
      console.log(`[PTY] Cleaned up ${orphanedCount} orphaned session(s). Active: ${terminalSessions.size}`)
    }
  }, ORPHAN_CLEANUP_INTERVAL_MS)

  console.log(`[PTY] Orphaned PTY cleanup scheduled every ${ORPHAN_CLEANUP_INTERVAL_MS / 1000}s`)
}

/**
 * Get agentId for a session
 *
 * Session names follow the pattern: agentId@hostId (like email)
 * - For local sessions: the session name IS the agentId (e.g., "my-agent")
 * - For structured sessions: "my-agent@local" or "my-agent@remote1"
 *
 * We verify the agent exists by checking if its database directory exists.
 */
function getAgentIdForSession(sessionName) {
  try {
    // Parse session name to extract agentId
    // Format: agentId@hostId or just agentId for legacy
    const atIndex = sessionName.indexOf('@')
    const agentId = atIndex > 0 ? sessionName.substring(0, atIndex) : sessionName

    // Verify the agent database directory exists
    const agentDbPath = path.join(os.homedir(), '.aimaestro', 'agents', agentId)
    if (fs.existsSync(agentDbPath) && fs.statSync(agentDbPath).isDirectory()) {
      return agentId
    }
  } catch {
    // Agent directory doesn't exist or error accessing it
  }
  return null
}

/**
 * Send a chat message to a tmux session with verification.
 *
 * 1. Check if the agent is at a permission prompt — refuse if so.
 * 2. Capture pane baseline.
 * 3. Write text to a temp file, load into tmux buffer, paste into pane.
 * 4. Poll until the tail of the text appears in the pane (paste-probe).
 * 5. Send Enter ONLY after verification. On probe timeout: clear the staged
 *    text (C-u) and fail — never Enter-anyway (risked truncated submissions).
 *
 * Returns { ok, error? }
 */
const PASTE_PROBE_TIMEOUT_MS = 1200
const PASTE_PROBE_INTERVAL_MS = 50
const PASTE_PROBE_MIN_CHARS = 8

function capturePaneCompact(sessionName, lines = 100) {
  try {
    const res = tmuxRt.capturePaneSync(sessionName, lines, { join: true, timeout: 2000 })
    return res.replace(/\s+/g, ' ').trim()
  } catch { return '' }
}

function pasteTailProbe(text) {
  const compacted = text.replace(/\s+/g, ' ').trim()
  if (compacted.length <= PASTE_PROBE_MIN_CHARS) return compacted
  return compacted.slice(-Math.min(80, compacted.length))
}

function isAgentAtPermissionPrompt(sessionName, program) {
  try { return paneShowsPermission(tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }), program) } catch { return false }
}

/** Exit tmux copy-mode if the pane is in it. The terminal scroll feature
 *  (tmux-scroll → copy-mode) can leave a pane in copy-mode; while there,
 *  paste-buffer shows text but Enter (C-m) is consumed by copy-mode instead
 *  of submitting to the program. Safe to call when not in copy-mode. */
function exitCopyMode(sessionName) {
  tmuxRt.exitCopyModeSync(sessionName, { timeout: 2000 })
}

/** Capture WITH escapes, so dim placeholder text can be told from real input. */
function capturePaneRaw(sessionName, lines = 200) {
  try {
    return tmuxRt.capturePaneRawSync(sessionName, lines, { timeout: 3000 })
  } catch { return '' }
}

// F042: the dashboard has no login, so its sender is a person this host cannot name. Returns the reason, or null.
// F118: an ask quarantines the text (the reason says who approves); `approved` is the pass of an approved entry
async function chatPolicyRefusal(sessionName, message, approved) {
  try {
    const { getAgentBySession, getAgentByName } = await import('./lib/agent-registry.ts')
    const { checkPolicy, agentParty, holdForApproval } = await import('./lib/policy-check.ts')
    const agent = getAgentBySession(sessionName) || getAgentByName(sessionName)
    const from = { kind: 'person' }
    const to = agent ? agentParty(agent) : { kind: 'agent', name: sessionName }
    let decision = checkPolicy(from, to, 'message', { approved })
    if (decision.effect === 'ask') decision = holdForApproval(decision, from, to, 'message', { path: 'chat', payload: { sessionName, agentId: agent?.id, message } })
    if (decision.allowed) return null
    return { reason: decision.reason, held: decision.quarantine?.held ? decision.quarantine : undefined }
  } catch (err) {
    // A check that cannot run must not stop the chat: no rules is today's behaviour
    console.warn(`[Chat] policy check failed for ${sessionName}: ${err.message}`)
    return null
  }
}

/**
 * The chat frames of the /term socket, for both of its forms (chat-only and terminal). One handler, so the two can
 * no longer drift apart (chat:cycleMode existed in one only). Returns false for a frame that is not a chat frame.
 */
async function handleChatFrame(ws, sessionName, sessionState, parsed) {
  try {
    return await runChatFrame(ws, sessionName, sessionState, parsed)
  } catch (err) {
    // The sender hears of it: an unanswered chat:send would show as sending for ever
    console.error(`[Chat] ${sessionName}: '${parsed.type}' failed:`, err)
    sendFrames(ws, chatFrameFailure(parsed, err.message))
    return true
  }
}

function sendFrames(ws, frames) {
  if (ws.readyState === 1) for (const frame of frames) ws.send(JSON.stringify(frame))
}

async function runChatFrame(ws, sessionName, sessionState, parsed) {
  if (parsed.type === 'chat:search') {
    await sendChatSearch(ws, sessionName, parsed)
  } else if (parsed.type === 'chat:requestHistory' && parsed.before != null) {
    await sendChatHistoryPage(ws, sessionName, parsed)
  } else if (parsed.type === 'chat:requestHistory') {
    try {
      const history = await getChatHistory(sessionName, parsed.agentId)
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'chat:history', data: history }))
        // The live card is deduplicated per session, not per client: forget it so the next push reaches this one too
        sessionState._lastHookState = null
      }
    } catch (err) {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type: 'chat:error', error: err.message }))
      }
    }
    startJsonlWatcher(sessionName, sessionState, parsed.agentId)
  } else if (parsed.type === 'chat:permissionResponse') {
    // Answer a pending permission/choice menu with a raw keystroke.
    // Bypasses the send guard (this IS the answer) and clears the card.
    if (parsed.key != null) {
      const result = await sendPermissionResponse(sessionName, parsed.key, typeof parsed.cardId === 'string' ? parsed.cardId : undefined)
      if (ws.readyState === 1) {
        if (result.ok) ws.send(JSON.stringify({ type: 'chat:permissionAnswered', key: parsed.key }))
        else ws.send(JSON.stringify({ type: 'chat:error', error: result.error }))
      }
      // The client hid the card when it answered: on a refusal, forget the sent card so the next push brings it back
      if (!result.ok) { sessionState._lastHookState = null; sessionState._remoteChat?.resendCard?.() }
      for (const delay of [400, 1000, 2000, 4000, 8000]) {
        setTimeout(() => broadcastJsonlUpdates(sessionName, sessionState), delay)
      }
    }
  } else if (parsed.type === 'chat:loginCode') {
    // The code the browser shows after the Claude Code sign-in (the login card). Never logged.
    const result = await sendLoginCode(sessionName, parsed.code, typeof parsed.cardId === 'string' ? parsed.cardId : undefined)
      .catch(() => ({ ok: false, error: 'Failed to send the code.' })) // a tmux error quotes its argv, the code
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:loginCodeResult', data: { ...result, cardId: parsed.cardId } }))
    // Push the screen as it is now (card gone, or its error)
    sessionState._lastHookState = null
    sessionState._remoteChat?.resendCard?.()
    setTimeout(() => broadcastHookState(sessionName, sessionState), 300)
  } else if (parsed.type === 'chat:cycleMode') {
    // Shift+Tab, which a phone keyboard can't type: Claude Code cycles its permission mode. Fixed key, nothing from the client
    const noTerminal = await noTerminalReason(sessionName)
    if (noTerminal) throw new Error(noTerminal)
    const error = await withPaneLock(sessionName, () => {
      // Shift+Tab answers a dialog: it approves a plan, and allows edits for the session at a file prompt.
      // Change the mode only when the pane is readable and shows no dialog.
      let pane = null
      try { pane = tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }) } catch { /* unreadable */ }
      if (pane === null || answerKeyAllowed(pane, '1', sessionState._program)) return PERMISSION_PENDING_MESSAGE
      exitCopyMode(sessionName)
      try {
        tmuxRt.sendKeySync(sessionName, 'BTab', { timeout: 3000 })
      } catch (err) {
        return 'Failed to change mode: ' + err.message
      }
      return null
    })
    if (error) { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:error', error })) }
    else setTimeout(() => broadcastJsonlUpdates(sessionName, sessionState), 500)
  } else if (parsed.type === 'call:said') {
    await handleCallSaid(ws, sessionName, sessionState, parsed)
  } else if (parsed.type === 'chat:send') {
    if (parsed.message) {
      const result = await sendChatMessage(sessionName, parsed.message, undefined, true)
      if (result.ok) {
        if (ws.readyState === 1) {
          // The text, so the client marks THAT bubble delivered (B038); matches chat:sendFailed
          ws.send(JSON.stringify({ type: 'chat:sent', message: parsed.message }))
        }
        for (const delay of [500, 1500, 3000, 5000, 8000, 12000]) {
          setTimeout(() => broadcastJsonlUpdates(sessionName, sessionState), delay)
        }
      } else if (result.held) {
        // F118: quarantined, waiting for an approver; chat:quarantineOutcome says what became of it
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'chat:quarantined', message: parsed.message, reason: result.error, quarantine: result.held }))
      } else {
        if (ws.readyState === 1) {
          // sendFailed carries the original text so the client can mark
          // the exact pending bubble as failed (with Retry) immediately
          ws.send(JSON.stringify({ type: 'chat:sendFailed', message: parsed.message, error: result.error }))
          ws.send(JSON.stringify({ type: 'chat:error', error: result.error }))
        }
      }
    }
  } else {
    return false
  }
  return true
}

// One voice per agent on every medium: a phone call's words go to the agent's speaking side, like a meeting,
// a kiosk or a board. Its answers come back on the caller's socket as call:say (text and a WAV per clip). An agent
// without a speaking side gets them in its pane, as chat:send does. The phone calls on its chat-only socket; the
// terminal socket takes it too.
async function handleCallSaid(ws, sessionName, sessionState, parsed) {
  const text = typeof parsed.text === 'string' ? parsed.text.trim().slice(0, 4000) : ''
  if (!text) return
  const reply = (result) => {
    if (ws.readyState !== 1) return
    ws.send(JSON.stringify(result.ok ? { type: 'chat:sent', message: text }
      : result.held ? { type: 'chat:quarantined', message: text, reason: result.error, quarantine: result.held }
      : { type: 'chat:sendFailed', message: text, error: result.error }))
  }
  // The person's rules apply to every path the words can take, the speaking side included (F042)
  const refused = await chatPolicyRefusal(sessionName, text)
  if (refused) {
    console.log(`[Call] ${sessionName}: call:said refused by policy (${refused.reason})`)
    return reply({ ok: false, error: refused.reason, held: refused.held })
  }
  const viaPane = async () => {
    reply(await withPaneLock(sessionName, () => sendChatMessageNow(sessionName, text, true)))
    for (const delay of [500, 1500, 3000, 5000, 8000]) setTimeout(() => broadcastJsonlUpdates(sessionName, sessionState), delay)
  }
  let taken = false
  let why = 'no agent for this session'
  try {
    const [{ getAgent, getAgentBySession }, { getDevice }, { getPerson }] = await Promise.all([import('./lib/agent-registry.ts'), import('./lib/person-devices-registry.ts'), import('./lib/people-registry.ts')])
    const agent = (parsed.agentId && getAgent(parsed.agentId)) || getAgentBySession(sessionName)
    // The caller is a paired phone with an approved key on this host, the same bar reactions set; a claimed id is not enough
    const device = typeof parsed.deviceId === 'string' ? getDevice(parsed.deviceId) : null
    const verified = device?.key?.status === 'active' && getPerson(device.personId)?.active !== false
    const person = verified ? device.personName : undefined
    // One socket per agent and phone: a reply of agent A never plays on a call to agent B
    const key = verified && agent ? `call:${agent.id}:${device.deviceId}` : null
    // A turn that names its call (F033) must belong to it; one without is an older phone build
    const callId = parsed.callId
    if (callId !== undefined) {
      const { callTurnRefusal } = await import('./lib/call-store.ts')
      const refusedCall = callTurnRefusal(callId, agent, verified ? device.personId : null)
      if (refusedCall) {
        console.log(`[Call] ${sessionName}: call:said for call ${String(callId).slice(0, 64)} refused (${refusedCall})`)
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'call:refused', callId, reason: refusedCall }))
        return
      }
    } else if (!ws._legacyCallLogged) {
      ws._legacyCallLogged = true
      console.log(`[Call] ${sessionName}: call:said without callId (an older phone build)`)
    }
    const sides = globalThis._speakingSides
    if (!key) {
      why = agent ? 'the phone is not paired with an approved key on this host' : why
    } else if (cerebellumOf(agent) && sides) {
      const calls = (globalThis._callSockets ??= new Map())
      if (ws._callKey && ws._callKey !== key && calls.get(ws._callKey) === ws) calls.delete(ws._callKey)
      calls.set(key, ws)
      if (!ws._callKey) ws.on('close', () => { if (globalThis._callSockets?.get(ws._callKey) === ws) globalThis._callSockets.delete(ws._callKey) })
      ws._callKey = key
      // One reply per turn: its sentences are numbered, and call:done closes it
      ws._callReply = { id: globalThis.crypto.randomUUID(), seq: 0, ...(callId !== undefined && { callId }) }
      taken = await sides.handleReady(agent, { deviceKey: key, deviceName: 'phone call', text, source: 'voice', person, fallback: viaPane })
      why = taken ? 'cerebellum on' : 'the speaking side declined it'
    } else if (agent) {
      why = !cerebellumOf(agent) ? 'no cerebellum' : 'the Jarvis module is not loaded'
    }
  } catch (err) {
    why = `error: ${err.message}`
    console.error(`[Call] Could not give the call to the speaking side: ${err.message}`)
  }
  // One line per turn, so a call that ended up in the chat says why (asked by the phone app team)
  console.log(`[Call] ${sessionName}: call:said -> ${taken ? 'speaking-side' : 'pane'} (${why})`)
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'call:heard', via: taken ? 'speaking-side' : 'pane', ...(parsed.callId !== undefined && { callId: parsed.callId }) }))
  if (!taken) await viaPane()
}

/** `answering`: a person said it in the chat or a call, so it may answer the agent's open question (chatPreflight) */
async function sendChatMessage(sessionName, message, approved, answering = false) {
  const refused = await chatPolicyRefusal(sessionName, message, approved)
  // A held one is not a failure: the chat shows it as waiting (chat:held), with no Retry
  if (refused) return { ok: false, error: refused.reason, ...(refused.held ? { held: refused.held } : {}) }
  return withPaneLock(sessionName, () => sendChatMessageNow(sessionName, message, answering))
}

/** Why the chat cannot type into this agent, or null when its terminal is here */
async function noTerminalReason(sessionName) {
  if (tmuxRt.hasSessionSync(sessionName, { timeout: 2000 })) return null
  const { getAgentByName } = await import('./lib/agent-registry.ts')
  const agent = getAgentByName(sessionName)
  if (agent?.deployment?.type === 'cloud') return noChatReason(agent)
  return `${sessionName} has no terminal session on this host, so the message was not delivered. It may be running outside tmux: send it as a message (AMP) instead.`
}

function noChatReason(agent) {
  return agent.deployment.cloud?.provider === 'remote'
    ? `${agent.name} runs on another machine, and this cannot be done from here. Use its terminal instead.`
    : `${agent.name} runs in a container, and the chat cannot type into it. Use its terminal instead.`
}

async function sendChatMessageNow(sessionName, message, answering = false) {
  // The paste buffer is not bracketed, so \r or ESC in it would act as keys
  message = paneSafeText(message)
  // A remote agent (another machine) has no pane here: type through its API, with the same guard and proof
  try {
    const { getAgentByName } = await import('./lib/agent-registry.ts')
    const agent = getAgentByName(sessionName)
    if (agent?.deployment?.type === 'cloud' && agent.deployment.cloud?.provider === 'remote') {
      const { sendRemoteChat } = await import('./lib/remote-agent-chat.ts')
      const r = await sendRemoteChat(agent, message, undefined, answering)
      if (!r.ok) console.log(`[Chat] ${sessionName}: remote send failed: ${r.error.slice(0, 120)}`)
      return r.ok ? { ok: true } : { ok: false, error: r.error }
    }
  } catch (err) {
    console.error(`[Chat] ${sessionName}: remote agent lookup failed: ${err.message}`)
  }
  // An agent that runs outside tmux (its own terminal or app) has no pane to type into. Say so:
  // tmux used to read the name as a prefix and typed the reply into another agent (2026-10-30).
  const noTerminal = await noTerminalReason(sessionName)
  if (noTerminal) {
    console.log(`[Chat] ${sessionName}: no terminal session on this host, message not delivered`)
    return { ok: false, error: noTerminal }
  }
  // 0. Ensure the pane isn't in copy-mode (scrolling leaves it there) — else
  // the paste shows but Enter never submits.
  exitCopyMode(sessionName)

  // 1. Remembered permission state — but NEVER trust it on its own.
  //
  // `_lastPermission` is set whenever a permission_request is seen (including by
  // detectPermissionFromPane, which can false-positive), and is cleared only when
  // a NEW assistant message appears in the transcript. That is a deadlock: we
  // refuse to send because we believe a permission is pending, the agent
  // therefore receives nothing, produces no assistant message, and the memory
  // never clears. The chat is dead until someone restarts the server or drives
  // the agent from a terminal.
  //
  // Measured on a live agent 15 Sep 2026: a false permission_request at 14:14:35
  // blocked every chat message for the rest of the afternoon while the pane sat
  // at an ordinary empty prompt with no dialog of any kind.
  //
  // So: re-validate against the pane, which is the ground truth. If the prompt is
  // gone, the memory is stale — drop it and carry on.
  const sessionState = terminalSessions.get(sessionName)
  const program = sessionState?._program
  let paneText = ''
  try { paneText = tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }) } catch { /* unreadable: no prompt seen */ }
  const paneAtPermission = paneShowsPermission(paneText, program)

  if (sessionState?._lastPermission?.status === 'permission_request' && !paneAtPermission) {
    console.log(`[Chat] ${sessionName}: clearing stale permission state — pane shows no prompt`)
    sessionState._lastPermission = null
  }

  // 2. Refuse only when the PANE shows a shell or a live prompt right now: the one check every chat path makes
  const { isPaneAtBareShell } = await import('./lib/pane-occupant.ts')
  const refusal = chatPreflight({ atShell: await isPaneAtBareShell(sessionName), paneText, program, answering })
  if (refusal) {
    console.warn(`[Chat] ${sessionName}: not sent: ${refusal.slice(0, 60)}`)
    return { ok: false, error: refusal }
  }

  // 3. Capture baseline for paste-probe verification
  const baseline = capturePaneCompact(sessionName)

  // 4. Paste the text into the pane
  try {
    await tmuxRt.pasteTextAsync(sessionName, message)
  } catch (err) {
    return { ok: false, error: 'Failed to paste text: ' + err.message }
  }

  // 5. Paste-probe: best-effort wait for the text tail to appear in the pane.
  // This is ADVISORY ONLY — the probe has false negatives (Claude Code's input
  // box renders pasted text in ways capture-pane doesn't always match), so we
  // must NOT gate submission on it. We wait up to the timeout to let the paste
  // settle before Enter, then send Enter regardless. (A previous version failed
  // the send on an unverified probe, which silently dropped messages that had
  // actually pasted fine.)
  const probe = pasteTailProbe(message)
  if (probe) {
    const probeRe = new RegExp(probe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
    const baselineCount = (baseline.match(probeRe) || []).length
    const deadline = Date.now() + PASTE_PROBE_TIMEOUT_MS
    while (Date.now() < deadline) {
      const captured = capturePaneCompact(sessionName)
      const currentCount = (captured.match(probeRe) || []).length
      if (currentCount > baselineCount) break
      await new Promise(r => setTimeout(r, PASTE_PROBE_INTERVAL_MS))
    }
  }

  // 6. Send Enter (C-m is more reliable than Enter through tmux)
  try {
    tmuxRt.sendKeySync(sessionName, 'C-m', { timeout: 3000 })
  } catch (err) {
    return { ok: false, error: 'Text pasted but Enter failed: ' + err.message }
  }

  // 7. PROVE it was submitted — shared with the REST path, see lib/chat-verify.
  //
  // Everything above is best-effort: the paste probe is explicitly advisory, and
  // Enter can be swallowed by anything holding the keyboard. Returning ok without
  // looking is how the chat spent months reporting "sent" for messages that sat
  // in the input box until somebody opened a terminal.
  const deliverOnce = async () => {
    await tmuxRt.pasteTextAsync(sessionName, message)
    tmuxRt.sendKeySync(sessionName, 'C-m', { timeout: 3000 })
  }

  let first = true
  const { submitted } = await deliverAndVerify(message, {
    capture: () => capturePaneRaw(sessionName),
    // The first delivery already happened above (steps 4-6); only a RETRY needs
    // to re-paste.
    deliver: () => { if (first) { first = false; return } return deliverOnce() },
    clear: (count) => {
      try { tmuxRt.repeatKeySync(sessionName, 'BSpace', count, { timeout: 3000 }) } catch {}
    },
    enter: () => tmuxRt.sendKeySync(sessionName, 'C-m', { timeout: 3000 }),
  })

  if (submitted) return { ok: true, verified: true }

  console.warn(`[Chat] ${sessionName}: typed but never submitted`)
  return { ok: false, error: NOT_SUBMITTED_MESSAGE }
}

// A reaction note (services/chat-reactions-service.ts) reaches the agent by the path of chat:send
// An approved quarantined chat message (F118) arrives here too, with its quarantine id as the pass
globalThis.__deliverChatLine = async (sessionName, text, approved) => {
  const result = await sendChatMessage(sessionName, text, approved)
  const sessionState = terminalSessions.get(sessionName)
  if (result.ok && sessionState) {
    for (const delay of [500, 1500, 3000, 5000, 8000, 12000]) {
      setTimeout(() => broadcastJsonlUpdates(sessionName, sessionState), delay)
    }
  }
  return result
}

// What became of a quarantined chat message (F118, services/policy-service.ts): the quarantine id picks the bubble
globalThis.__chatQuarantineOutcome = (quarantineId, outcome, text) => {
  const msg = JSON.stringify({ type: 'chat:quarantineOutcome', quarantineId, outcome, text })
  for (const s of terminalSessions.values()) s.chatClients?.forEach(ws => { if (ws.readyState === 1) ws.send(msg) })
}

/**
 * Answer a permission / choice menu (a single key like "1", "2", "3", "y").
 *
 * This is DIFFERENT from sendChatMessage on purpose:
 *  - It does NOT refuse when a prompt is pending — it IS the answer to the
 *    prompt (sendChatMessage's guard was silently swallowing button clicks).
 *  - It sends the RAW KEYSTROKE via send-keys, not a paste-buffer line. A
 *    Claude Code menu selects on the keypress of the digit; pasting "1\n" does
 *    not reliably select option 1.
 * A multi-character answer (typed feedback) falls back to sendChatMessage.
 */
async function sendPermissionResponse(sessionName, key, cardId) {
  const k = String(key ?? '').trim()
  // Esc cancels any approval menu: the chat's fallback "No" sends it when no menu could be read
  const escape = k.toLowerCase() === 'escape'
  if (!escape && !/^[0-9a-z]$/i.test(k)) {
    // Not a single menu key — treat as typed feedback via the normal path.
    return sendChatMessage(sessionName, key, undefined, true)
  }
  const pressKey = escape ? 'Escape' : k
  {
    const { getAgentByName } = await import('./lib/agent-registry.ts')
    const agent = getAgentByName(sessionName)
    if (isRemoteDeployment(agent)) return (await import('./lib/remote-agent-chat.ts')).sendRemoteKey(agent, pressKey, undefined, cardId)
  }
  const noTerminal = await noTerminalReason(sessionName)
  if (noTerminal) return { ok: false, error: noTerminal }
  const program = terminalSessions.get(sessionName)?._program
  return withPaneLock(sessionName, async () => {
    let pane = null
    try { pane = tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }) } catch { /* unreadable */ }
    // A card can outlive its dialog (answered in the terminal, or a flash while the approved tool starts):
    // press only while a dialog is on screen. An unreadable pane still takes a digit, as before; never Esc.
    if (pane === null ? escape : !answerKeyAllowed(pane, pressKey, program)) {
      // The remote path's text (lib/server-text.ts translates it), so both say the same
      return { ok: false, error: "No question or menu is on the agent's screen now, so the key was not sent." }
    }
    // The card the person tapped must still be the question on screen (a second device or a late tap must not
    // answer the next one). A pane-only program (Codex, Grok) has no hook request to compare.
    if (pane !== null) {
      const state = terminalSessions.get(sessionName)
      const hook = approvalKindForProgram(program) || !state?._hookStateWorkingDir ? null : readHookState(state._hookStateWorkingDir)
      if (!cardStillCurrent(cardId, hook, permissionFromPaneText(pane, program))) return { ok: false, error: CARD_CHANGED_MESSAGE }
    }
    exitCopyMode(sessionName)
    // A menu without numbers takes Up/Down and Enter, never a digit (answerArrowMenu reads the pane between)
    if (!escape && pane !== null && permissionFromPaneText(pane, program)?.answerBy === 'arrows') {
      const answered = await answerArrowMenu(k, {
        capture: () => tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }),
        press: (key) => tmuxRt.sendKeySync(sessionName, key, { timeout: 3000 }),
      }, pane).catch((err) => ({ ok: false, error: 'Failed to send response: ' + err.message }))
      if (!answered.ok) return answered
      const sessionState = terminalSessions.get(sessionName)
      if (sessionState) sessionState._lastPermission = null
      return { ok: true }
    }
    try {
      // Raw keypress — what a human presses at the menu. A number selects and confirms; Esc cancels.
      if (escape) tmuxRt.sendKeySync(sessionName, 'Escape', { timeout: 3000 })
      else tmuxRt.sendLiteralSync(sessionName, k, { timeout: 3000 })
    } catch (err) {
      return { ok: false, error: 'Failed to send response: ' + err.message }
    }
    // The prompt is answered — clear the remembered permission so normal sends (and the sticky card) release.
    const sessionState = terminalSessions.get(sessionName)
    if (sessionState) sessionState._lastPermission = null
    // Keep the lock while the agent redraws: a second tap (double click, another device) then sees the
    // screen after this answer, not the dialog it already answered. Two quick Esc open Claude's rewind menu.
    await new Promise((r) => setTimeout(r, ANSWER_SETTLE_MS))
    return { ok: true }
  })
}
const ANSWER_SETTLE_MS = 500

/**
 * Type the code from the Claude Code sign-in page into the pane (the login card, lib/pane-login.mjs): inside the pane
 * lock, only while the sign-in screen for this card is the last thing on the pane. Remote agents through /api/input.
 */
async function sendLoginCode(sessionName, code, cardId) {
  const { getAgentByName } = await import('./lib/agent-registry.ts')
  const agent = getAgentByName(sessionName)
  if (isRemoteDeployment(agent)) return (await import('./lib/remote-agent-chat.ts')).sendRemoteLoginCode(agent, code, cardId)
  const noTerminal = await noTerminalReason(sessionName)
  if (noTerminal) return { ok: false, error: noTerminal }
  return withPaneLock(sessionName, () => {
    exitCopyMode(sessionName)
    return typeLoginCode(code, cardId, {
      capture: () => tmuxRt.capturePaneSync(sessionName, 200, { timeout: 2000 }),
      type: (text) => tmuxRt.sendLiteralSync(sessionName, text, { timeout: 3000 }),
      press: (key, repeat) => repeat ? tmuxRt.repeatKeySync(sessionName, key, repeat, { timeout: 3000 }) : tmuxRt.sendKeySync(sessionName, key, { timeout: 3000 }),
    })
  })
}

/**
 * Extract structured activity signals from raw PTY output.
 * Returns { label, detail? } or null if no recognizable signal.
 */
function extractPtyActivity(cleanedData) {
  const trimmed = cleanedData.replace(/[\r\n]/g, ' ').trim()
  if (!trimmed || trimmed.length < 2) return null

  // Thinking step progress: [1/418], [2/418], etc.
  const stepMatch = trimmed.match(/\[(\d+)\/(\d+)\]/)
  if (stepMatch) {
    return { label: 'Thinking', detail: `step ${stepMatch[1]}/${stepMatch[2]}` }
  }

  // Spinner status: "✳ Forming...", "· Thinking…", "· Reading..."
  const spinnerMatch = trimmed.match(/[✳·⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*(\w+ing)[\.\…]*/i)
  if (spinnerMatch) {
    return { label: spinnerMatch[1] }
  }

  // Tool execution patterns from Claude Code TUI
  const toolPatterns = [
    { re: /(?:Running|Executing)\s+`([^`]{1,60})`/i, label: 'Running', detail: (m) => m[1] },
    { re: /(?:Reading|Read)\s+([^\s]{1,80})/i, label: 'Reading', detail: (m) => m[1] },
    { re: /(?:Writing|Wrote)\s+([^\s]{1,80})/i, label: 'Writing', detail: (m) => m[1] },
    { re: /(?:Editing|Edited)\s+([^\s]{1,80})/i, label: 'Editing', detail: (m) => m[1] },
    { re: /(?:Searching|Searched|Grep)\s+(.{1,60})/i, label: 'Searching', detail: (m) => m[1] },
    { re: /Compacting conversation/i, label: 'Compacting' },
  ]
  for (const { re, label, detail } of toolPatterns) {
    const m = trimmed.match(re)
    if (m) return { label, detail: detail ? detail(m) : undefined }
  }

  return null
}

/**
 * Track session activity and detect idle transitions
 * Sends host hints to agents when session goes idle
 */
function trackSessionActivity(sessionName) {
  const now = Date.now()
  const previousActivity = sessionActivity.get(sessionName)
  const previousState = idleTimers.get(sessionName)

  // Update activity timestamp
  sessionActivity.set(sessionName, now)

  // Clear existing idle timer
  if (previousState?.timer) {
    clearTimeout(previousState.timer)
  }

  // Schedule idle transition check
  const timer = setTimeout(() => {
    // Check if still idle (no new activity since timer was set)
    const currentActivity = sessionActivity.get(sessionName)
    if (currentActivity && now === currentActivity) {
      // Session went idle - notify agent via host hints
      const agentId = getAgentIdForSession(sessionName)
      if (agentId) {
        console.log(`[IdleDetect] Session ${sessionName} went idle, notifying agent ${agentId.substring(0, 8)}`)
        hostHints.notifyIdleTransition(agentId)
      }
    }
    // Update state to reflect idle
    idleTimers.set(sessionName, { timer: null, wasActive: false })
  }, IDLE_THRESHOLD_MS)

  // Update idle timer state
  idleTimers.set(sessionName, { timer, wasActive: true })
}

// Create logs directory if it doesn't exist
const logsDir = path.join(process.cwd(), 'logs')
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true })
}

// statusSubscribers, broadcastStatusUpdate imported from shared-state-bridge.mjs

/**
 * Start the HTTP server with the given request handler.
 * All WebSocket servers, PTY handling, startup tasks, and graceful shutdown
 * are shared between full and headless modes.
 */
async function startServer(handleRequest) {
  // B047: every call this server makes to a host that asks for an access token carries it
  installPeerTokens(getConfiguredHosts)

  // B044: refuse requests from web pages that are not an AI Maestro dashboard (audit mode logs only)
  let originCtx = null, originCtxAt = 0
  const originGuard = createOriginGuard({
    getContext: () => {
      if (!originCtx || Date.now() - originCtxAt > 30_000) {
        originCtx = {
          knownHostnames: buildKnownHostnames({ hosts: getConfiguredHosts(), selfAliases: getSelfAliases() }),
          trustedOrigins: parseTrustedOrigins(process.env.AIMAESTRO_TRUSTED_ORIGINS),
        }
        originCtxAt = Date.now()
      }
      return originCtx
    },
  })
  globalThis._originGuard = originGuard
  console.log(`[origin-guard] mode: ${originGuard.mode}`)

  // F058: an opt-in access token for a host exposed to the internet (lib/access-token.mjs). Off when none is set and
  // no module provides the `verifier` extension point (modules load after the server listens; the gate asks each time).
  // A verifier declared on disk turns the gate on before listen, so the host is never open while the module loads or
  // after it fails to load: until a verifier is loaded, a module credential is refused (verifier-unavailable)
  let verifierDeclaredBy = []
  try { verifierDeclaredBy = verifierDeclared() } catch (err) { console.warn(`[access-token] could not read the modules folder: ${err.message}`) }
  const accessGate = createAccessGate({
    getVerifier: () => (globalThis._privateParts?.hasVerifier ? globalThis._privateParts.verify : null),
    getVerifierExpected: () => verifierDeclaredBy.length > 0,
    // only the verifier module's declared sign-in routes (its start page, an OAuth callback) are open; nothing else of a module is
    getOpenPaths: () => globalThis._privateParts?.verifierOpenPaths || [],
    checkAgentBearer: async (agentId, bearer) => (await import('./services/sessions-service.ts')).isAgentBearer(agentId, bearer),
    // amp 'require' (docs/design/F058-AMP-BEHIND-THE-GATE.md): an approved AMP key opens /api/v1/*; validateApiKey refuses pending and revoked keys
    checkAmpKey: async (bearer) => !!(await import('./lib/amp-auth.ts')).validateApiKey(bearer),
    checkAttachmentLink: async (id, token) => (await import('./lib/amp-attachments.ts')).verifyToken(id, token),
    getApprovalRequired: async () => (await import('./services/amp-registrations-service.ts')).isApprovalRequired(),
  })
  globalThis._accessGate = accessGate
  console.log(`[access-token] ${accessGate.enabled ? `on (loopback ${accessGate.loopback}, amp ${accessGate.amp}${verifierDeclaredBy.length ? `; verifier declared by ${verifierDeclaredBy.join(', ')}: module credentials are refused until it loads` : ''})` : 'off: no token set and no module declares a verifier'}`)
  if (accessGate.enabled && accessGate.loopback === 'allow') {
    console.log('[access-token] loopback requests with no X-Forwarded-For pass without the token (the hook, the scripts). A proxy on this machine that adds no such header (nginx proxy_pass without it, stunnel, HAProxy or nginx in TCP mode) would open the host: set AIMAESTRO_ACCESS_TOKEN_LOOPBACK=require there (SECURITY.md, "Access token")')
  }
  const readAccessForm = (req, limit = 4096) => new Promise((resolve) => {
    let body = ''
    req.on('data', (c) => { body += c; if (body.length > limit) { body = body.slice(0, limit); req.destroy() } })
    req.on('end', () => resolve(body)); req.on('error', () => resolve(body)); req.on('close', () => resolve(body))
  })
  const page = (res, status, html) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html) }
  const tooMany = async (res, delay) => {
    await new Promise((r) => setTimeout(r, delay))
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '2' }); res.end(JSON.stringify({ error: 'too many failed tokens' }))
  }

  // Who is calling, worked out by the server for the message routes (lib/caller-identity.ts). The routes
  // read it from a request header that is stripped from every incoming request first.
  const callerIdentity = await import('./lib/caller-identity.ts')
  const callerResolver = callerIdentity.createCallerResolver()
  console.log(`[caller-identity] mode: ${callerResolver.mode()}`)

  const remoteAgentLookup = async () => {
    const { getAgent, getAgentByName } = await import('./lib/agent-registry.ts')
    return (idOrName) => isRemoteDeployment(getAgent(idOrName) || getAgentByName(idOrName))
  }

  const server = createServer(async (req, res) => {
    let member = false
    try {
      callerIdentity.stripCallerHeader(req)
      stripInternalHeaders(req)
      setInternalHeader(req, CLIENT_ADDRESS_HEADER, String(req.socket?.remoteAddress || 'unknown'))
      if (!accessGate.enabled) {
        setInternalHeader(req, HEALTH_FULL_HEADER, '1'); setInternalHeader(req, MESH_OK_HEADER, '1')
        const kind = accessKind(req.method, req.url)
        const why = isLoopback(req.socket?.remoteAddress) && !req.headers['x-forwarded-for'] ? 'loopback' : 'off'
        if (kind) res.once('finish', () => recordAccess(req, { kind, why, status: res.statusCode }))
      }
      if (!originGuard.check(req).allow) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'cross-origin request refused', origin: req.headers.origin || null }))
        return
      }
      // F058: the access token, when one is set. The access page sets the browser's cookie; everything else
      // carries the cookie or a Bearer, or is loopback / signed AMP (see lib/access-token.mjs).
      if (accessGate.enabled) {
        const [pathOnly, queryPart] = String(req.url || '').split('?')
        // The token never travels in the clear: no prompt for it, no pairing, on plain HTTP from a LAN or the internet
        const safe = tokenTransportSafe(req)
        if (!safe && (pathOnly === ACCESS_PATH || pathOnly === PAIR_PATH)) {
          if (pathOnly === ACCESS_PATH) { page(res, 403, insecurePage()); return }
          res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ error: 'https required', reason: 'insecure-transport' }))
          return
        }
        if (pathOnly === ACCESS_PATH) {
          if (req.method === 'POST') {
            const form = parseForm(await readAccessForm(req))
            const next = safeNext(form.next)
            if (await accessGate.accepts(form.token, req)) {
              res.writeHead(303, { Location: next, 'Set-Cookie': cookieHeader(form.token, { secure: isSecure(req) }), 'Cache-Control': 'no-store' })
              res.end()
              return
            }
            const m = accessGate.miss(req)
            if (m.delay) { await tooMany(res, m.delay); return }
            page(res, 401, accessPage({ next, error: true }))
            return
          }
          page(res, 200, accessPage({ next: new URLSearchParams(queryPart || '').get('next') || '/' }))
          return
        }
        // The phone app trades the QR code's one-time code for the token: { code } -> { token, deviceTokenId }.
        // deviceTokenId stays null until per-device tokens exist. A wrong code counts like a wrong token.
        if (pathOnly === PAIR_PATH && req.method === 'POST') {
          res.once('finish', () => recordAccess(req, { kind: 'way-in', why: 'pair-code', status: res.statusCode }))
          let code = ''
          try { code = String(JSON.parse(await readAccessForm(req)).code || '') } catch { /* not JSON: a wrong code */ }
          const token = accessGate.redeemPairCode(code)
          if (token) {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
            res.end(JSON.stringify({ token, deviceTokenId: null }))
            return
          }
          const m = accessGate.miss(req)
          if (m.delay) { await tooMany(res, m.delay); return }
          res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ error: 'unauthorized', reason: 'wrong-code' }))
          return
        }
        if (pathOnly === LOGOUT_PATH && req.method === 'POST') {
          res.writeHead(303, { Location: ACCESS_PATH, 'Set-Cookie': clearCookieHeader(), 'Cache-Control': 'no-store' })
          res.end()
          return
        }
        const gate = await accessGate.check(req)
        const kind = accessKind(req.method, req.url)
        // Closed: a member's request that AI Maestro's owner has to make (lib/member-access.mjs)
        member = gate.allow && gate.why === 'verifier'
        const refused = member ? memberRefusal(req, await remoteAgentLookup()) : null
        if (kind || refused) res.once('finish', () => recordAccess(req, { kind: kind || 'other', why: gate.why, subject: gate.subject, role: gate.role, status: res.statusCode, refused: refused || undefined }))
        if (refused) {
          res.writeHead(403, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'owner_only', message: refused }))
          return
        }
        if (gate.allow && gate.why === 'verifier') setInternalHeader(req, SUBJECT_HEADER, JSON.stringify({ subject: gate.subject, role: gate.role }))
        // On an open path, what the caller's credential alone would get (a miss is never counted)
        const behind = gate.allow && gate.why === 'open-path' && (/health/i.test(pathOnly) || pathOnly === '/api/v1/route' || req.headers['x-forwarded-from'])
          ? await accessGate.check(req, { ignoreOpen: true, count: false }) : gate
        // The health route is open so a load balancer needs no token, but its counts are only for a caller the gate accepts
        if (gate.allow && (gate.why !== 'open-path' || (/health/i.test(pathOnly) && behind.allow))) setInternalHeader(req, HEALTH_FULL_HEADER, '1')
        // X-Forwarded-From counts as a mesh host only for the shared token or loopback (the mesh's own calls)
        if (behind.allow && MESH_OK_WHY.has(behind.why)) setInternalHeader(req, MESH_OK_HEADER, '1')
        // Without the marker no route may read X-Forwarded-From (the quarantine routes made such a caller a peer host)
        else stripInternalHeaders(req, ['x-forwarded-from'])
        if (!gate.allow) {
          if (gate.why === 'too-many') { await tooMany(res, gate.delay); return }
          if (gate.why === 'verifier-unavailable') {
            if (wantsPage(req.headers, req.method)) { page(res, 503, unavailablePage()); return }
            res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '10' })
            res.end(JSON.stringify({ error: 'sign-in unavailable', reason: gate.why }))
            return
          }
          if (gate.why === 'insecure-transport') {
            if (wantsPage(req.headers, req.method)) { page(res, 403, insecurePage()); return }
            res.writeHead(403, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'https required', reason: gate.why }))
            return
          }
          if (wantsPage(req.headers, req.method)) { page(res, safe ? 401 : 403, safe ? accessPage({ next: req.url || '/' }) : insecurePage()); return }
          res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="AI Maestro"' })
          res.end(JSON.stringify({ error: 'unauthorized', reason: gate.why }))
          return
        }
      }
      // CORS for /api (was a fixed "*" in next.config.js): enforce mode reflects only allowed origins
      if (MAESTRO_MODE !== 'headless' && req.url?.startsWith('/api/')) {
        if (originGuard.mode !== 'enforce') res.setHeader('Access-Control-Allow-Origin', '*')
        else if (originGuard.originAllowed(req)) { res.setHeader('Access-Control-Allow-Origin', req.headers.origin); res.setHeader('Vary', 'Origin') }
      }
      compressJson(req, res)
      const parsedUrl = parse(req.url, true)

      // An agent on another machine, through its agent server: with its own token it is that agent, gate on or off
      const speaksFor = claimedAgent(req)
      if (speaksFor) {
        const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1]
        if (bearer && await (await import('./services/sessions-service.ts')).isAgentBearer(speaksFor, bearer).catch(() => false)) {
          callerIdentity.setCallerHeader(req, { kind: 'agent', agentId: speaksFor, via: 'key', mode: callerResolver.mode() })
        }
      }

      if (callerIdentity.isProtectedPath(parsedUrl.pathname)) {
        const resolved = await callerResolver.resolve(req)
        if (resolved.refused) {
          res.writeHead(resolved.refused.status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(resolved.refused.data))
          return
        }
        callerIdentity.setCallerHeader(req, resolved.caller)
      }

      // Internal endpoint for PTY debug info - served directly from server.mjs
      // This allows access to the in-memory sessions map
      if (parsedUrl.pathname === '/api/internal/pty-sessions') {
        res.setHeader('Content-Type', 'application/json')
        const sessionInfo = []
        terminalSessions.forEach((state, name) => {
          sessionInfo.push({
            name,
            clients: state.clients?.size || 0,
            hasPty: !!state.ptyProcess,
            pid: state.ptyProcess?.pid || null,
            hasCleanupTimer: !!state.cleanupTimer,
            lastActivity: sessionActivity.get(name) || null
          })
        })
        res.end(JSON.stringify({
          activeSessions: terminalSessions.size,
          sessions: sessionInfo,
          timestamp: new Date().toISOString()
        }))
        return
      }

      // Any other call to a host that asks for an access token: the browser cannot have that token, so this host adds it
      // (lib/https-agent-calls.ts sends those calls here). Only a configured host with a token; never twice
      const peerPath = parsePeerPath(req.url)
      if (peerPath) {
        const peer = getConfiguredHosts().find(h => h.id === peerPath.hostId && h.token && h.enabled !== false)
        if (!peer || req.headers['x-aim-forwarded']) {
          res.writeHead(404, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'unknown host' }))
          return
        }
        forwardToPeer(req, res, peer.url, peerPath.path, getConfiguredHosts())
        return
      }

      // An agent of another host, asked for here (the dashboard on HTTPS cannot call that host over plain HTTP, so
      // lib/https-agent-calls.ts sends those calls to this host): forward it to the agent's host, server to server.
      // Only real agent ids, only agents this host does not have, only to a peer that owns the agent; never twice.
      const agentPath = /^\/api\/agents\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/|$)/i.exec(parsedUrl.pathname || '')
      if (agentPath && !req.headers['x-aim-forwarded']) {
        const { getAgent } = await import('./lib/agent-registry.ts')
        if (!getAgent(agentPath[1])) {
          const { findPeerHostUrl } = await import('./lib/owning-host.ts')
          const owner = await findPeerHostUrl(agentPath[1]).catch(() => undefined)
          if (owner) {
            forwardToPeer(req, res, owner, req.url, getConfiguredHosts())
            return
          }
        }
      }

      // The agent signals board (public/signals/), here so headless hosts such as mini-lola's kiosk serve it too
      const signalsFile = { '/signals': 'index.html', '/signals/': 'index.html', '/signals/signals.js': 'signals.js', '/signals/layout.mjs': 'layout.mjs' }[parsedUrl.pathname]
      if (signalsFile && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': signalsFile.endsWith('html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' })
        res.end(fs.readFileSync(path.join(process.cwd(), 'public/signals', signalsFile)))
        return
      }

      // Routes of modules (lib/modules.mjs, extension point `routes`), outside Next and the headless router
      if (globalThis._privateParts?.handleRequest && await globalThis._privateParts.handleRequest(req, res, parsedUrl.pathname)) return

      if (member) await serveAsMember(() => handleRequest(req, res, parsedUrl))
      else await handleRequest(req, res, parsedUrl)
    } catch (err) {
      console.error('Error handling request:', err)
      res.statusCode = 500
      res.end('Internal server error')
    }
  })

  // WebSocket server for terminal connections
  const wss = new WebSocketServer({ noServer: true })

  // Handle remote worker connections (proxy WebSocket to remote host)
  // With retry logic for flaky networks
  // trackActivity: only for cloud containers, which have no status of their own. A peer host
  // reports its agents' status over /mesh; counting relay traffic made them flicker Working.
  // noChat: why chat frames stop here, for a machine whose terminal does not know them (it would ignore them in silence)
  // upstreamHeaders: sent on the upstream WebSocket only (an agent's bearer, a host's access token); never logged, never sent to the client
  /**
 * F156: a terminal that never changes the size of the agent's tmux window (a phone). Its own tmux client, attached
 * with ignore-size at the window's size, which the page is told (fixed-size); its resize messages are dropped, other
 * protocol frames too (never typed), and closing the socket detaches only this client, never the session.
 * It follows the window: a desktop that resizes it resizes this client too, and the page gets a new fixed-size.
 */
async function attachOwnTerminal(ws, sessionName, socketPath) {
  const onSocket = socketPath ? { socketPath } : {}
  const { sessionExistsSync, getRuntime: getRt } = await import('./lib/agent-runtime.ts')
  if (!sessionExistsSync(sessionName, socketPath)) {
    try { ws.send(JSON.stringify({ type: 'error', message: `Failed to attach to session "${sessionName}".`, details: 'tmux session not found' })) } catch { /* gone */ }
    ws.close(4004, 'no_tmux_session')
    return
  }
  const size = (await tmuxRt.windowClientSizeAsync(sessionName, onSocket).catch(() => null)) || { cols: 80, rows: 24 }
  if (ws.readyState !== 1) return
  const { command, args } = getRt().getAttachCommand(sessionName, socketPath, { ignoreSize: true })
  let ptyProcess
  try {
    ptyProcess = pty.spawn(command, args, { name: 'xterm-256color', ...size, cwd: process.env.HOME || process.cwd(), env: tmuxRt.attachEnv(process.env) })
  } catch (err) {
    ws.close(1011, `PTY spawn failed: ${err.message}`)
    return
  }
  // At once: a phone's connection that drops (reset) during the history read below must not leave its client running
  // Follow the window: a poll every 2 s, not a tmux hook (hooks are global server state, shared with the user's
  // config and every agent). An ignore-size client at exactly the window's size never changes the window.
  let current = size, busy = false
  const follow = setInterval(async () => {
    if (busy) return
    busy = true
    const next = await tmuxRt.windowClientSizeAsync(sessionName, onSocket).catch(() => null)
    busy = false
    if (!next || ws.readyState !== 1 || (next.cols === current.cols && next.rows === current.rows)) return
    current = next
    try { ws.send(JSON.stringify({ type: 'fixed-size', ...next })) } catch { return } // before the redraw, so the page is at the new size
    try { ptyProcess.resize(next.cols, next.rows) } catch { /* exited */ }
  }, 2000)
  const detach = () => { clearInterval(follow); try { ptyProcess.kill() } catch { /* already gone */ } }
  ws.on('close', detach)
  ws.on('error', detach)
  if (ws.readyState !== 1) { detach(); return }
  trackSessionActivity(sessionName)
  console.log(`[PTY] ${sessionName}: own client (noResize) at ${size.cols}x${size.rows}`)
  ws.send(JSON.stringify({ type: 'fixed-size', ...size }))
  ws.send(JSON.stringify({ type: 'server-caps', tmuxScroll: false }))
  let live = false
  ptyProcess.onData((data) => { if (live && ws.readyState === 1) { try { ws.send(data) } catch { /* gone */ } } })
  // tmux before 3.2 refuses ignore-size: the attach exits at once
  ptyProcess.onExit(() => { if (ws.readyState === 1) ws.close(1000, 'PTY exited (noResize needs tmux 3.2 or later)') })
  // History first, then live output; the attach redraw in between is dropped (the history has that screen)
  const history = await tmuxRt.captureHistoryAsync(sessionName, 5000, { ...onSocket, timeout: 3000 }).catch(() => '')
  if (ws.readyState !== 1) { detach(); return }
  if (history && history.trim()) ws.send(history.replace(/\n/g, '\r\n'))
  setTimeout(() => { live = true; if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'history-complete' })) }, 150)
  ws.on('message', (data) => {
    const text = data.toString()
    const frame = protocolFrame(text)
    if (frame) {
      if (frame.type === 'ping' && ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' }))
      return // resize and everything else: dropped, never typed
    }
    personTyped(sessionName, text)
    try { ptyProcess.write(text) } catch { /* exited */ }
  })
}

function handleRemoteWorker(clientWs, sessionName, workerUrl, extraParams = '', trackActivity = false, upstreamHeaders = undefined, noChat = null) {
    const MAX_RETRIES = 5
    const RETRY_DELAYS = [500, 1000, 2000, 3000, 5000] // Exponential backoff
    let retryCount = 0
    let workerWs = null
    let clientClosed = false
    const messageQueue = [] // Buffer client messages until remote connects

    // Build WebSocket URL for remote worker
    const workerWsUrl = `${workerUrl}/term?name=${encodeURIComponent(sessionName)}${extraParams}`
      .replace(/^http:/, 'ws:')
      .replace(/^https:/, 'wss:')

    // Send status message to client
    function sendStatus(message, type = 'info') {
      if (clientWs.readyState === 1) {
        try {
          clientWs.send(JSON.stringify({ type: 'status', message, statusType: type }))
        } catch (e) {
          // Ignore send errors
        }
      }
    }

    // Register client message handler IMMEDIATELY so early messages
    // (e.g. chat:requestHistory sent on connect) are not lost
    clientWs.on('message', (data) => {
      const frame = noChat ? protocolFrame(data.toString()) : null
      if (frame && /^(chat|call):/.test(frame.type)) {
        sendFrames(clientWs, chatFrameFailure(frame, noChat))
        return
      }
      if (workerWs && workerWs.readyState === WebSocket.OPEN) {
        workerWs.send(data)
      } else {
        // Remote not connected yet — queue for later
        messageQueue.push(data)
      }
    })

    clientWs.on('close', () => {
      clientClosed = true
      console.log(`🌐 [REMOTE] Client disconnected from ${sessionName}`)
      if (workerWs && workerWs.readyState === WebSocket.OPEN) {
        workerWs.close()
      }
    })

    clientWs.on('error', (error) => {
      clientClosed = true
      console.error(`🌐 [REMOTE] Client error for ${sessionName}:`, error.message)
      if (workerWs && workerWs.readyState === WebSocket.OPEN) {
        workerWs.close()
      }
    })

    // Attempt connection with retry
    function attemptConnection() {
      if (clientClosed) {
        console.log(`🌐 [REMOTE] Client closed, aborting connection to ${sessionName}`)
        return
      }

      if (retryCount > 0) {
        console.log(`🌐 [REMOTE] Retry ${retryCount}/${MAX_RETRIES} connecting to ${workerUrl}`)
        sendStatus(`Retrying connection (${retryCount}/${MAX_RETRIES})...`, 'warning')
      } else {
        console.log(`🌐 [REMOTE] Connecting to remote worker: ${workerUrl}`)
        sendStatus('Connecting to remote host...', 'info')
      }

      workerWs = upstreamHeaders ? new WebSocket(workerWsUrl, { headers: upstreamHeaders }) : new WebSocket(workerWsUrl)

      // Set connection timeout
      const connectionTimeout = setTimeout(() => {
        if (workerWs.readyState === WebSocket.CONNECTING) {
          console.log(`🌐 [REMOTE] Connection timeout for ${sessionName}`)
          workerWs.terminate()
        }
      }, 10000) // 10 second timeout

      workerWs.on('open', () => {
        clearTimeout(connectionTimeout)
        console.log(`🌐 [REMOTE] Connected to ${sessionName} at ${workerUrl}`)
        sendStatus('Connected to remote host', 'success')

        // Reset retry count on successful connection
        retryCount = 0

        if (trackActivity) sessionActivity.set(sessionName, Date.now())

        // Flush queued messages (e.g. chat:requestHistory sent before remote connected)
        while (messageQueue.length > 0) {
          const queued = messageQueue.shift()
          if (workerWs.readyState === WebSocket.OPEN) {
            workerWs.send(queued)
          }
        }

        // Proxy messages: remote worker → browser
        workerWs.on('message', (data) => {
          // Convert Buffer to string if needed
          const dataStr = typeof data === 'string' ? data : data.toString('utf8')

          if (clientWs.readyState === 1) { // WebSocket.OPEN
            // Send as string (browser expects string)
            clientWs.send(dataStr)

            if (trackActivity && dataStr.length >= 3) {
              sessionActivity.set(sessionName, Date.now())
            }
          }
        })

        // Handle remote worker disconnection
        workerWs.on('close', (code, reason) => {
          console.log(`🌐 [REMOTE] Worker disconnected: ${sessionName} (${code}: ${reason})`)
          if (clientWs.readyState === 1) {
            clientWs.close(1000, 'Remote worker disconnected')
          }
        })

        workerWs.on('error', (error) => {
          console.error(`🌐 [REMOTE] Error from ${sessionName}:`, error.message)
          if (clientWs.readyState === 1) {
            clientWs.close(1011, 'Remote worker error')
          }
        })
      })

      workerWs.on('error', (error) => {
        clearTimeout(connectionTimeout)
        console.error(`🌐 [REMOTE] Failed to connect to ${workerUrl}:`, error.message)

        // Retry if we haven't exceeded max retries
        if (retryCount < MAX_RETRIES && !clientClosed) {
          const delay = RETRY_DELAYS[retryCount] || RETRY_DELAYS[RETRY_DELAYS.length - 1]
          retryCount++
          sendStatus(`Connection failed, retrying in ${delay / 1000}s...`, 'warning')
          setTimeout(attemptConnection, delay)
        } else {
          const errorMsg = retryCount >= MAX_RETRIES
            ? `Cannot connect after ${MAX_RETRIES} retries - network may be unstable`
            : `Cannot connect to remote worker: ${error.message}`
          console.error(`🌐 [REMOTE] Giving up on ${sessionName}: ${errorMsg}`)
          sendStatus(errorMsg, 'error')
          if (clientWs.readyState === 1) {
            // Use code 4000 to signal permanent failure - client should NOT retry
            clientWs.close(4000, errorMsg)
          }
        }
      })
    }

    // Handle early client disconnection
    clientWs.on('close', () => {
      clientClosed = true
      if (workerWs && workerWs.readyState === WebSocket.CONNECTING) {
        workerWs.terminate()
      }
    })

    // Start connection attempt
    attemptConnection()
  }

  // NOTE: Container agent handling removed - not yet implemented
  // Future: Add handleContainerAgent() when cloud deployment is supported

  // WebSocket server for AMP real-time delivery (/v1/ws)
  const ampWss = new WebSocketServer({ noServer: true })

  ampWss.on('connection', readWhenReady(async (ws) => {
    try {
      // Dynamically import the AMP WebSocket handler (compiled from TypeScript)
      const { handleAMPWebSocket } = await import('./lib/amp-websocket.ts')
      handleAMPWebSocket(ws)
    } catch (err) {
      console.error('[AMP-WS] Failed to load handler:', err)
      ws.close(1011, 'Internal error')
    }
  }))

  // WebSocket server for status updates
  const statusWss = new WebSocketServer({ noServer: true })

  statusWss.on('connection', async (ws) => {
    console.log('[STATUS-WS] Client connected')
    statusSubscribers.add(ws)

    // Before the fetch: a client can leave while it runs
    ws.on('close', () => {
      console.log('[STATUS-WS] Client disconnected')
      statusSubscribers.delete(ws)
    })

    ws.on('error', (err) => {
      console.error('[STATUS-WS] Error:', err)
      statusSubscribers.delete(ws)
    })

    // Send current status to new subscriber (including hook states)
    try {
      const response = await fetch(`http://localhost:${port}/api/sessions/activity`)
      const data = await response.json()
      ws.send(JSON.stringify({ type: 'initial_status', activity: data.activity || {}, snapshots: data.snapshots || {} }))
    } catch (err) {
      console.error('[STATUS-WS] Failed to fetch initial status:', err)
      // Fallback to basic activity
      const currentStatus = {}
      sessionActivity.forEach((timestamp, sessionName) => {
        currentStatus[sessionName] = {
          lastActivity: new Date(timestamp).toISOString(),
          status: (Date.now() - timestamp) / 1000 > 3 ? 'idle' : 'active'
        }
      })
      ws.send(JSON.stringify({ type: 'initial_status', activity: currentStatus }))
    }
  })

  // ─── Meeting Chat WebSocket (/meeting-chat?meetingId=X) ──────────────────
  // Shared-timeline broadcast: clients subscribe to a meetingId and receive
  // all messages + loop guard updates in real time.

  const meetingChatWss = new WebSocketServer({ noServer: true })

  // Map<meetingId, Set<WebSocket>>
  const meetingChatSubscribers = new Map()

  meetingChatWss.on('connection', (ws, query) => {
    let subscribedMeetingId = null

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString())

        if (msg.type === 'subscribe' && msg.meetingId) {
          // Unsubscribe from previous meeting if any
          if (subscribedMeetingId) {
            const prev = meetingChatSubscribers.get(subscribedMeetingId)
            if (prev) {
              prev.delete(ws)
              if (prev.size === 0) meetingChatSubscribers.delete(subscribedMeetingId)
            }
          }

          subscribedMeetingId = msg.meetingId
          if (!meetingChatSubscribers.has(subscribedMeetingId)) {
            meetingChatSubscribers.set(subscribedMeetingId, new Set())
          }
          meetingChatSubscribers.get(subscribedMeetingId).add(ws)
          console.log(`[MEETING-CHAT-WS] Client subscribed to meeting ${subscribedMeetingId} (${meetingChatSubscribers.get(subscribedMeetingId).size} clients)`)

          // Send ack
          ws.send(JSON.stringify({ type: 'subscribed', meetingId: subscribedMeetingId }))
        }
      } catch {
        // Ignore malformed messages
      }
    })

    ws.on('close', () => {
      if (subscribedMeetingId) {
        const subs = meetingChatSubscribers.get(subscribedMeetingId)
        if (subs) {
          subs.delete(ws)
          if (subs.size === 0) meetingChatSubscribers.delete(subscribedMeetingId)
        }
        console.log(`[MEETING-CHAT-WS] Client disconnected from meeting ${subscribedMeetingId}`)
      }
    })

    ws.on('error', () => {
      if (subscribedMeetingId) {
        const subs = meetingChatSubscribers.get(subscribedMeetingId)
        if (subs) {
          subs.delete(ws)
          if (subs.size === 0) meetingChatSubscribers.delete(subscribedMeetingId)
        }
      }
    })
  })

  /**
   * Broadcast a meeting chat message to all subscribed WebSocket clients.
   */
  function broadcastMeetingChatMessage(meetingId, message) {
    const subs = meetingChatSubscribers.get(meetingId)
    if (!subs || subs.size === 0) return

    const payload = JSON.stringify({ type: 'message', data: message })
    let sent = 0
    for (const ws of subs) {
      if (ws.readyState === 1) {
        try {
          ws.send(payload)
          sent++
        } catch { /* ignore */ }
      }
    }
    if (sent > 0) {
      console.log(`[MEETING-CHAT-WS] Broadcast message to ${sent} client(s) in meeting ${meetingId}`)
    }
  }

  /**
   * Broadcast loop guard status update to all subscribed WebSocket clients.
   */
  function broadcastMeetingLoopGuard(meetingId, loopGuardData) {
    const subs = meetingChatSubscribers.get(meetingId)
    if (!subs || subs.size === 0) return

    const payload = JSON.stringify({ type: 'loopGuard', data: loopGuardData })
    for (const ws of subs) {
      if (ws.readyState === 1) {
        try { ws.send(payload) } catch { /* ignore */ }
      }
    }
  }

  // Expose broadcast functions so API routes can call them
  globalThis.__meetingChatBroadcast = broadcastMeetingChatMessage
  globalThis.__meetingLoopGuardBroadcast = broadcastMeetingLoopGuard

  // /companion-ws: kept only for phone app builds before 1.0.1 (2026-10-30), whose calls send the person's words
  // here as voice:transcript. They go to the agent itself, like /chat typed messages. Nothing is spoken back on
  // this socket: agent voice goes through lib/speech.mjs and the speaking side (calls use call:said on /term).
  const companionWss = new WebSocketServer({ noServer: true })
  companionWss.on('connection', (ws, query) => {
    const agentId = query.agent
    if (!agentId || typeof agentId !== 'string') {
      ws.close(1008, 'agent parameter required')
      return
    }
    ws.on('message', (raw) => {
      let data
      try { data = JSON.parse(raw.toString()) } catch { return }
      if (data?.type !== 'voice:transcript' || typeof data.text !== 'string') return
      const text = data.text.trim()
      if (!text) return
      import('./services/agents-chat-service.ts')
        .then(({ sendChatMessage }) => sendChatMessage(agentId, text, { answering: true }))
        .then((result) => { if (result.error) console.error('[COMPANION-WS] voice:transcript delivery failed:', result.error) })
        .catch((err) => console.error('[COMPANION-WS] voice:transcript error:', err))
    })
    ws.on('error', (err) => console.error('[COMPANION-WS] Error:', err.message))
  })

  // ── Streaming chat (Agent SDK runtime) ───────────────────────────────
  // Drives Claude via the Agent SDK in stream-json mode (NOT tmux). One
  // persistent per-agent SDK session (lib/streaming-runtime.mjs): resume-aware,
  // subscription auth, canUseTool permission cards. Isolated from /term.
  const streamChatWss = new WebSocketServer({ noServer: true })
  streamChatWss.on('connection', readWhenReady(async (ws, query) => {
    let agentKey = (query.agentId || query.name || '').toString()
    let workingDir = null, agentName = null, agentId = null, resumeSessionId = null, refusal = null, agentRecord = null
    try {
      const { getAgent, getAgentByName } = await import('./lib/agent-registry.ts')
      const agent = (query.agentId && getAgent(query.agentId)) || (query.name && getAgentByName(query.name))
      workingDir = getAgentWorkingDir(agent)
      agentName = agent?.name || agent?.alias || (query.name || null)
      agentId = agent?.id || null
      agentRecord = agent
      // One session per agent, whether the client names it by id or by name
      if (agentId) agentKey = agentId
      // Only one mode runs at a time: never a stream while the agent's terminal, or its own session
      // outside AI Maestro, is running (two processes on one conversation corrupt it, and both answer).
      // A name that is not a valid session name cannot be live (hasSessionSync returns false for it).
      const live = getStreamSession(agentKey)
      const { cannotBeStarted } = await import('./types/agent.ts')
      if (agent && cannotBeStarted(agent)) {
        refusal = `${agentName} connects over AMP and has no stream.`
      } else if (agent?.deployment?.type === 'cloud') {
        // The session would run on this computer, not where the agent lives
        refusal = `${agentName} runs in a container or on another machine and has no stream. Use its terminal instead.`
      } else if (!live || live.exited) {
        const tmuxLive = tmuxRt.hasSessionSync(agentName || agentKey, { timeout: 2000 })
        refusal = canStart(agent || { name: agentName }, 'streaming', { tmuxLive })
        if (!refusal) {
          // The agent's own conversation, never another agent's file in a shared folder
          resumeSessionId = resumableSessionId(agent, { dir: workingDir, switchedAt: agent?.runtimeSwitchedAt })
        }
      }
    } catch { /* fall through */ }

    if (refusal) {
      try { ws.send(JSON.stringify({ type: 'stream:error', code: 'runtime_conflict', error: refusal })) } catch {}
      ws.close(1008, 'agent runs in the other mode')
      return
    }

    if (!workingDir || !agentKey) {
      try { ws.send(JSON.stringify({ type: 'stream:error', error: 'Agent has no working directory' })) } catch {}
      ws.close(1008, 'no working directory')
      return
    }

    let session
    const lockId = agentId || agentKey
    const existing = getStreamSession(agentKey)
    const starting = !existing || existing.exited
    // A terminal wake holds this lock while it checks and starts; never start beside it
    if (starting && !claimStart(lockId)) {
      try { ws.send(JSON.stringify({ type: 'stream:error', code: 'runtime_conflict', error: `${agentName || agentKey} is being started right now; try again in a moment` })) } catch {}
      ws.close(1008, 'agent is starting')
      return
    }
    try {
      // Its own account, as in its terminal (#65); without it the session would use this computer's login
      if (starting && agentId && agentRecord?.credential) {
        const { loadAgentCredential } = await import('./lib/streaming-runtime.mjs')
        await loadAgentCredential(agentId, agentRecord.credential)
      }
      // The same model and permission mode its terminal start uses
      const { streamLaunchSettings } = await import('./lib/launch-command.ts')
      session = getOrCreateStreamSession(agentKey, {
        cwd: workingDir,
        agentId: agentId || null,
        agentName,
        resumeSessionId,
        credential: agentRecord?.credential,
        ...streamLaunchSettings(agentRecord),
      })
      if (starting && agentId && agentRecord?.runtimeMode !== 'streaming') {
        import('./lib/agent-registry.ts').then(({ updateAgent }) => updateAgent(agentId, { runtimeMode: 'streaming' })).catch(() => {})
      }
    } catch (err) {
      try { ws.send(JSON.stringify({ type: 'stream:error', error: 'Failed to start streaming session: ' + (err && err.message || err) })) } catch {}
      ws.close(1011, 'runtime error')
      return
    } finally {
      if (starting) releaseStart(lockId)
    }

    session.attach(ws)

    ws.on('message', (data) => {
      let msg
      try { msg = JSON.parse(data.toString()) } catch { return }
      if (msg.type === 'ping') { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' })); return }
      if (msg.type === 'send' && typeof msg.text === 'string' && msg.text.trim()) {
        if (session.exited) { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'stream:error', error: 'Session ended — reopen to start a new one' })); return }
        session.push(msg.text)
        return
      }
      if (msg.type === 'permissionDecision' && msg.requestId) {
        session.resolvePermission(msg.requestId, msg.decision, msg.message)
        return
      }
      // Answers to an AskUserQuestion card. `answers` maps question text to the
      // chosen label (or the user's own words); `freeform` is a reply that is not
      // an answer to any specific question.
      if (msg.type === 'questionAnswer' && msg.requestId) {
        session.resolveQuestion(msg.requestId, msg.answers || {}, msg.freeform || null)
        return
      }
    })

    ws.on('close', () => session.detach(ws))
    ws.on('error', () => session.detach(ws))
  }))

  // One sync channel between hosts: each host publishes its own agents' status (docs/SPEC-MESH-SYNC.md)
  const { getSelfHostId, getPeerHosts } = await import('./lib/hosts-config.ts')
  const { receiveDirectoryEntry } = await import('./lib/mesh-directory-own.ts')
  const mesh = createMesh({
    selfId: getSelfHostId(),
    version: process.env.AIM_RUNNING_VERSION || '?',
    feeds: {
      // Status changes are pushed by notify; the poll catches a report expiring or a session ending
      status: { pollMs: 5_000, get: async () => (await import('./services/sessions-service.ts')).getActivity({ localOnly: true }) },
      // The same list this host's own /api/agents gives, by agent id
      agents: {
        pollMs: 10_000, minGapMs: 2_000,
        get: async () => {
          const r = await (await import('./services/agents-core-service.ts')).listAgents()
          if (!r.data) throw new Error(r.error || 'listAgents failed')
          return Object.fromEntries(r.data.agents.map(a => [a.id, a]))
        },
      },
      // Model, context, cost: changes come from the status line report or the transcript, so a poll is enough
      snapshots: {
        pollMs: 15_000,
        get: async () => (await import('./services/status-snapshots-service.ts')).getLocalSnapshots(),
      },
      // The people directory (inactive ones too), so a peer can link managers and find a person's host without asking
      people: {
        pollMs: 30_000,
        get: async () => {
          const r = (await import('./services/people-service.ts')).listPeople({ includeInactive: true })
          return Object.fromEntries((r.data?.people || []).map(p => [p.id, p]))
        },
      },
      // Who messaged whom in the last few minutes (the World view's pulses)
      worldEvents: {
        pollMs: 5_000,
        get: async () => {
          const events = await (await import('./services/world-events-service.ts')).listLocalWorldEvents(0, getSelfHostId())
          return Object.fromEntries(events.map(e => [e.id, e]))
        },
      },
      // Page feeds (projects, tasks, orgs, teams, task summary, people, paired apps, board cards): each is this host's whole answer, as one item
      ...Object.fromEntries([['projects', 15_000], ['tasks', 15_000], ['orgs', 30_000], ['teams', 60_000], ['taskSummary', 30_000], ['capabilities', 60_000], ['peopleList', 15_000], ['personDevices', 15_000], ['boardCards', 10_000]].map(([name, pollMs]) => [name, {
        pollMs, polledOnly: true,
        get: async () => (await import('./services/mesh-feeds-service.ts')).localFeed(name),
      }])),
      // Email addresses of this host's agents, so a lookup does not ask every host
      emails: {
        pollMs: 30_000,
        get: async () => (await import('./lib/agent-registry.ts')).getEmailIndex(),
      },
      // The mesh directory (F089): this host's whole copy, so names and homes reach every host through any peer
      directory: {
        pollMs: 30_000, polledOnly: true,
        get: async () => (await import('./lib/mesh-directory-own.ts')).publishDirectory(getSelfHostId()),
      },
      sessions: {
        pollMs: 10_000, minGapMs: 2_000,
        get: async () => {
          const { sessions } = await (await import('./services/sessions-service.ts')).listLocalSessions()
          return Object.fromEntries(sessions.map(x => [x.id || x.name, x]))
        },
      },
    },
    copies: { status: peerActivity, agents: peerAgents, sessions: peerSessions, snapshots: peerSnapshots, people: peerPeople, worldEvents: peerWorldEvents, emails: peerFeed('emails'), directory: peerFeed('directory'), ...Object.fromEntries(['projects', 'tasks', 'orgs', 'teams', 'taskSummary', 'capabilities', 'peopleList', 'personDevices', 'boardCards'].map(f => [f, peerFeed(f)])) },
    getPeers: () => getPeerHosts().filter(h => h.enabled !== false),
    // A remote agent's status change reaches this host's pages in under a second. A dropped
    // host's agents are not announced: the page's next fetch no longer has them.
    // `name@host` always (same key as getActivity), the bare name only when no local agent has it.
    onRemoteChange: (feed, hostId, name, info, local) => {
      // A peer's copy going quiet drops it from `copies`; the directory keeps what it learned (F089)
      if (feed === 'directory') { if (info) receiveDirectoryEntry(info); return }
      if (feed !== 'status' || !info) return
      broadcastStatusUpdate(`${name}@${hostId}`, info.status, info.hookStatus, info.notificationType)
      if (!local) broadcastStatusUpdate(name, info.status, info.hookStatus, info.notificationType)
    },
  })
  globalThis._meshNotify = mesh.notify
  // Phones' widgets refresh when the number of agents that need a person changes (lib/widget-push.ts)
  // and the webhooks hear that an agent needs a person (lib/webhook-needs.ts)
  globalThis._statusChanged = () => {
    import('./lib/widget-push.ts').then(m => m.statusChanged()).catch(() => {})
    import('./lib/webhook-needs.ts').then(m => m.needsChanged()).catch(() => {})
  }
  // Not every end is announced (an agent put to sleep), and a restart leaves events in the queue
  setInterval(() => {
    import('./lib/webhook-needs.ts').then(m => m.needsChanged()).catch(() => {})
    import('./lib/webhook-service.ts').then(m => m.sendAllQueued()).catch(() => {})
    // F013: tell a person when an agent of this host is stuck (lib/stall-alarm.ts)
    import('./lib/stall-alarm.ts').then(m => m.stallTick()).catch(() => {})
  }, 60_000).unref?.()

  // The kept mail of agents deleted more than 30 days ago goes for good (AMP 22.5.5)
  setInterval(() => {
    import('./lib/agent-registry.ts').then(m => m.purgeDeletedMail()).catch(err => console.warn('[Deleted agents] Cleanup failed:', err.message))
  }, 3_600_000).unref?.()

  // Store and forward (F089 step 2, B034): messages for a host that did not answer are forwarded again until it does
  setInterval(async () => {
    try {
      const [{ retryOutbox }, { forwardOutboxItem }] = await Promise.all([import('./lib/mesh-outbox.ts'), import('./services/amp-service.ts')])
      await retryOutbox(forwardOutboxItem)
    } catch (err) { console.warn('[Outbox] Retry pass failed:', err.message) }
  }, 60_000).unref?.()

  server.on('upgrade', async (request, socket, head) => {
    const { pathname, query } = parse(request.url, true)
    if (!originGuard.check(request, { upgrade: true }).allow) {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    // F058: the access token covers every WebSocket too (the browser's cookie, a Bearer from apps and peers). The
    // subject header is stripped and set here as on HTTP, so both paths behave the same
    stripInternalHeaders(request)
    let member = false
    let why = 'off'
    if (accessGate.enabled) {
      const gate = await accessGate.check(request, { upgrade: true })
      if (!gate.allow) {
        socket.end(gate.why === 'insecure-transport'
          ? 'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
          : 'HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
        return
      }
      why = gate.why
      member = gate.why === 'verifier'
      const refused = member ? memberSocketRefusal(pathname, query, await remoteAgentLookup()) : null
      if (member && (refused || pathname === '/term')) recordAccess(request, { kind: 'terminal', why, subject: gate.subject, role: gate.role, refused: refused || undefined })
      if (refused) {
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
        return
      }
      if (gate.why === 'verifier') setInternalHeader(request, SUBJECT_HEADER, JSON.stringify({ subject: gate.subject, role: gate.role }))
    }

    if (pathname === '/term' && !member) recordAccess(request, { kind: 'terminal', why })

    if (pathname === '/mesh') {
      mesh.handleUpgrade(request, socket, head)
    } else if (pathname === '/stream-chat') {
      streamChatWss.handleUpgrade(request, socket, head, (ws) => {
        streamChatWss.emit('connection', ws, query)
      })
    } else if (pathname === '/term') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        if (member) closeKeys(ws)
        wss.emit('connection', ws, request, query)
      })
    } else if (pathname === '/status') {
      statusWss.handleUpgrade(request, socket, head, (ws) => {
        statusWss.emit('connection', ws)
      })
    } else if (pathname === '/v1/ws') {
      ampWss.handleUpgrade(request, socket, head, (ws) => {
        ampWss.emit('connection', ws)
      })
    } else if (pathname === '/meeting-chat') {
      meetingChatWss.handleUpgrade(request, socket, head, (ws) => {
        meetingChatWss.emit('connection', ws, query)
      })
    } else if (pathname === '/companion-ws') {
      companionWss.handleUpgrade(request, socket, head, (ws) => {
        companionWss.emit('connection', ws, query)
      })
    } else if (dev && pathname && pathname.startsWith('/_next/')) {
      // Dev only: Next.js attaches its own upgrade listener for HMR
      // (/_next/webpack-hmr). Leave that socket alone instead of destroying it.
    } else {
      socket.destroy()
    }
  })

  wss.on('connection', readWhenReady(async (ws, request, query) => {
    const sessionName = query.name

    if (!sessionName || typeof sessionName !== 'string') {
      ws.close(1008, 'Session name required')
      return
    }

    // SECURITY (GHSA-2vm8-3q4q-wqv3, same class, different door). This name
    // used to be interpolated into tmux SHELL STRINGS further down this file
    // (capture-pane, send-keys, paste-buffer). The advisory covers the HTTP
    // route; this WebSocket is a second unauthenticated path to the same
    // primitive, and it validated only that the name was a non-empty string.
    //
    // Since F026 Phase 0 those calls are argv-only through lib/tmux-runtime.mjs,
    // which validates the target again on every call. Rejecting here as well
    // keeps a bad name from reaching the registry lookups and log lines below.
    if (!isValidSessionName(sessionName)) {
      console.warn(`[Security] Rejected WebSocket session name: ${JSON.stringify(sessionName).slice(0, 80)}`)
      ws.close(1008, 'Invalid session name')
      return
    }

    // ── Chat-only WebSocket connection ─────────────────────────────────
    // Lightweight connection that only participates in chat:* protocol.
    // Skips PTY attach, history capture, and raw terminal broadcast.
    if (query.chatOnly === '1') {
      // Remote host: proxy the chatOnly WebSocket to the remote server
      if (query.host && typeof query.host === 'string') {
        try {
          const host = getHostById(query.host)
          if (!host) {
            ws.close(1008, `Host not found: ${query.host}`)
            return
          }
          if (!isSelf(host.id)) {
            console.log(`[Chat] Proxying chat-only WS for ${sessionName} to remote host ${host.id}`)
            handleRemoteWorker(ws, sessionName, host.url, '&chatOnly=1', false, hostAuthHeaders(host))
            return
          }
          // isSelf — fall through to local chatOnly handling
        } catch (err) {
          console.error(`[Chat] Error routing chatOnly to remote host:`, err)
          ws.close(1011, 'Remote host routing error')
          return
        }
      }

      // Get or create minimal session state for chatClients
      let sessionState = terminalSessions.get(sessionName)
      const isStub = !sessionState
      console.log(`[Chat] Chat-only client connected for ${sessionName} (${isStub ? 'new stub' : 'existing session, hasPTY=' + !!sessionState?.ptyProcess + ', chatClients=' + (sessionState?.chatClients?.size ?? 0)})`)
      if (!sessionState) {
        // No terminal session exists — create a stub for chat-only clients
        sessionState = {
          clients: new Set(),
          chatClients: new Set(),
          ptyProcess: null,
          logStream: null,
          loggingEnabled: false,
          cleanupTimer: null,
          jsonlWatcher: null,
          jsonlFileSize: 0,
          jsonlFilePath: null,
        }
        terminalSessions.set(sessionName, sessionState)
      }

      // Initialize chatClients if missing (existing sessions before this change)
      if (!sessionState.chatClients) {
        sessionState.chatClients = new Set()
      }

      addChatClient(sessionState.chatClients, ws)

      ws.on('message', async (data) => {
        try {
          const parsed = JSON.parse(data.toString())

          // Heartbeat ping/pong for chatOnly connections
          if (parsed.type === 'ping') {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' }))
            return
          }

          if (!(await handleChatFrame(ws, sessionName, sessionState, parsed)) && typeof parsed.type === 'string') {
            console.warn(`[Chat] Dropping unknown frame '${parsed.type}' on the chat socket for ${sessionName}`)
          }
        } catch { /* not JSON, ignore */ }
      })

      ws.on('close', () => {
        console.log(`[Chat] Chat-only client disconnected from ${sessionName}`)
        // Route through the shared disconnect so cleanup is scheduled only when
        // BOTH terminal and chat clients are gone (and the permission poll stops).
        handleClientDisconnect(ws, sessionName, sessionState, 'chat-close')
      })

      ws.on('error', () => {
        handleClientDisconnect(ws, sessionName, sessionState, 'chat-error')
      })

      return // Skip all PTY/terminal setup below
    }

    // Check if this is a remote host connection
    if (query.host && typeof query.host === 'string') {
      try {
        const host = getHostById(query.host)

        if (!host) {
          console.error(`🌐 [REMOTE] Host not found: ${query.host}`)
          ws.close(1008, `Host not found: ${query.host}`)
          return
        }

        if (host.enabled === false) {
          console.warn(`🌐 [REMOTE] Host disabled, attempting anyway: ${query.host} (${host.offlineReason || 'no reason'})`)
        }

        // Use isSelf() to determine if this is a local or remote host
        // This is more reliable than checking host.type which may be undefined
        if (!isSelf(host.id)) {
          // Forward original query params (cols, rows, socket) so remote PTY
          // spawns with the correct terminal dimensions
          const forwardParams = []
          if (query.cols) forwardParams.push(`cols=${query.cols}`)
          if (query.rows) forwardParams.push(`rows=${query.rows}`)
          if (query.socket) forwardParams.push(`socket=${encodeURIComponent(query.socket)}`)
          if (query.noResize === '1') forwardParams.push('noResize=1') // F156
          const extraParams = forwardParams.length > 0 ? `&${forwardParams.join('&')}` : ''
          console.log(`🌐 [REMOTE] Routing ${sessionName} to host ${host.id} (${host.url})`)
          handleRemoteWorker(ws, sessionName, host.url, extraParams, false, hostAuthHeaders(host))
          return
        }
        // If isSelf(host.id) is true, fall through to local tmux handling
      } catch (error) {
        console.error(`🌐 [REMOTE] Error routing to remote host:`, error)
        ws.close(1011, 'Remote host routing error')
        return
      }
    }

    const socketPath = query.socket || undefined

    // Cloud-agent dispatch: if the requested session belongs to an agent with
    // deployment.type === 'cloud', proxy the WebSocket to the agent's container
    // via handleRemoteWorker. The container's in-process ai-maestro-agent server
    // speaks the same /term protocol the host server speaks (initial connected
    // handshake, raw PTY frames, JSON input messages), so the proxy is a plain
    // WS-to-WS pipe — no protocol bridging.
    try {
      const { getAgent, getAgentByName } = await import('./lib/agent-registry.ts')
      // sessionName may be either the agent's name or its UUID. Try ID first.
      const cloudAgent = getAgent(sessionName) || getAgentByName(sessionName)
      if (cloudAgent?.deployment?.type === 'cloud') {
        const cloudWsUrl = cloudAgent.deployment.cloud?.websocketUrl
        if (!cloudWsUrl) {
          console.error(`☁️  [CLOUD] Agent ${sessionName} has deployment.type=cloud but no websocketUrl`)
          ws.close(1011, 'Cloud agent missing websocketUrl')
          return
        }
        // websocketUrl is shape "ws://localhost:<port>/term"; strip the /term
        // path and convert to http so handleRemoteWorker can rebuild it.
        let containerBaseUrl = cloudWsUrl
          .replace(/\/term.*$/, '')
          .replace(/^ws:/, 'http:')
          .replace(/^wss:/, 'https:')
        const containerSessionName = cloudAgent.name || sessionName
        // Forward terminal dimensions to cloud container
        const cloudParams = []
        if (query.cols) cloudParams.push(`cols=${query.cols}`)
        if (query.rows) cloudParams.push(`rows=${query.rows}`)
        if (query.socket) cloudParams.push(`socket=${encodeURIComponent(query.socket)}`)
        if (query.noResize === '1') cloudParams.push('noResize=1') // F156: the agent server gives it its own client
        const cloudExtraParams = cloudParams.length > 0 ? `&${cloudParams.join('&')}` : ''
        // The agent's bearer on the upstream socket, never logged or sent to the client. A remote agent (another
        // machine): lib/remote-agent-client.ts checks the stored record again (same origin as apiUrl, no metadata
        // address, its own vault entry) and reads the token. A container agent: its token file (lib/agent-token.mjs),
        // which its server asks for off loopback.
        let upstreamHeaders = undefined
        if (cloudAgent.deployment.cloud?.provider === 'remote') {
          try {
            const { remoteUpstream } = await import('./lib/remote-agent-client.ts')
            const up = await remoteUpstream(cloudAgent)
            upstreamHeaders = up.headers
            containerBaseUrl = up.websocketUrl.replace(/\/term.*$/, '').replace(/^ws:/, 'http:').replace(/^wss:/, 'https:')
          } catch (err) {
            console.error(`☁️  [CLOUD] Remote agent ${sessionName} refused: ${err.message}`)
            ws.close(1011, 'Remote agent not reachable')
            return
          }
        } else {
          const { readAgentToken } = await import('./lib/agent-token.mjs')
          const agentToken = readAgentToken(cloudAgent.id)
          if (agentToken) upstreamHeaders = { Authorization: `Bearer ${agentToken}` }
        }
        console.log(`☁️  [CLOUD] Routing ${sessionName} (resolved to ${containerSessionName}) to ${cloudAgent.deployment.cloud?.provider === 'remote' ? 'remote agent' : 'container'} at ${containerBaseUrl}`)
        handleRemoteWorker(ws, containerSessionName, containerBaseUrl, cloudExtraParams, true, upstreamHeaders,
          cloudAgent.deployment.cloud?.provider === 'remote' ? `${containerSessionName} runs on another machine, and its terminal does not carry the chat. Open its chat instead.` : noChatReason(cloudAgent))
        return
      }
    } catch (error) {
      console.error('☁️  [CLOUD] Error routing to cloud agent:', error)
      ws.close(1011, 'Cloud agent routing error')
      return
    }

    // F156: noResize=1 (a phone) never shares the PTY below: its own tmux client, attached with ignore-size
    if (query.noResize === '1') {
      await attachOwnTerminal(ws, sessionName, socketPath)
      return
    }

    // Get or create session state (for traditional local tmux sessions)
    let sessionState = terminalSessions.get(sessionName)

    // Also create PTY if sessionState exists but has no ptyProcess (chatOnly stub)
    if (!sessionState || !sessionState.ptyProcess) {
      let ptyProcess

      // Spawn PTY with tmux attach, with retry logic for transient failures.
      // Race condition: when a previous PTY cleanup just ran (30s grace period expired),
      // tmux may still be detaching. Retrying after a short delay resolves this.
      const PTY_SPAWN_MAX_RETRIES = 3
      const PTY_SPAWN_RETRY_DELAY_MS = 500

      for (let attempt = 1; attempt <= PTY_SPAWN_MAX_RETRIES; attempt++) {
        try {
          // Verify tmux session exists before attempting to attach
          if (attempt === 1) {
            const { sessionExistsSync } = await import('./lib/agent-runtime.ts')
            if (!sessionExistsSync(sessionName, socketPath)) {
              // tmux session does not exist
              console.error(`[PTY] tmux session "${sessionName}" does not exist`)
              try {
                ws.send(JSON.stringify({
                  type: 'error',
                  message: `Failed to attach to session "${sessionName}". Make sure tmux is installed and the session exists.`,
                  details: 'tmux session not found'
                }))
              } catch (sendError) { /* ignore */ }
              // 4004, not 1011: a client that retries on "server error" would loop forever on an agent with no session
              // (#792). Not 4000 either: the web client stops for good on it, and a waking agent's session appears shortly
              ws.close(4004, 'no_tmux_session')
              return
            }
          }

          const { getRuntime: getRt } = await import('./lib/agent-runtime.ts')
          // A chat or another terminal may have joined during the awaits above; from here to the map there are none
          sessionState = terminalSessions.get(sessionName)
          if (sessionState?.ptyProcess) break
          const { command: attachCmd, args: attachArgs } = getRt().getAttachCommand(sessionName, socketPath)
          // Use client-provided dimensions if available (passed via WebSocket URL query params)
          // This ensures PTY spawns at the correct terminal size, preventing history/output
          // from rendering at wrong width (the "overlapping text" bug when first connecting)
          const initialCols = parseInt(query.cols, 10) || 80
          const initialRows = parseInt(query.rows, 10) || 24

          ptyProcess = pty.spawn(attachCmd, attachArgs, {
            name: 'xterm-256color',
            cols: initialCols,
            rows: initialRows,
            cwd: process.env.HOME || process.cwd(),
            env: tmuxRt.attachEnv(process.env)
          })
          break // Success, exit retry loop
        } catch (spawnError) {
          console.error(`[PTY] Spawn attempt ${attempt}/${PTY_SPAWN_MAX_RETRIES} failed for ${sessionName}:`, spawnError.message)

          if (attempt < PTY_SPAWN_MAX_RETRIES) {
            // Wait before retrying -- tmux may still be detaching from previous PTY
            await new Promise(resolve => setTimeout(resolve, PTY_SPAWN_RETRY_DELAY_MS))
          } else {
            // All retries exhausted
            try {
              ws.send(JSON.stringify({
                type: 'error',
                message: `Failed to attach to session "${sessionName}". Make sure tmux is installed and the session exists.`,
                details: spawnError.message
              }))
            } catch (sendError) { /* ignore */ }
            ws.close(1011, `PTY spawn failed: ${spawnError.message}`)
            return
          }
        }
      }

      // Nothing to do when another client created the PTY meanwhile
      if (!sessionState?.ptyProcess) {
      // None yet, or a chat-only session with no PTY
      if (!sessionState) {
        sessionState = {
          clients: new Set(),
          chatClients: new Set(), // WebSocket clients subscribed to chat events
          cleanupTimer: null, // Timer for cleaning up PTY when no clients connected
          jsonlWatcher: null, // fs.watchFile cleanup handle for JSONL file watching
          jsonlFileSize: 0,   // Track file size for incremental reads
          jsonlFilePath: null, // Path to the watched JSONL file
        }
        terminalSessions.set(sessionName, sessionState)
      }
      sessionState.ptyProcess = ptyProcess
      sessionState.loggingEnabled = true // Default to enabled (but only works if globalLoggingEnabled is true)
      // Log file for this session (only if global logging is enabled)
      sessionState.logStream = globalLoggingEnabled
        ? fs.createWriteStream(path.join(logsDir, `${sessionName}.txt`), { flags: 'a' }) // 'a' for append mode
        : null

      // Stream PTY output to all clients
      // No server-side pause/resume: xterm.js batches writes via requestAnimationFrame,
      // so multiple chunks arriving within one frame render as a single atomic update.
      // The old pause/resume pattern added artificial delays between chunks, making
      // intermediate "cleared" states visible during tmux screen redraws (cut-off bug).
      // See: https://xtermjs.org/docs/guides/flowcontrol/
      ptyProcess.onData((data) => {
        try {
          // Check if this is a redraw/status update we should filter from logs
          const cleanedData = data.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') // Remove all ANSI codes

          // Detect Claude Code status patterns and thinking steps
          const isStatusPattern =
            /[✳·]\s*\w+ing[\.…]/.test(cleanedData) || // "✳ Forming...", "· Thinking…", etc.
            cleanedData.includes('esc to interrupt') ||
            cleanedData.includes('? for shortcuts') ||
            /Tip:/.test(cleanedData) ||
            /^[─>]+\s*$/.test(cleanedData.replace(/[\r\n]/g, '')) || // Just border characters
            /\[\d+\/\d+\]/.test(cleanedData) || // Thinking step markers like [1/418], [2/418]
            /^\d{2}:\d{2}:\d{2}\s+\[\d+\/\d+\]/.test(cleanedData) // Timestamped steps like "15:34:46 [1/418]"

          // Write to log file only if global logging is enabled, session logging is enabled, and it's not a status pattern
          if (globalLoggingEnabled && sessionState.logStream && sessionState.loggingEnabled && !isStatusPattern) {
            try {
              sessionState.logStream.write(data)
            } catch (error) {
              console.error(`Error writing to log file for session ${sessionName}:`, error)
            }
          }

          // Track substantial activity (filter out cursor blinks and pure escape sequences)
          const hasSubstantialContent = data.length >= 3 &&
            !(data.startsWith('\x1b') && !/[\x20-\x7E]/.test(data))

          if (hasSubstantialContent) {
            trackSessionActivity(sessionName)
          }

          // Extract activity signals for chat clients
          if (sessionState.chatClients?.size > 0 && hasSubstantialContent) {
            const activity = extractPtyActivity(cleanedData)
            if (activity) {
              const now = Date.now()
              const lastBroadcast = sessionState._lastActivityBroadcast || 0
              // Throttle: max once per 500ms unless the label changed
              if (now - lastBroadcast > 500 || activity.label !== sessionState._lastActivityLabel) {
                sessionState._lastActivityBroadcast = now
                sessionState._lastActivityLabel = activity.label
                const msg = JSON.stringify({ type: 'chat:activity', data: activity })
                sessionState.chatClients.forEach(ws => {
                  if (ws.readyState === 1) try { ws.send(msg) } catch {}
                })
              }
            }
          }

          // Send data to all connected clients synchronously
          sessionState.clients.forEach((client) => {
            if (client.readyState === 1) { // WebSocket.OPEN
              try {
                client.send(data)
              } catch (error) {
                console.error('Error sending data to client:', error)
              }
            }
          })
        } catch (error) {
          console.error(`[PTY] Error in onData handler for ${sessionName}:`, error)
        }
      })

      ptyProcess.onExit(({ exitCode, signal }) => {
        console.log(`[PTY] Process exited for ${sessionName} (code: ${exitCode}, signal: ${signal})`)
        // Pass ptyAlreadyExited=true since the process has already terminated
        cleanupSession(sessionName, sessionState, `pty_exit_${exitCode || signal}`, true)
      })
      }
    }

    // tmux invocations on this session go to its custom socket, if it has one
    const onSocket = { socketPath }

    // Capability handshake: clients must NOT send new protocol frames (like
    // tmux-scroll) to servers that don't understand them — old servers write
    // unknown messages straight into the PTY, typing literal JSON into the
    // agent's prompt. This frame reaches the client through proxies too, so
    // the client learns the capabilities of the END server (remote hosts on
    // old versions simply never send it → client falls back gracefully).
    if (ws.readyState === 1) {
      try { ws.send(JSON.stringify({ type: 'server-caps', tmuxScroll: true })) } catch { /* ignore */ }
    }

    // Disable tmux mouse mode per-session so xterm.js handles mouse natively.
    // Without this, ~/.tmux.conf "set -g mouse on" causes tmux to intercept
    // click-drag (yellow copy-mode selection instead of browser clipboard).
    // Alt-screen wheel scrolling is handled via the 'tmux-scroll' control
    // message below, which drives tmux copy-mode server-side.
    // Async execFile: these used to be execSync and blocked the event loop —
    // and therefore every other session's output — for up to 5s per connect.
    tmuxRt.setOptionAsync(sessionName, 'mouse', 'off', { ...onSocket, timeout: 2000 }).catch((err) => {
      console.warn(`[PTY] Failed to set mouse off for ${sessionName}:`, err.message)
    })

    // Disable the alternate screen for agent sessions. Claude Code runs on the
    // alt screen, and tmux keeps ZERO history for alt-screen panes — so there
    // was nothing to scroll into (copy-mode blocked after a few lines) and
    // capture-pane replays were one screenful. With alternate-screen off, the
    // transcript accumulates in tmux history like a normal terminal (iTerm2
    // behaves this way by default). Takes effect the next time the app enters
    // the alt screen — i.e. after the claude process in the session restarts.
    tmuxRt.setOptionAsync(sessionName, 'alternate-screen', 'off', { window: true, ...onSocket, timeout: 2000 }).catch((err) => {
      console.warn(`[PTY] Failed to set alternate-screen off for ${sessionName}:`, err.message)
    })

    // Track connection as activity (so newly opened sessions show as active)
    trackSessionActivity(sessionName)
    console.log(`[ACTIVITY-TRACK] Set activity for ${sessionName}, map size: ${sessionActivity.size}`)

    // If there was a cleanup timer scheduled, cancel it (client reconnected)
    if (sessionState.cleanupTimer) {
      console.log(`Client reconnected to ${sessionName}, canceling cleanup`)
      clearTimeout(sessionState.cleanupTimer)
      sessionState.cleanupTimer = null
    }

    // Capture FULL pane content (scrollback + visible area) with ANSI color codes.
    // We send this as a single snapshot and intentionally DON'T add the client to the
    // PTY broadcast set yet — the PTY's initial `tmux attach` redraw would duplicate
    // the visible area. By delaying broadcast join, the redraw is discarded.
    const afterHistory = (err, paneContent) => {
      if (err) {
        console.warn(`[PTY] History capture failed for ${sessionName}:`, err.message)
      } else if (paneContent && paneContent.trim() && ws.readyState === 1) {
        try { ws.send(paneContent.replace(/\n/g, '\r\n')) } catch { /* client gone */ }
      }
      // Add client to broadcast AFTER the PTY's initial redraw has passed (discarded).
      // 150ms is enough for the tmux attach redraw to fire and be ignored.
      // After this, the client receives all live PTY output going forward.
      setTimeout(() => {
        // A socket that left in the meantime had its close handled already: added now, it would keep the PTY for ever
        if (ws.readyState !== 1) return
        if (sessionState.cleanedUp || !sessionState.ptyProcess) { ws.close(1000, 'Session cleaned up'); return }
        sessionState.clients.add(ws)
        ws.send(JSON.stringify({ type: 'history-complete' }))
      }, 150)
    }
    tmuxRt.captureHistoryAsync(sessionName, 5000, { ...onSocket, timeout: 3000, maxBuffer: 32 * 1024 * 1024 })
      .then((paneContent) => afterHistory(null, paneContent), (err) => afterHistory(err))

    // Handle client input
    ws.on('message', async (data) => {
      try {
        const message = data.toString()

        // A JSON frame (resize, chat...) is handled or dropped; only other text is typed
        const parsed = protocolFrame(message)
        if (parsed) {
          // Heartbeat ping/pong — respond immediately to keep mobile connections alive
          if (parsed.type === 'ping') {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'pong' }))
            return
          }

          if (parsed.type === 'resize' && parsed.cols && parsed.rows) {
            claimPtySize(sessionState.ptyProcess, parsed.cols, parsed.rows)
            return
          }

          // Alt-screen scrollback: the client sends wheel deltas while the app
          // is on the alternate screen (Claude Code, vim, less). xterm.js has no
          // alt-screen scrollback — the real history lives in tmux. Enter
          // copy-mode (-e = auto-exit when scrolled back to the bottom) and
          // scroll there. Negative lines = up (into history).
          if (parsed.type === 'tmux-scroll' && typeof parsed.lines === 'number' && parsed.lines !== 0) {
            const n = String(Math.min(Math.abs(Math.trunc(parsed.lines)), 100))
            if (parsed.lines < 0) {
              // Scroll whether or not entering copy-mode succeeded (as before).
              tmuxRt.enterCopyModeAsync(sessionName, { ...onSocket, timeout: 2000 }).catch(() => {}).then(() => {
                tmuxRt.scrollAsync(sessionName, 'up', n, { ...onSocket, timeout: 2000 }).catch(() => { /* ignore */ })
              })
            } else {
              // scroll-down is only meaningful inside copy-mode; if the pane is
              // already at the live view the command fails harmlessly.
              tmuxRt.scrollAsync(sessionName, 'down', n, { ...onSocket, timeout: 2000 }).catch(() => { /* ignore */ })
            }
            return
          }

          if (parsed.type === 'set-logging') {
            sessionState.loggingEnabled = parsed.enabled
            console.log(`Logging ${parsed.enabled ? 'enabled' : 'disabled'} for session: ${sessionName}`)
            return
          }

          // ── Chat protocol messages ────────────────────────────────
          if (parsed.type === 'chat:subscribe') {
            addChatClient(sessionState.chatClients, ws)
            console.log(`[Chat] Client subscribed to chat for ${sessionName}`)
            return
          }

          if (await handleChatFrame(ws, sessionName, sessionState, parsed)) return

          // Unknown protocol frame (JSON with a type field we don't handle):
          // DROP it — never write it to the PTY. Old servers typed frames like
          // {"type":"tmux-scroll"} into the agent's prompt as literal text.
          console.warn(`[WS] Dropping unknown protocol frame '${parsed.type}' for ${sessionName}`)
          return
        }

        // Send input to PTY
        if (sessionState.ptyProcess) {
          personTyped(sessionName, message)
          sessionState.ptyProcess.write(message)
        }
      } catch (error) {
        console.error('Error processing message:', error)
      }
    })

    // Handle client disconnect
    ws.on('close', () => {
      handleClientDisconnect(ws, sessionName, sessionState, 'close')
    })

    // Handle WebSocket errors - MUST also trigger cleanup
    ws.on('error', (error) => {
      console.error(`[PTY] WebSocket error for ${sessionName}:`, error.message)
      handleClientDisconnect(ws, sessionName, sessionState, 'error')
    })
  }))

  // Increase server timeout for long-running operations like doc indexing
  // Default is 120000 (2 min), we set to 15 minutes. Work that can take hours (memory
  // index-delta) is not held to this: it runs as a job, answers 202 and is polled with GET.
  server.timeout = 15 * 60 * 1000
  server.keepAliveTimeout = 15 * 60 * 1000
  server.headersTimeout = 15 * 60 * 1000 + 1000

  // ── Chat WebSocket heartbeat sweeper ────────────────────────────
  setInterval(() => {
    terminalSessions.forEach((sessionState, sessionName) => {
      if (sessionState.chatClients) sweepChatClients(sessionState.chatClients, () => console.log(`[Chat] Terminating zombie chat client for ${sessionName}`))
    })
  }, 30000)

  server.listen(port, hostname, async () => {
    console.log(`> Ready on http://${hostname}:${port}`)

    // Kill orphaned __call tmux sessions from previous server crashes
    try {
      for (const name of tmuxRt.listSessionNamesSync({ timeout: 5000 })) {
        if (name && name.endsWith('__call')) {
          try { tmuxRt.killSessionSync(name, { timeout: 5000 }) } catch { /* ignore */ }
          console.log(`[CALL-SESSION] Cleaned up orphaned call session: ${name}`)
        }
      }
    } catch { /* tmux not available or no sessions */ }

    // Device controller: one for the host (docs/SPEC-AGENT-DEVICES.md). An agent with no device costs nothing here
    try {
      const [{ createDeviceHost }, { loadAgents, getAgent }, { homeAddress: isHomeAddress }] = await Promise.all([import('./lib/device-host.mjs'), import('./lib/agent-registry.ts'), import('./lib/device-sdk/reverse.mjs')])
      // S003, opt-in: boards on the home network connect at this address, which the operator names (one of this host's own)
      const homeAddress = process.env.AIMAESTRO_DEVICE_HOME_ADDRESS?.trim() || null
      const homeOk = !homeAddress || (isHomeAddress(homeAddress) && getLocalIPs().some((i) => i.ip === homeAddress))
      if (!homeOk) console.error(`[Devices] AIMAESTRO_DEVICE_HOME_ADDRESS=${homeAddress} is not a private IPv4 address of this host; home network devices stay off`)
      // S006, opt-in: a loopback port the operator's tunnel connects to, and the public https:// name boards use
      const relayPort = Number(process.env.AIMAESTRO_DEVICE_RELAY_PORT) || null
      const relayUrl = process.env.AIMAESTRO_DEVICE_RELAY_URL?.trim() || null
      const relayOk = !relayPort || (Number.isInteger(relayPort) && relayPort >= 1024 && relayPort <= 65535 && relayPort !== 23112 && (!relayUrl || /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(relayUrl)))
      if (!relayOk) console.error(`[Devices] AIMAESTRO_DEVICE_RELAY_PORT/URL are not valid (a port from 1024, not 23112; an https://NAME with no path); the relay stays off`)
      globalThis._deviceHost = createDeviceHost({
        agentExists: (id) => { const a = getAgent(id); return !!a && !a.deletedAt },
        labelOf: (id) => { const a = getAgent(id); return a?.label || a?.name },
        voiceOf: (id) => getAgent(id)?.voice,
        // A tap on the mic warms the agent's speaking side while the person talks (F100)
        onUsed: (id) => { const a = getAgent(id); if (cerebellumOf(a)) globalThis._speakingSides?.ensure(a) },
        // The one status feed: a device shows what every other view shows
        activity: async () => (await (await fetch(`http://127.0.0.1:${port}/api/sessions/activity?local=true`, { signal: AbortSignal.timeout(4000) })).json()).activity || {},
        homeAddress: homeOk ? homeAddress : null,
        relayPort: relayOk ? relayPort : null,
        relayUrl: relayOk ? relayUrl : null,
        hubAddress: getLocalIPs().find((i) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.ip))?.ip ?? null,
        onEvent: async (event) => {
          console.log(`[Devices] ${event.type} ${event.deviceKey} for ${event.agent}`)
          // An agent with its own account: read it now, so its speaking side is ready for the first words
          if (event.type === 'device.online' || event.type === 'device.activated') {
            const id = globalThis._deviceHost.agentIdOf(event.agent)
            const { getAgent } = await import('./lib/agent-registry.ts')
            const agent = id && getAgent(id)
            if (cerebellumOf(agent) && agent.credential) void globalThis._speakingSides?.prepare?.(agent)
            // S005: a board that connects tells its Bluetooth setup code, for the owner's phone away from home
            if (event.type === 'device.online' && agent) {
              import('./services/agent-devices-service.ts')
                .then(({ learnBoardSetup }) => learnBoardSetup(id, event.deviceKey))
                .catch((err) => console.error(`[Devices] Could not read the setup code of ${event.deviceKey}: ${err?.message}`))
            }
            // F129: a board that connects gets the agent's Wi-Fi networks. The answers carry names and error codes, never a password
            if (event.type === 'device.online' && agent?.deviceNetworks?.length) {
              import('./services/agent-devices-service.ts')
                .then(({ syncAgentNetworks }) => syncAgentNetworks(id, event.deviceKey))
                .then((r) => {
                  const failed = (r.data?.synced || []).filter((n) => !n.ok)
                  if (r.status !== 200 || failed.length) console.error(`[Devices] Network sync to ${event.deviceKey}: ${r.status !== 200 ? r.data?.error : failed.map((n) => n.error).join(', ')}`)
                })
                .catch((err) => console.error(`[Devices] Network sync to ${event.deviceKey} failed: ${err?.message}`))
            }
          }
          const { deliverDeviceEvent } = await import('./lib/device-events.ts')
          await deliverDeviceEvent(event, (address) => globalThis._deviceHost.agentIdOf(address))
        },
      })
      // AI Maestro Modules (lib/modules.mjs, docs/SPEC-MODULES.md): meetings, the Jarvis cerebellum, org-brain and any
      // other module this host has, each created with the host API. Modules with agent-type parts come last: their
      // parts take the device operations the others add (a meeting room)
      try {
        const [{ loadModules, combineParts, agentTypeParts }, { buildHostApi }] = await Promise.all([
          import('./lib/modules.mjs'), import('./lib/module-host.mjs')])
        const records = await loadModules({
          hostFor: (record, loaded) => {
            globalThis._privateParts = combineParts([...loaded.values()])
            return buildHostApi(record, { getAgent, resolveJsonlPath, terminalSessions, modules: loaded })
          },
        })
        globalThis._modules = records
        globalThis._privateParts = combineParts(records)
        if (globalThis._privateParts.hasVerifier) console.log(`[access-token] on: the module ${globalThis._privateParts.verifierName} verifies credentials (loopback ${accessGate.loopback}, amp ${accessGate.amp})`)
        globalThis._speakingSides = agentTypeParts(records, 'jarvis') || undefined
        if (!globalThis._speakingSides) throw Object.assign(new Error('no module provides the Jarvis parts: Jarvis agents answer through their main session'), { quiet: true })
        // 'always' agents (a host with memory to spare): their speaking side runs whenever their main session does
        const keepWarm = async () => {
          try {
            const [{ loadAgents }, { isSelf }] = await Promise.all([import('./lib/agent-registry.ts'), import('./lib/hosts-config.ts')])
            await globalThis._speakingSides?.keepWarm(loadAgents().filter(a => !a.deletedAt && (!a.hostId || isSelf(a.hostId))))
          } catch (err) { console.warn(`[Speaking] keep warm failed: ${err.message}`) }
        }
        setTimeout(keepWarm, 15_000).unref?.()
        setInterval(keepWarm, 60_000).unref?.()
      } catch (err) {
        ;(err.quiet ? console.log : console.error)('[Speaking] Not available:', err.message)
      }
      // Modules start here, after the speaking sides; one that fails to start is marked, the rest go on
      await globalThis._privateParts?.start?.({ terminalSessions })
      // Not awaited: a dead device takes 15 s to time out, and the startup tasks below must not wait for it
      globalThis._deviceHost.restore(loadAgents().filter((a) => !a.deletedAt && (!a.hostId || isSelf(a.hostId)))).catch((err) => console.error('[Devices] Restore failed:', err.message))
    } catch (err) {
      console.error('[Devices] Controller did not start:', err.message)
    }

    // ── Attachments: deleted a day after their 7-day link ends (AMP 05) ──
    const sweepFiles = async () => {
      try {
        const { sweepAttachments } = await import('./lib/amp-attachments.ts')
        const { records, blobs } = sweepAttachments()
        if (records || blobs) console.log(`[Attachments] deleted ${blobs} old file(s) and ${records} record(s)`)
      } catch (err) { console.error('[Attachments] sweep failed:', err?.message || err) }
    }
    setTimeout(sweepFiles, 2 * 60 * 1000)
    setInterval(sweepFiles, 6 * 60 * 60 * 1000)

    // ── Memory maintenance sweep ─────────────────────────────────────────
    // Each agent's schedule makes indexing (hourly) and consolidation (daily,
    // after 2 AM) DUE, but they only RUN on an idle transition or a sweep, and
    // nothing ran the sweep. Agents that stay idle overnight never consolidated:
    // on 2026-09-23 only 11 of 170 agents did (the ones resident in the LRU).
    // The sweep works from agent ids on disk, oldest-swept first, 20 at a time,
    // between 2 and 8 AM.
    if (process.env.MEMORY_SWEEP_ENABLED !== 'false') {
      const SWEEP_EVERY_MS = 15 * 60 * 1000
      const runMemorySweep = () => {
        // Night only: the host's consolidation window (Settings → Memory, 2-8 AM
        // by default), checked by the sweep itself (scheduled: true), which also
        // sets how many agents a pass visits. In the day, indexing happens as it
        // always did, on each agent's idle transition. A daytime sweep catching up
        // weeks of backlog embedded thousands of messages in this process and the
        // dashboard reset while it ran (2026-09-23).
        fetch(`http://localhost:${port}/api/memory/sweep`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scheduled: true, minAgeMs: 10 * 60 * 1000 }),
        })
          .then(res => res.json())
          .then(r => {
            if (r && !r.skipped && r.scanned) console.log(`[Memory Sweep] ${r.scanned} agents, ${r.failed} failed, ${Math.round((r.ms || 0) / 1000)}s`)
          })
          .catch(err => console.error('[Memory Sweep] failed:', err?.message || err))
        // History backlog: agents whose consolidation left conversations behind
        // keep consolidating, one at a time, until 8 AM (lib/memory/backlog.ts).
        // Starting it again while it runs is a no-op.
        fetch(`http://localhost:${port}/api/memory/backlog`, { method: 'POST' })
          .then(res => res.json())
          .then(r => { if (r?.started) console.log(`[Memory Backlog] started: ${r.pending} agents with history to consolidate`) })
          .catch(err => console.error('[Memory Backlog] failed to start:', err?.message || err))
      }
      setTimeout(runMemorySweep, 5 * 60 * 1000)
      setInterval(runMemorySweep, SWEEP_EVERY_MS)
    }

    // Restore agents that were RUNNING when the server stopped.
    //
    // A server restart used to leave every agent offline: the intent was
    // recorded (persistSession on wake, unpersistSession on hibernate) and
    // restoreSessions() existed, but NOTHING ever called it, so it had to be
    // triggered by hand and never was.
    //
    // Sleeping agents stay asleep — they are simply absent from the persisted
    // list. Only sessions that were up come back.
    //
    // Delayed and non-blocking: waking agents spawns tmux sessions and launches
    // programs, which must not hold up the HTTP server. Sequential inside
    // restoreSessions so a dozen agents do not all launch at once.
    setTimeout(async () => {
      try {
        const { restoreSessions } = await import('./services/sessions-service.ts')
        const result = await restoreSessions({ all: true })
        const s = result.data?.summary
        if (s && (s.restored > 0 || s.failed > 0)) {
          console.log(
            `[Restore] ${s.restored} agent(s) restored, ${s.alreadyExisted} already running, ${s.failed} failed`
          )
        }
      } catch (error) {
        // Never let restore failure stop the server from serving.
        console.error('[Restore] Startup restore failed:', error?.message || error)
      }
    }, 5000)

    mesh.start()

    // Claude Code fires no hook event when you answer, press Esc or choose "No" at a dialog, so a
    // permission request the hook reported ("Needs you" from the PermissionRequest event) is expired
    // here once the terminal no longer shows a decision. In-memory work only until a session reports a
    // pending permission; then one pane capture per session every 1.5 s.
    setInterval(async () => {
      try {
        const { sweepObservedPermissions } = await import('./services/sessions-service.ts')
        sweepObservedPermissions()
      } catch (error) {
        console.error('[Hook] observed-permission sweep failed:', error?.message || error)
      }
    }, 1000)

    // F136: agents whose program prints OSC 7501 status reports (Codex) get a reader on their pane; -o makes it a no-op once attached
    const attachReaders = () => import('./lib/osc7501-attach.mjs').then(m => m.attachStatusReaders()).catch((err) => console.warn('[OSC 7501] attach failed:', err?.message || err))
    attachReaders()
    setInterval(attachReaders, 60_000).unref?.()

    // F118: expire approval requests that ran out while the server was down, and keep sweeping once a minute
    import('./lib/policy-check.ts').then(m => m.ensureApprovalSweeper()).catch(() => {})
    import('./services/policy-service.ts').then(m => m.sweepPolicyQuarantine()).catch(err => console.warn('[Policy] startup sweep failed:', err.message))

    // F128: move an agent to the next credential of its own fallback list when its account hits a usage limit
    import('./services/credential-fallback-service.ts').then(m => m.ensureCredentialFallbackWatcher()).catch(err => console.warn('[Credential] fallback watcher did not start:', err.message))
    // F044: restart an agent whose Claude Code crashed and left a bare shell (backoff; failed after 6 in 30 minutes)
    import('./services/crash-restart-service.ts').then(m => m.ensureCrashRestartWatcher()).catch(err => console.warn('[CrashRestart] watcher did not start:', err.message))
    // Per-agent MCP config: restart an agent whose MCP servers changed, at an idle moment, in the same conversation
    import('./services/mcp-restart-service.ts').then(m => m.ensureMcpRestartWatcher()).catch(err => console.warn('[MCP] restart watcher did not start:', err.message))

    // F044 item 8: a woken program stuck before its input box (login, trust dialog) reads as Needs you, not Ready
    import('./services/startup-watch-service.ts').then(m => m.ensureStartupWatcher()).catch(err => console.warn('[Startup] watcher did not start:', err.message))
    import('./services/idle-hibernate-service.ts').then(m => m.ensureIdleHibernate()).catch(err => console.warn('[IdleHibernate] did not start:', err.message))

    // Run startup self-diagnostics (non-blocking)
    setTimeout(async () => {
      try {
        const { runDiagnostics, logDiagnosticReport } = await import('./services/diagnostics-service.ts')
        const result = await runDiagnostics()
        if (result.data) {
          logDiagnosticReport(result.data)
        }
      } catch (error) {
        console.error('[Diagnostics] Failed to run startup diagnostics:', error.message)
      }
    }, 1000) // Run after 1 second to avoid blocking other startup tasks

    // Sync agent databases on startup
    try {
      const { syncAgentDatabases } = await import('./lib/agent-db-sync.mjs')
      await syncAgentDatabases()
    } catch (error) {
      console.error('[DB-SYNC] Failed to sync agent databases on startup:', error)
    }

    // Normalize agent hostIds on startup (Phase 1: AMP Protocol Fix)
    // This ensures all agents have canonical hostIds for proper AMP addressing
    setTimeout(async () => {
      try {
        const response = await fetch(`http://localhost:${port}/api/agents/normalize-hosts`, {
          method: 'POST',
          signal: AbortSignal.timeout(10000)
        })
        if (response.ok) {
          const result = await response.json()
          if (result.result?.updated > 0) {
            console.log(`[Host ID Normalization] Fixed ${result.result.updated} agent(s) with inconsistent hostIds`)
          }
        }
      } catch (error) {
        console.error('[Host ID Normalization] Startup normalization failed:', error.message)
      }
    }, 2000) // Run after 2 seconds to ensure routes are ready

    // Sync agent directory with peers on startup (Phase 3: AMP Protocol Fix)
    setTimeout(async () => {
      try {
        const response = await fetch(`http://localhost:${port}/api/agents/directory/sync`, {
          method: 'POST',
          signal: AbortSignal.timeout(30000)  // 30s timeout for sync
        })
        if (response.ok) {
          const result = await response.json()
          if (result.result?.newAgents > 0) {
            console.log(`[Agent Directory] Startup sync: discovered ${result.result.newAgents} new agent(s)`)
          }
        }
      } catch (error) {
        console.error('[Agent Directory] Startup sync failed:', error.message)
      }
    }, 5000) // Run after 5 seconds (after host sync has a chance to complete)

    // Sync with remote hosts on startup (register ourselves with known peers)
    setTimeout(async () => {
      try {
        const hostsResponse = await fetch(`http://localhost:${port}/api/hosts`)
        const hostsData = await hostsResponse.json()
        const remoteHosts = (hostsData.hosts || []).filter(h => !h.isSelf && h.enabled)

        if (remoteHosts.length > 0) {
          console.log(`[Host Sync] Registering with ${remoteHosts.length} remote host(s) on startup...`)

          const selfResponse = await fetch(`http://localhost:${port}/api/hosts/identity`)
          const selfData = await selfResponse.json()

          for (const host of remoteHosts) {
            try {
              const response = await fetch(`${host.url}/api/hosts/register-peer`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...hostAuthHeaders(host) },
                body: JSON.stringify({
                  host: selfData.host,
                  source: { initiator: selfData.host.id, timestamp: new Date().toISOString() }
                }),
                signal: AbortSignal.timeout(10000)
              })

              if (response.ok) {
                const result = await response.json()
                console.log(`[Host Sync] Registered with ${host.name}: ${result.alreadyKnown ? 'already known' : 'newly registered'}`)
              } else {
                console.log(`[Host Sync] Failed to register with ${host.name}: HTTP ${response.status}`)
              }
            } catch (error) {
              console.log(`[Host Sync] Could not reach ${host.name}: ${error.message}`)
            }
          }
        }
      } catch (error) {
        console.error('[Host Sync] Startup peer sync failed:', error.message)
      }
    }, 5000) // Wait 5 seconds for server to fully initialize

    // Agent initialization on startup is DISABLED to avoid CPU spike
    // Agents will be initialized on-demand when accessed via API
    // The subconscious processes will start when an agent is first accessed
    // To manually trigger indexing, call /api/agents/{id}/index-delta
    console.log('[AgentStartup] Startup indexing disabled - agents will initialize on-demand')

    // Start periodic orphaned PTY cleanup to prevent leaks
    startOrphanedPtyCleanup()

    // Start the agent schedule executor (checks due schedules every 60s)
    setTimeout(async () => {
      try {
        const { startScheduler } = await import('./lib/schedule-executor.ts')
        startScheduler()
      } catch (error) {
        console.error('[Scheduler] Failed to start schedule executor:', error.message)
      }
    }, 10000) // Wait 10 seconds for all services to be ready

    // Host-wide inbox sweeper: wakes agents for unread messages that no other
    // path woke them for (same-host sends never reach the server). See F027.
    setTimeout(async () => {
      try {
        const { startInboxSweeper } = await import('./lib/inbox-sweeper.ts')
        startInboxSweeper()
      } catch (error) {
        console.error('[Sweep] Failed to start inbox sweeper:', error.message)
      }
    }, 15000)

    // F169: pull each local agent's outside AMP registrations every minute (AIM_EXTERNAL_PULL=on|shadow|off)
    setTimeout(async () => {
      try {
        const { startExternalPull } = await import('./lib/external-pull.ts')
        startExternalPull()
      } catch (error) {
        console.error('[ExternalPull] Failed to start:', error.message)
      }
    }, 20000)

    // Settings → Email (F170): the gateway runs as a child only when a mailbox is connected; the minute tick
    // moves addresses that are going Live (docs/design/email-page.md 2.1, 2.6)
    setTimeout(async () => {
      try {
        const email = await import('./services/email-gateway-service.ts')
        setInterval(() => { email.emailTick().catch(() => { /* next minute */ }) }, 60_000).unref()
        await email.startEmailGatewayIfConfigured()
      } catch (error) {
        console.error('[Email] Failed to start the email gateway:', error.message)
      }
    }, 5000)
  })

  // Graceful shutdown - kill PTYs FIRST before closing server
  let shuttingDown = false
  const gracefulShutdown = async (signal) => {
    // pm2 and tsx can both deliver the signal: one shutdown
    if (shuttingDown) return
    shuttingDown = true
    console.log(`[Server] Received ${signal}, shutting down gracefully...`)

    // Modules stop first, each within 10 s (lib/modules.mjs)
    try { await globalThis._privateParts?.stop?.() } catch { /* ignore */ }

    // The email gateway child (F170): SIGTERM, up to 10 s
    try { await globalThis.__aimEmailGateway?.supervisor?.stop() } catch { /* ignore */ }

    // Stop the scheduler
    try {
      const { stopScheduler } = await import('./lib/schedule-executor.ts')
      stopScheduler()
    } catch { /* ignore */ }

    // Kill all streaming (SDK) sessions
    try { destroyAllStreamSessions() } catch { /* ignore */ }

    // Kill all PTY processes FIRST and synchronously
    const sessionCount = terminalSessions.size
    console.log(`[Server] Cleaning up ${sessionCount} PTY sessions...`)

    terminalSessions.forEach((state, sessionName) => {
      // Close log stream
      if (state.logStream) {
        try {
          state.logStream.end()
        } catch (e) {
          // Ignore
        }
      }
      // Kill PTY process only (NOT the process group — that kills tmux sessions)
      if (state.ptyProcess && state.ptyProcess.pid) {
        const pid = state.ptyProcess.pid
        console.log(`[Server] Killing PTY for ${sessionName} (pid: ${pid})`)
        try {
          // Use node-pty's kill with SIGTERM to let tmux detach cleanly
          state.ptyProcess.kill()
        } catch (e) {
          try {
            // Fallback to direct SIGTERM on the process
            process.kill(pid, 'SIGTERM')
          } catch (e2) {
            console.error(`[Server] Failed to kill PTY ${sessionName}:`, e2.message)
          }
        }
      }
    })

    // Clear the terminal sessions map
    terminalSessions.clear()
    console.log(`[Server] PTY cleanup complete`)

    // Now close the server. Open browser and mesh connections (keep-alive, WebSockets) would keep close() waiting
    // until pm2's kill_timeout (5 s) sent SIGKILL on every restart, so they are closed too.
    server.close(() => {
      console.log('[Server] Shutdown complete')
      process.exit(0)
    })
    for (const s of [wss, ampWss, statusWss, meetingChatWss, companionWss, streamChatWss]) {
      try { s.clients.forEach((ws) => ws.terminate()) } catch { /* ignore */ }
    }
    server.closeAllConnections?.()

    // Force exit if something still holds the server open: before pm2's kill_timeout, so the exit stays ours
    setTimeout(() => {
      console.log('[Server] Forced exit after timeout')
      process.exit(0)
    }, 3000).unref()
  }

  // Handle both SIGTERM and SIGINT
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
  process.on('SIGINT', () => gracefulShutdown('SIGINT'))
}

// =============================================================================
// MODE BRANCHING: full (Next.js + UI) vs headless (API-only)
// =============================================================================

if (MAESTRO_MODE === 'headless') {
  // Headless mode: standalone HTTP router, no Next.js
  // AI Maestro's own keys from the vault (B020), here too: a worker host's wake hook token (F163) is one of them
  import('./lib/service-secrets.ts').then(({ loadServiceSecrets }) => loadServiceSecrets())
    .catch((err) => console.warn('[Secrets] Service keys not loaded:', err.message))
    .then(() => import('./services/headless-router.ts')).then(({ createHeadlessRouter }) => {
    const router = createHeadlessRouter()

    startServer(async (req, res, _parsedUrl) => {
      const handled = await router.handle(req, res)
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Not found' }))
      }
    })

    console.log(`> Headless mode (API-only, no UI)`)
  }).catch((err) => {
    console.error('[Headless] Failed to load router:', err)
    process.exit(1)
  })
} else {
  // Full mode: Next.js handles all requests (pages + API routes)
  const next = (await import('next')).default
  const app = next({ dev, hostname, port })
  const handle = app.getRequestHandler()

  // AI Maestro's own keys from the vault, and old plain copies moved there, before any route runs (B020)
  try {
    const { loadServiceSecrets } = await import('./lib/service-secrets.ts')
    await loadServiceSecrets()
    const [{ migrateClassifierKey }, { migrateAttachmentKey }] = await Promise.all([import('./lib/memory/settings.ts'), import('./lib/amp-attachments.ts')])
    await migrateClassifierKey()
    await migrateAttachmentKey()
  } catch (err) {
    console.warn('[Secrets] Service keys not loaded:', err.message)
  }
  await app.prepare()

  startServer(async (req, res, parsedUrl) => {
    await handle(req, res, parsedUrl)
  })
}
