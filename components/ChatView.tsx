'use client'

import { agentRoleLine } from '@/lib/agent-role-line'
import SecretRequestCard from '@/components/chat/SecretRequestCard'
import LoginCard, { type LoginCodeResult } from '@/components/chat/LoginCard'
import { useSecretRequests } from '@/hooks/useSecretRequests'
import SqlWriteRequestCard from '@/components/chat/SqlWriteRequestCard'
import ReactionBar from '@/components/chat/ReactionBar'
import ChatWorkingIndicator from '@/components/chat/ChatWorkingIndicator'
import AttachButton from '@/components/chat/AttachButton'
import { useAttachFiles } from '@/hooks/useAttachFiles'
import DeviceMessage, { SpeakingMessage } from '@/components/chat/DeviceMessage'
import { useChatReactions } from '@/hooks/useChatReactions'
import { useSqlWriteRequests } from '@/hooks/useSqlWriteRequests'
import { PRESENCE_STYLE, isRunning, type AgentPresence } from '@/lib/agent-presence'
import { useSessionActivity } from '@/hooks/useSessionActivity'
import { avatarStateForPresence } from './LiveAvatar'
import AgentHeaderBar from './AgentHeaderBar'
import { primaryAmpAddress } from '@/lib/status-format'
import { accountOf } from '@/lib/credential-words'
import { agentWorkingDirectory, getAgentBaseUrl } from '@/lib/agent-utils'
import { useEffect, useRef, useState, useCallback, useMemo, type KeyboardEvent, type ChangeEvent } from 'react'
import { User, Bot, Wrench, Loader2, Send, AlertCircle, ChevronDown, ChevronRight, Copy, Check, MessageSquare, ScanEye, Info, Clock } from 'lucide-react'
import { MarkdownContent } from '@/components/chat/MarkdownRenderer'
import ToolBurstGroup from '@/components/chat/ToolBurstGroup'
import LoadEarlierMessages from '@/components/chat/LoadEarlierMessages'
import { mergeHistory, prependPage, type HistoryCursor } from '@/lib/chat-history-paging'
import { useKeepScrollOnPrepend } from '@/hooks/useKeepScrollOnPrepend'
import { withDividers, groupMessages, getToolPreview, type ToolBurst } from '@/lib/chat-utils'
import { useChatFind } from '@/hooks/useChatFind'
import { ChatFind, ChatDividerLine } from '@/components/chat/ChatFind'
import { reconcilePending, markQuarantined, quarantineOutcome, expireQuarantined } from '@/lib/pending-reconcile.mjs'
import {
  isQuestionAnswered as sharedIsAnswered,
  isQuestionCurrent as sharedIsCurrent,
  paneCardBelongsToTranscriptQuestion,
} from '@/lib/question-state.mjs'
import type { Agent, AgentView } from '@/types/agent'
import { useT, getT } from '@/lib/i18n'
import SlashCommandMenu, { useSlashMenu } from '@/components/chat/SlashCommandMenu'
import { serverText } from '@/lib/server-text'

// Collapsible thinking block
function ThinkingBlock({ text, timestamp }: { text: string; timestamp?: string }) {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const preview = text.slice(0, 120) + (text.length > 120 ? '...' : '')

  return (
    <div className="flex justify-start">
      <div className="max-w-[85%] min-w-0 overflow-hidden">
        <div
          className="rounded-2xl px-4 py-3 bg-purple-900/20 border border-purple-700/30 cursor-pointer transition-colors hover:bg-purple-900/30"
          onClick={() => setExpanded(!expanded)}
        >
          <div className="flex items-center gap-2 mb-1">
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-purple-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-purple-400" />
            )}
            <span className="text-xs text-purple-400 italic">{t('Thinking')}</span>
            {timestamp && (
              <span className="text-xs text-purple-500/50 ml-auto">
                {new Date(timestamp).toLocaleTimeString(getT().locale('en-US'), { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>
          {expanded ? (
            <div className="text-sm text-purple-200/80 whitespace-pre-wrap break-words italic max-h-64 overflow-y-auto select-text">
              {text}
            </div>
          ) : (
            <p className="text-sm text-purple-300/50 truncate italic">{preview}</p>
          )}
        </div>
      </div>
    </div>
  )
}

type ChatMode = 'power' | 'assisted'

interface ChatViewProps {
  agent: Agent
  isActive?: boolean  // Only connect WebSocket when active (prevents resource waste with many agents)
}

interface Message {
  type: 'user' | 'assistant' | 'tool_use' | 'tool_result' | 'thinking' | 'summary' | 'system' | 'queue-operation'
    // Emitted by parseJsonlLines for every completed tool call. Carries no
    // payload — it exists so the UI can tell an answered question from a live
    // one after a page reload. See isQuestionAnswered.
    | 'tool_result_marker'
    // Text the system put in the conversation (B024): shown only in X-Ray
    | 'system_notice'
    // Words someone said or typed at one of the agent's devices (F098): always shown
    | 'device_message'
    // A turn of the agent's speaking side (F100)
    | 'speaking_message'
  tool_use_id?: string
  timestamp?: string
  uuid?: string
  message?: {
    content?: string | ContentBlock[]
    model?: string
  }
  thinking?: string
  summary?: string
  toolName?: string
  toolInput?: any
  // For queue-operation type
  operation?: 'enqueue' | 'dequeue'
  content?: string
  // For system_notice
  kind?: string
  text?: string
  // For device_message
  device?: string
  source?: string | null
}

interface ContentBlock {
  type: string
  text?: string
  name?: string
  input?: any
  id?: string
  [key: string]: any
}

interface PendingMessage {
  id: string
  text: string
  timestamp: string
  /** delivered: the server read the pane and saw it submitted (chat:sent) */
  /** quarantined: a policy rule waits for an approver (F118, AMP 07); rejected: rejected, expired or not delivered after approval */
  status: 'sending' | 'delivered' | 'failed' | 'quarantined' | 'rejected'
  /** The server's words for quarantined / rejected */
  note?: string
  quarantineId?: string
  expiresAt?: string
}

/** Extract the plain text of a message for pending-echo matching. */
function messageText(m: Message): string {
  if (m.type === 'queue-operation' && m.content) return m.content
  const content = m.message?.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n\n')
  }
  return ''
}

/** Dedup key: uuid when present, otherwise a content-derived fallback so
 *  uuid-less messages (synthesized/summary) can't duplicate on overlapping reads. */
function messageKey(m: Message): string {
  if (m.uuid) return m.uuid
  return `${m.type}|${m.timestamp || ''}|${messageText(m).slice(0, 120)}`
}

const PENDING_EXPIRY_MS = 15000
/** Let the TUI open its free-text field before the answer is pasted into it. */
const QUESTION_OTHER_SETTLE_MS = 400

/** What a system note is, in a few words (B024). */
function systemNoteLabel(kind: string | undefined, text: string): string {
  const t = getT()
  if (kind === 'skill') {
    const name = text.match(/^Base directory for this skill:\s*(\S+)/)?.[1]?.split('/').filter(Boolean).pop()
    return name ? t('Skill loaded: {name}', { name }) : t('Skill loaded')
  }
  if (kind === 'stop-hook') return t('Unread messages notice')
  if (kind === 'message-notice') return t('New message notice')
  if (kind === 'task-notification') return t('Background task notice')
  if (kind === 'agent-message') return t('Message from another session')
  if (kind === 'canvas') return t('Canvas action')
  if (kind === 'reaction') return t('Reaction sent to the agent')
  if (kind === 'interrupted') return t('Interrupted')
  if (kind === 'command') return t('Slash command')
  if (kind === 'compact-summary') return t('Conversation summary after compaction')
  return t('System')
}

/** Text the system put in the conversation, shown in X-Ray only: on the left, not as the person's bubble. */
function SystemNote({ kind, text, timestamp }: { kind?: string; text: string; timestamp?: string }) {
  const t = useT()
  const lines = text.split('\n')
  const label = systemNoteLabel(kind, text)
  return (
    <div className="flex justify-start">
      <div className="max-w-[85%] min-w-0 rounded-xl border border-dashed border-slate-600 bg-slate-900/70 px-3 py-2 text-slate-300">
        <div className="flex items-center gap-2 text-xs text-slate-400 mb-1">
          <Info className="w-3.5 h-3.5" />
          <span>{t('System · {label}', { label })}</span>
          {timestamp && <span className="opacity-60">{new Date(timestamp).toLocaleTimeString(getT().locale())}</span>}
        </div>
        {lines.length > 4 || text.length > 400 ? (
          <details>
            <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200">{t('Show text ({n} lines)', { n: lines.length })}</summary>
            <pre className="mt-1 whitespace-pre-wrap break-words text-xs font-mono">{text}</pre>
          </details>
        ) : (
          <pre className="whitespace-pre-wrap break-words text-xs font-mono">{text}</pre>
        )}
      </div>
    </div>
  )
}

export default function ChatView({ agent, isActive = false }: ChatViewProps) {
  const t = useT()
  const { requests: secretRequests, refresh: refreshSecretRequests } = useSecretRequests(agent.id, isActive)
  const { requests: sqlWriteRequests, refresh: refreshSqlWriteRequests } = useSqlWriteRequests(agent.id, isActive)
  // What the sidebar and terminal read: one status for every view
  const { presenceOf, snapshotOf } = useSessionActivity()
  const [messages, setMessages] = useState<Message[]>([])
  // Pending bubbles survive leaving the chat.
  //
  // These carry the Retry button for a message that may not have landed. They
  // were component state, so switching to the terminal tab unmounted ChatView and
  // took the evidence with it — the message was gone and there was nothing left
  // to retry. Keyed per agent, same as the draft.
  const pendingKey = `aimaestro-chat-pending-${agent.id}`
  /**
   * Drop any pending bubble whose text now appears in the transcript.
   * Shared with MobileChatView — see lib/pending-reconcile.mjs for the two
   * opposite ways this used to fail.
   */
  const clearEchoedPending = useCallback((msgs: Message[]) => {
    setPendingMessages(prev => reconcilePending(prev, msgs, messageText) as PendingMessage[])
  }, [])

  const [pendingMessages, setPendingMessages] = useState<PendingMessage[]>(() => {
    if (typeof window === 'undefined') return []
    try {
      const raw = localStorage.getItem(pendingKey)
      const parsed = raw ? JSON.parse(raw) : []
      // A bubble still marked 'sending' from a previous mount cannot be waited
      // on any more — the socket that would have confirmed it is gone. Show it
      // as failed so it is actionable rather than spinning forever.
      return Array.isArray(parsed)
        ? parsed.map((p: PendingMessage) => p.status === 'sending' ? { ...p, status: 'failed' as const } : p)
        : []
    } catch { return [] }
  })

  useEffect(() => {
    try {
      if (pendingMessages.length) localStorage.setItem(pendingKey, JSON.stringify(pendingMessages))
      else localStorage.removeItem(pendingKey)
    } catch { /* quota / private mode */ }
  }, [pendingMessages, pendingKey])
  // The draft survives leaving the chat.
  //
  // ChatView UNMOUNTS when you switch to the terminal tab, so anything typed and
  // not yet sent was simply gone on the way back — retype it. Keyed per agent so
  // two agents do not share a draft.
  const draftKey = `aimaestro-chat-draft-${agent.id}`
  const [input, setInput] = useState(() => {
    if (typeof window === 'undefined') return ''
    try { return localStorage.getItem(draftKey) || '' } catch { return '' }
  })

  useEffect(() => {
    try {
      if (input) localStorage.setItem(draftKey, input)
      else localStorage.removeItem(draftKey)
    } catch { /* private mode, quota — a lost draft is not worth throwing over */ }
  }, [input, draftKey])
  const [isLoading, setIsLoading] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chatReactions = useChatReactions(agent.id, getAgentBaseUrl(agent), messages, setError)
  const attach = useAttachFiles(agent.id, getAgentBaseUrl(agent))
  const [lastModified, setLastModified] = useState<string | null>(null)
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set())
  const [answeredQuestions, setAnsweredQuestions] = useState<Set<string>>(new Set())
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null)
  const [hookState, setHookState] = useState<{
    status: string;
    message?: string;
    description?: string;
    toolName?: string;
    toolInput?: {
      command?: string;
      file_path?: string;
      path?: string;
      [key: string]: any;
    };
    options?: Array<{
      key: string;
      label: string;
      action: string;
      rule?: string;
    }>;
    answerBy?: 'arrows';
    selectedIndex?: number;
    cardId?: string;
    login?: { url: string; error?: string };
    notificationType?: string;
    updatedAt?: string;
  } | null>(null)
  const [loginResult, setLoginResult] = useState<LoginCodeResult | null>(null)
  const [liveActivity, setLiveActivity] = useState<{ label: string; detail?: string } | null>(null)
  const [chatMode, setChatMode] = useState<ChatMode>(() => {
    if (typeof window === 'undefined') return 'assisted'
    return (localStorage.getItem('aimaestro-chat-mode') as ChatMode) || 'assisted'
  })
  const [chatWsConnected, setChatWsConnected] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesContainerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | undefined>(undefined)
  const reconnectAttemptsRef = useRef(0)
  // Latest connect() from the WS effect, callable from the visibility handler
  // (which previously reset the attempt counter but never actually reconnected
  // once the socket was gone — chat stayed dead until an agent switch)
  const connectRef = useRef<(() => void) | null>(null)
  // Scroll-stick: only autoscroll when the user is already near the bottom
  const stickToBottomRef = useRef(true)
  const [hasUnseenMessages, setHasUnseenMessages] = useState(false)
  // Older history, loaded page by page when the person scrolls up (lib/chat-history-paging)
  const messagesRef = useRef<Message[]>([])
  messagesRef.current = messages
  const historyCursorRef = useRef<HistoryCursor | null>(null)
  const [historyHasMore, setHistoryHasMore] = useState(false)
  const [olderLoading, setOlderLoading] = useState(false)
  const [olderFailed, setOlderFailed] = useState(false)
  const olderTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const keepScrollOnPrepend = useKeepScrollOnPrepend(messagesContainerRef, messages)

  // Track if we've done initial load
  const hasLoadedRef = useRef(false)
  // Track last message ID for scroll behavior
  const prevLastMsgIdRef = useRef<string | null>(null)
  // Track last pong for dead connection detection
  const lastPongRef = useRef<number>(Date.now())

  // Persist chat mode
  const toggleChatMode = () => {
    const next = chatMode === 'power' ? 'assisted' : 'power'
    setChatMode(next)
    localStorage.setItem('aimaestro-chat-mode', next)
  }

  // ── WebSocket connection for chat ─────────────────────────────────
  // Stable session name: computed once per agent identity, not on every agent object refresh
  const chatSessionName = useMemo(() =>
    (agent as any).session?.tmuxSessionName || agent.name || agent.id,
    [agent.id, agent.name, agent.alias, (agent as any).session?.tmuxSessionName]
  )

  const getChatWsUrl = useCallback(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = window.location.host
    let url = `${protocol}//${host}/term?name=${encodeURIComponent(chatSessionName)}&chatOnly=1`
    if (agent.hostId && agent.hostId !== 'local') {
      url += `&host=${encodeURIComponent(agent.hostId)}`
    }
    return url
  }, [chatSessionName, agent.hostId])

  const sendChatMessage = useCallback((type: string, payload?: Record<string, any>) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type, ...payload }))
      return true
    }
    return false
  }, [])

  // Request history (used for initial load + manual refresh)
  const requestHistory = useCallback(() => {
    setIsLoading(true)
    sendChatMessage('chat:requestHistory', { agentId: agent.id })
  }, [sendChatMessage, agent.id])

  // Ask for the page before the oldest loaded message. A host on an older version answers with the
  // full history instead (no historyStart), which ends paging; no answer at all becomes "try again".
  const loadOlder = useCallback(() => {
    const cursor = historyCursorRef.current
    if (!cursor || cursor.start <= 0 || olderLoading) return
    if (!sendChatMessage('chat:requestHistory', { agentId: agent.id, before: cursor.start, conversationFile: cursor.file })) return
    setOlderLoading(true)
    setOlderFailed(false)
    clearTimeout(olderTimeoutRef.current)
    olderTimeoutRef.current = setTimeout(() => { setOlderLoading(false); setOlderFailed(true) }, 15000)
  }, [sendChatMessage, agent.id, olderLoading])

  useEffect(() => () => clearTimeout(olderTimeoutRef.current), [])

  const find = useChatFind({ agentId: agent.id, send: sendChatMessage, cursorRef: historyCursorRef, rootRef: messagesContainerRef, messages })
  const receiveFind = useRef(find.receive)
  receiveFind.current = find.receive

  // Connect/disconnect WebSocket based on isActive
  useEffect(() => {
    if (!isActive || !agent?.id) return

    const sessionName = agent.name || agent.id

    const connect = () => {
      if (wsRef.current?.readyState === WebSocket.OPEN) return
      // Close zombie sockets stuck in CONNECTING
      if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) {
        wsRef.current.close()
        wsRef.current = null
      }

      const ws = new WebSocket(getChatWsUrl())

      ws.onopen = () => {
        console.log(`[ChatView] Connected to chat WS for ${sessionName}`)
        setChatWsConnected(true)
        reconnectAttemptsRef.current = 0
        // Request history on connect
        ws.send(JSON.stringify({ type: 'chat:requestHistory', agentId: agent.id }))
        setIsLoading(true)
        setError(null)
      }

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data)

          switch (data.type) {
            case 'chat:history': {
              chatReactions.reload()
              const history = data.data || {}
              const merged = mergeHistory(messagesRef.current, historyCursorRef.current, history, messageKey)
              historyCursorRef.current = merged.cursor
              setHistoryHasMore(merged.hasMore)
              setOlderLoading(false)
              const newMessages = merged.messages
              setMessages(newMessages)
              setHookState(history.hookState || null)
              setLastModified(history.lastModified || null)
              setError(null)
              // History always contains what was sent, so reconcile against it on
              // EVERY push — not only the first. Doing it once was why a bubble
              // survived a reconnect or tab switch and rendered beside the real
              // message forever.
              if (!hasLoadedRef.current) {
                setPendingMessages([])
              } else {
                clearEchoedPending(newMessages)
              }
              hasLoadedRef.current = true
              setIsLoading(false)
              break
            }

            case 'chat:reaction':
              chatReactions.apply(data)
              break
            case 'chat:searchResults':
              receiveFind.current(data.data || {})
              break

            case 'chat:historyPage': {
              clearTimeout(olderTimeoutRef.current)
              const res = prependPage(messagesRef.current, historyCursorRef.current, data.data || {}, messageKey)
              historyCursorRef.current = res.cursor
              setHistoryHasMore(res.hasMore)
              setOlderFailed(res.failed)
              setOlderLoading(false)
              if (res.messages !== messagesRef.current) {
                keepScrollOnPrepend()
                setMessages(res.messages)
              }
              break
            }

            case 'chat:messages': {
              // Incremental new messages from JSONL watcher (only fires on real file changes)
              const newMsgs = data.data || []
              if (newMsgs.length > 0) {
                setError(null)
                setMessages(prev => {
                  const existingKeys = new Set(prev.map(messageKey))
                  const uniqueNew = newMsgs.filter((m: Message) => !existingKeys.has(messageKey(m)))
                  if (uniqueNew.length === 0) return prev
                  // No cap: older pages the person loaded stay (the cursor counts from the front)
                  return [...prev, ...uniqueNew]
                })
                // Clear a pending bubble ONLY when ITS OWN echo appears in the
                // transcript (user message or queued enqueue with matching text).
                // Previously ANY user/assistant message cleared ALL pending
                // bubbles — unrelated agent output made your message look
                // delivered when it might not be.
                clearEchoedPending(newMsgs)

                // Assistant response means the agent moved on — clear sticky permission + activity
                if (newMsgs.some((m: Message) => m.type === 'assistant')) {
                  setHookState(null)
                  setLiveActivity(null)
                }
              }
              break
            }

            case 'chat:hookState': {
              // Permission prompts are sticky against MISSING information, not
              // against contradicting information.
              //
              // `null` means "I could not read a state" — a transient failure must
              // not drop a live permission card mid-approval. A concrete status
              // means the server looked and the agent is not at a prompt, and
              // since v0.38.17 the server validates that against the pane before
              // serving a permission card at all.
              //
              // Ignoring a concrete status was the client-side twin of the server
              // deadlock fixed in v0.38.15: one false permission_request pinned the
              // card, and only an assistant message could clear it — which an idle
              // agent receiving nothing will never produce.
              const newState = data.data || null
              setHookState(prev => {
                if (prev?.status === 'permission_request' && newState === null) return prev
                return newState
              })
              break
            }

            case 'chat:sent': {
              // The server saw the text submitted in the pane: mark that bubble delivered (B038).
              // A late confirmation also rescues a bubble the expiry already marked failed.
              const sentText = (data.message || '').trim()
              setPendingMessages(prev => {
                const idx = prev.findIndex(p => p.status !== 'delivered' && (!sentText || p.text.trim() === sentText))  // a host before this fix sends no text: the oldest one
                if (idx === -1) return prev
                const next = [...prev]
                next[idx] = { ...next[idx], status: 'delivered' }
                return next
              })
              break
            }

            case 'chat:quarantined': {
              setPendingMessages(prev => markQuarantined(prev, data) as PendingMessage[])
              break
            }

            case 'chat:quarantineOutcome': {
              setPendingMessages(prev => quarantineOutcome(prev, data) as PendingMessage[])
              break
            }

            case 'chat:activity': {
              setLiveActivity(data.data || null)
              break
            }

            case 'pong': {
              lastPongRef.current = Date.now()
              break
            }

            case 'chat:sendFailed': {
              // Server refused/failed the send (permission prompt up, paste
              // unverified, etc.) — mark the matching pending bubble failed
              // NOW instead of letting it spin until the 30s expiry
              const failedText = (data.message || '').trim()
              setPendingMessages(prev => {
                const idx = prev.findIndex(p => p.status === 'sending' && p.text.trim() === failedText)
                if (idx === -1) return prev
                const next = [...prev]
                next[idx] = { ...next[idx], status: 'failed' }
                return next
              })
              break
            }

            case 'chat:loginCodeResult': {
              setLoginResult(data.data || null)
              break
            }

            case 'chat:error': {
              setError(data.error || getT()('Unknown error'))
              setIsLoading(false)
              break
            }
          }
        } catch {
          // Not JSON — ignore (shouldn't happen on chatOnly connection)
        }
      }

      ws.onclose = () => {
        console.log(`[ChatView] Chat WS disconnected for ${sessionName}`)
        setChatWsConnected(false)
        // Guard against stale closures
        if (wsRef.current !== ws) return
        wsRef.current = null

        // Auto-reconnect with backoff (up to 5 attempts)
        if (reconnectAttemptsRef.current < 5) {
          reconnectAttemptsRef.current++
          reconnectTimeoutRef.current = setTimeout(connect, 3000)
        }
      }

      ws.onerror = () => {
        // onclose will fire after this — reconnect handled there
      }

      wsRef.current = ws
    }

    connectRef.current = connect
    connect()

    return () => {
      connectRef.current = null
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current)
      }
      if (wsRef.current) {
        wsRef.current.close()
        wsRef.current = null
      }
      setChatWsConnected(false)
    }
  }, [agent.id, isActive, getChatWsUrl])

  // Reconnect chat WS when page becomes visible (mobile background recovery)
  useEffect(() => {
    if (!isActive) return

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          reconnectAttemptsRef.current = 0 // Reset for fresh retries
          if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) {
            // Zombie socket — closing it triggers onclose → reconnect
            wsRef.current.close()
          } else {
            // No socket at all (retries exhausted while backgrounded) —
            // reconnect directly; closing nothing reconnects nothing
            connectRef.current?.()
          }
        }
      } else {
        // Page hidden — cancel pending reconnects
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current)
        }
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [isActive])

  // Heartbeat: send ping every 15s, force reconnect if no pong for 45s
  useEffect(() => {
    if (!isActive) return

    const interval = setInterval(() => {
      // One reference for the whole tick: the socket can be replaced or cleared by a reconnect, and a ping
      // must never throw on a socket that has just gone
      const ws = wsRef.current
      if (ws && ws.readyState === WebSocket.OPEN) {
        // If no pong received in 45s, connection is dead — force reconnect
        if (Date.now() - lastPongRef.current > 45000) {
          console.log('[ChatView] No pong in 45s — forcing reconnect')
          ws.close() // triggers onclose → reconnect
          return
        }
        try { ws.send(JSON.stringify({ type: 'ping' })) } catch { /* closed between the check and the send: the reconnect handles it */ }
      }
    }, 15000)

    return () => clearInterval(interval)
  }, [isActive])

  // Track whether the user is near the bottom of the message list.
  // Autoscroll only sticks when they are — scrolling up to read history no
  // longer gets yanked back down by every incoming message.
  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    stickToBottomRef.current = nearBottom
    if (nearBottom) setHasUnseenMessages(false)
  }, [])

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    stickToBottomRef.current = true
    setHasUnseenMessages(false)
    messagesEndRef.current?.scrollIntoView({ behavior })
  }, [])

  // Auto-scroll to bottom when new messages or pending messages arrive
  useEffect(() => {
    if (messages.length === 0 && pendingMessages.length === 0) return

    const lastMsg = messages[messages.length - 1]
    const lastId = lastMsg?.uuid || lastMsg?.timestamp || null
    const isInitialLoad = prevLastMsgIdRef.current === null
    const hasNewMessages = lastId !== prevLastMsgIdRef.current
    prevLastMsgIdRef.current = lastId

    if (isInitialLoad) {
      scrollToBottom('instant' as ScrollBehavior)
    } else if (hasNewMessages || pendingMessages.length > 0) {
      if (stickToBottomRef.current) {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
      } else if (hasNewMessages) {
        setHasUnseenMessages(true)
      }
    }
  }, [messages, pendingMessages, scrollToBottom])

  // Auto-scroll when permission prompt appears (needs action — always surface it)
  useEffect(() => {
    if (hookState?.status === 'permission_request') {
      scrollToBottom()
    }
  }, [hookState, scrollToBottom])

  // Expire stuck pending bubbles into a visible "failed" state with retry.
  // Without this, a lost message spins "Sending..." forever.
  useEffect(() => {
    if (pendingMessages.length === 0) return
    const timer = setInterval(() => {
      const now = Date.now()
      setPendingMessages(prev => {
        let changed = false
        const next = prev.map(p => {
          if (p.status === 'sending' && now - new Date(p.timestamp).getTime() > PENDING_EXPIRY_MS) {
            changed = true
            return { ...p, status: 'failed' as const }
          }
          return p
        })
        return expireQuarantined(changed ? next : prev, now) as PendingMessage[]
      })
    }, 5000)
    return () => clearInterval(timer)
  }, [pendingMessages.length])

  // Answer a permission / choice menu (a single key like "1"/"2"/"3").
  // Uses the dedicated permission path: the server sends it as a RAW KEYSTROKE
  // that actually selects the menu option, and bypasses the send guard that was
  // silently swallowing these clicks (the "response never lands" bug).
  // cardId: the card tapped, so the server refuses the answer when the question on screen has changed since
  const sendQuickResponse = (text: string, cardId?: string) => {
    setHookState(null)  // clear the sticky card optimistically
    const sent = sendChatMessage('chat:permissionResponse', { key: text, ...(cardId && { cardId }) })
    if (!sent) setError(t('Not connected — reopen the agent and try again'))
  }

  // Retry a failed pending message (re-sends and resets its expiry clock)
  const retryPendingMessage = (id: string) => {
    const pending = pendingMessages.find(p => p.id === id)
    if (!pending) return
    const sent = sendChatMessage('chat:send', { message: pending.text })
    setPendingMessages(prev => prev.map(p =>
      p.id === id
        ? { ...p, status: sent ? 'sending' as const : 'failed' as const, timestamp: new Date().toISOString() }
        : p
    ))
    if (!sent) setError(t('Not connected — reconnecting...'))
  }

  const dismissPendingMessage = (id: string) => {
    setPendingMessages(prev => prev.filter(p => p.id !== id))
  }

  /**
   * The live AskUserQuestion on screen, if there is one.
   *
   * Claude Code treats free text as a legitimate answer to a question — its own
   * terminal prompt reads "Enter a number, or type your own answer", and the SDK
   * documents the custom string being used as the answer value. So typing in the
   * chat must answer the question, not be refused.
   *
   * In the TUI the free-text field lives behind the last option ("Other"), so we
   * press that first and then send the text. Without this, typing while a menu is
   * open goes nowhere and the only way through is a terminal.
   */
  const liveQuestion = (): { otherIndex: number } | null => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const t = getAskUserQuestion(messages[i])
      if (!t?.id || !t.input?.questions?.length) continue
      if (isQuestionAnswered(t.id) || !isQuestionCurrent(t.id)) return null
      const q = t.input.questions[0] as { options?: unknown[] }
      return { otherIndex: (q.options?.length || 0) + 1 }
    }
    return null
  }

  // Send message via WebSocket
  const handleSend = () => {
    if (!input.trim() || isSending) return

    const messageToSend = input.trim()

    // Check connection BEFORE clearing input — don't lose the user's text
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      setError(t('Not connected — reconnecting...'))
      reconnectAttemptsRef.current = 0
      if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) {
        wsRef.current.close()
      }
      return
    }

    setInput('')
    try { localStorage.removeItem(draftKey) } catch { /* ignore */ }
    setIsSending(true)

    // Reset textarea height
    if (inputRef.current) {
      inputRef.current.style.height = 'auto'
    }

    // Add to pending messages immediately for instant feedback
    const pendingMsg: PendingMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: messageToSend,
      timestamp: new Date().toISOString(),
      status: 'sending',
    }
    setPendingMessages(prev => [...prev, pendingMsg])

    // Answering a live question: open its free-text field first, then send.
    //
    // The deferred branch used to return `true` before the send had happened, so a
    // socket that dropped during the settle window failed silently and the bubble
    // spun to "Not confirmed" 30s later with no error. Report on the ACTUAL send:
    // the deferred one reports late rather than optimistically.
    const q = liveQuestion()
    const doSend = () => sendChatMessage('chat:send', { message: messageToSend })

    let sent = true
    if (q) {
      sendChatMessage('chat:permissionResponse', { key: String(q.otherIndex) })
      setTimeout(() => {
        if (!doSend()) {
          setError(t('Not connected — reconnecting…'))
          setPendingMessages(prev =>
            prev.map(p => (p.id === pendingMsg.id ? { ...p, status: 'failed' as const } : p))
          )
        }
      }, QUESTION_OTHER_SETTLE_MS)
    } else {
      sent = doSend()
    }
    if (!sent) {
      setError(t('Failed to send — try again'))
      setPendingMessages(prev => prev.filter(p => p.id !== pendingMsg.id))
      setInput(messageToSend)
      try { localStorage.setItem(draftKey, messageToSend) } catch { /* ignore */ }
    }

    setIsSending(false)
    inputRef.current?.focus()
  }

  const slash = useSlashMenu(input, setInput, agent.program)

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Dictation or an IME still holds marked text: this Enter commits it. Sending now clears the box, then the
    // browser puts the committed phrase back, and it rides along with the next message.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (slash.onKeyDown(e)) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  // Auto-growing textarea
  const handleInputChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value)
    const el = e.target
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 160) + 'px'
  }

  const toggleTool = (toolId: string) => {
    setExpandedTools(prev => {
      const next = new Set(prev)
      if (next.has(toolId)) {
        next.delete(toolId)
      } else {
        next.add(toolId)
      }
      return next
    })
  }

  const copyToClipboard = async (text: string, index: number) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedIndex(index)
      setTimeout(() => setCopiedIndex(null), 2000)
    } catch (err) {
      console.error('Failed to copy:', err)
    }
  }

  const formatTimestamp = (timestamp?: string) => {
    if (!timestamp) return ''
    return new Date(timestamp).toLocaleTimeString(getT().locale('en-US'), {
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  const getMessageContent = (message: Message): string => {
    if (message.thinking) return message.thinking
    if (message.summary) return message.summary

    // Handle queue-operation (enqueued user messages)
    if (message.type === 'queue-operation' && message.content) {
      return message.content
    }

    const content = message.message?.content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .filter(block => block.type === 'text' && block.text)
        .map(block => block.text)
        .join('\n\n')
    }
    return ''
  }

  const getToolsFromMessage = (message: Message): ContentBlock[] => {
    const content = message.message?.content
    if (!Array.isArray(content)) return []
    return content.filter(block => block.type === 'tool_use')
  }

  // Extract AskUserQuestion tool_use from a message (if any)
  const getAskUserQuestion = (message: Message): ContentBlock | null => {
    const content = message.message?.content
    if (!Array.isArray(content)) return null
    return content.find(block => block.type === 'tool_use' && block.name === 'AskUserQuestion') || null
  }

  // Shared with MobileChatView — see lib/question-state.mjs. These rules were
  // duplicated in both renderers and had to be fixed twice on 15 Sep 2026.
  const isQuestionAnswered = (toolUseId: string): boolean =>
    sharedIsAnswered(messages, toolUseId, answeredQuestions)

  const isQuestionCurrent = (toolUseId: string): boolean =>
    sharedIsCurrent(messages, toolUseId, hookState)

  // Render tool-specific expanded content
  const renderToolExpanded = (tool: ContentBlock) => {
    const input = tool.input
    if (!input) return null
    const name = tool.name || ''

    switch (name) {
      case 'Bash':
        return (
          <div className="px-3 pb-3">
            <pre className="text-xs bg-gray-950/50 p-2 rounded whitespace-pre-wrap break-all max-h-48 overflow-y-auto font-mono text-green-300">
              {input.command || ''}
            </pre>
          </div>
        )
      case 'Read':
      case 'Write':
      case 'Edit':
      case 'MultiEdit':
        return (
          <div className="px-3 pb-3 space-y-1">
            {input.file_path && (
              <div className="text-xs font-mono bg-gray-950/50 px-2 py-1.5 rounded text-blue-300">
                {input.file_path}
              </div>
            )}
            {input.description && (
              <p className="text-xs text-gray-400 italic">{input.description}</p>
            )}
            {input.old_string && (
              <pre className="text-xs bg-red-950/30 p-2 rounded overflow-x-auto max-h-32 overflow-y-auto text-red-300 border border-red-900/30">
                {input.old_string}
              </pre>
            )}
            {input.new_string && (
              <pre className="text-xs bg-green-950/30 p-2 rounded overflow-x-auto max-h-32 overflow-y-auto text-green-300 border border-green-900/30">
                {input.new_string}
              </pre>
            )}
            {input.content && name === 'Write' && (
              <pre className="text-xs bg-gray-950/50 p-2 rounded overflow-x-auto max-h-48 overflow-y-auto text-gray-300">
                {typeof input.content === 'string' ? input.content.slice(0, 500) + (input.content.length > 500 ? '\n...' : '') : ''}
              </pre>
            )}
          </div>
        )
      case 'Grep':
        return (
          <div className="px-3 pb-3">
            <div className="text-xs font-mono bg-gray-950/50 px-2 py-1.5 rounded text-yellow-300">
              /{input.pattern || ''}/{input.path ? ` ${t('in {path}', { path: input.path })}` : ''}
            </div>
          </div>
        )
      case 'Glob':
        return (
          <div className="px-3 pb-3">
            <div className="text-xs font-mono bg-gray-950/50 px-2 py-1.5 rounded text-yellow-300">
              {input.pattern || ''}
            </div>
          </div>
        )
      default:
        return (
          <div className="px-3 pb-3">
            <pre className="text-xs bg-gray-950/50 p-2 rounded overflow-x-auto max-h-48 overflow-y-auto text-gray-300">
              {JSON.stringify(input, null, 2)}
            </pre>
          </div>
        )
    }
  }

  const isOnline = isRunning(agent)

  // Group consecutive tool-only messages into collapsible bursts
  const groupedItems = useMemo(() => withDividers(groupMessages(messages, chatMode), find.found), [messages, chatMode, find.found, t])

  // The status is the shared store's (hooks/useSessionActivity.ts), the same
  // value the sidebar and the terminal show. The chat's own data only adds the
  // detail wording ("Working · Bash · yarn test", "Needs you · approval").
  const presence: AgentPresence = presenceOf(agent)
  const presenceStyle = PRESENCE_STYLE[presence]

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-gray-900">
      {/* Header: which agent, where, what it is doing (shared with the terminal tab) */}
      <AgentHeaderBar
        hostId={agent.hostId}
        remote={getAgentBaseUrl(agent) !== ''}
        name={agent.label || agent.name || t('Agent')}
        roleLine={agentRoleLine(agent.tags)}
        workingDirectory={agentWorkingDirectory(agent)}
        address={primaryAmpAddress(agent as any)}
        account={accountOf(agent)}
        activeDevice={(agent as AgentView).activeDevice}
        snapshot={snapshotOf(agent)}
        presence={presence}
        avatar={{ agentId: agent.id, src: agent.avatar, hostUrl: getAgentBaseUrl(agent), state: avatarStateForPresence(presence) }}
        status={
          presence === 'working'
            ? (liveActivity ? t('Working · {label}…', { label: liveActivity.label + (liveActivity.detail ? ` · ${liveActivity.detail}` : '') }) : t('Working…'))
            : presence === 'needs-you'
              ? (hookState?.status === 'permission_request' ? t('Needs you · approval') : t('Needs you'))
              : t(presenceStyle.label)
        }
        actions={
          // X-Ray changes what the chat shows (thinking and tool calls), so it
          // stays, with a label. Refresh went: the chat is live and reconnects.
          <button
            onClick={toggleChatMode}
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
              chatMode === 'power'
                ? 'text-amber-300 bg-amber-400/15 hover:bg-amber-400/25'
                : 'text-gray-300 hover:bg-gray-700'
            }`}
            title={chatMode === 'power' ? t('X-Ray on: showing thinking, tool calls and system notes. Click to hide them') : t('X-Ray off: click to show thinking, tool calls and system notes')}
            aria-pressed={chatMode === 'power'}
          >
            <ScanEye className="w-4 h-4" />
            {t('X-Ray')}
          </button>
        }
      />

      <div className="relative h-0 flex-shrink-0"><ChatFind find={find} /></div>

      {/* Messages Area */}
      <div
        ref={messagesContainerRef}
        onScroll={handleMessagesScroll}
        className="flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-4 relative"
        style={{ minHeight: 0 }}
      >
        {isLoading && messages.length === 0 && (
          <div className="flex items-center justify-center h-full">
            <Loader2 className="w-6 h-6 text-gray-400 animate-spin" />
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 px-4 py-3 bg-red-900/20 border border-red-800 rounded-lg text-sm text-red-400">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            {serverText(error)}
          </div>
        )}

        {/* not while a card is waiting: the empty state is h-full and would push the card out of sight */}
        {!isLoading && messages.length === 0 && !error && secretRequests.length === 0 && sqlWriteRequests.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full text-gray-500">
            <MessageSquare className="w-16 h-16 mb-4 opacity-30" />
            <p className="text-base text-gray-400">{t('Talk to {label}', { label: agent.label || agent.name || t('this agent') })}</p>
            <p className="text-xs mt-1">{t('Send instructions, approve permissions, or ask questions')}</p>
          </div>
        )}

        {messages.length > 0 && (
          <LoadEarlierMessages
            hasMore={historyHasMore}
            loading={olderLoading}
            failed={olderFailed}
            atStart={historyCursorRef.current?.start === 0}
            onLoad={loadOlder}
            rootRef={messagesContainerRef}
          />
        )}

        {groupedItems.map((item, index) => {
          if ('_isDivider' in item) return <ChatDividerLine key={item.key} divider={item} />

          // Tool burst — render collapsible group
          if ('_isBurst' in item) {
            const burst = item as ToolBurst
            return (
              <ToolBurstGroup
                key={`burst-${burst.startTimestamp || index}`}
                burst={burst}
                expandedTools={expandedTools}
                onToggleTool={toggleTool}
                renderToolExpanded={renderToolExpanded}
              />
            )
          }

          const message = item as Message
          if (message.type === 'speaking_message') {
            return <SpeakingMessage key={message.uuid || index} kind={message.kind} device={message.device} source={message.source} text={message.text || ''} timestamp={message.timestamp} />
          }
          if (message.type === 'device_message') {
            return <DeviceMessage key={message.uuid || index} device={message.device} source={message.source} text={message.text || ''} timestamp={message.timestamp} />
          }
          if (message.type === 'system_notice') {
            return <SystemNote key={message.uuid || index} kind={message.kind} text={message.text || ''} timestamp={message.timestamp} />
          }
          const isUser = message.type === 'user'
          const isQueued = message.type === 'queue-operation' && message.operation === 'enqueue'
          const isThinking = message.type === 'thinking'
          const isSummary = message.type === 'summary'
          const content = getMessageContent(message)
          const tools = getToolsFromMessage(message)

          // Skip system messages with no meaningful content
          if (message.type === 'system') return null

          // Skip empty messages and dequeue operations (keep AskUserQuestion even without text)
          if (!content && tools.length === 0 && !getAskUserQuestion(message)) return null
          if (message.type === 'queue-operation' && message.operation !== 'enqueue') return null

          // Assisted mode: only show user↔agent conversation (hide thinking, tools-only, summaries)
          if (chatMode === 'assisted') {
            if (isThinking || isSummary) return null
            // Skip tool-only assistant messages (no text content) — except AskUserQuestion
            const hasAskQuestion = getAskUserQuestion(message) !== null
            if (message.type === 'assistant' && !content && tools.length > 0 && !hasAskQuestion) return null
          }

          // Summary divider — centered horizontal rule with text (power mode only)
          if (isSummary) {
            return (
              <div key={message.uuid || index} className="flex items-center gap-3 my-3 px-2">
                <div className="flex-1 border-t border-gray-700/50" />
                <span className="text-xs text-gray-500 italic whitespace-nowrap">
                  {message.summary || t('Conversation compacted')}
                </span>
                <div className="flex-1 border-t border-gray-700/50" />
              </div>
            )
          }

          // Thinking block — collapsible (power mode only)
          if (isThinking) {
            return <ThinkingBlock key={message.uuid || index} text={content} timestamp={message.timestamp} />
          }

          // Message grouping: check if previous item is same role within 60s
          const prevItem = index > 0 ? groupedItems[index - 1] : null
          const prevMsg = prevItem && !('_isBurst' in prevItem) ? prevItem as Message : null
          const isSameRole = prevMsg && (
            (isUser && prevMsg.type === 'user') ||
            (isQueued && prevMsg.type === 'queue-operation' && prevMsg.operation === 'enqueue') ||
            (!isUser && !isQueued && prevMsg.type === 'assistant')
          )
          const isGrouped = isSameRole && message.timestamp && prevMsg?.timestamp &&
            Math.abs(new Date(message.timestamp).getTime() - new Date(prevMsg.timestamp).getTime()) < 60000

          return (
            <div
              key={message.uuid || index}
              className={`flex ${(isUser || isQueued) ? 'justify-end' : 'justify-start'} ${isGrouped ? '!mt-1' : ''}`}
            >
              <div className={`max-w-[85%] min-w-0 overflow-hidden ${(isUser || isQueued) ? 'order-1' : ''}`}>
                {/* Message bubble */}
                <div
                  className={`rounded-2xl px-4 py-3 ${
                    isQueued
                      ? 'bg-yellow-600/80 text-white border border-yellow-500'
                      : isUser
                      ? 'bg-blue-600 text-white'
                      : 'bg-gray-800 text-gray-200'
                  }`}
                >
                  {/* Header with icon — hide if grouped */}
                  {!isGrouped && (
                    <div className="flex items-center gap-2 mb-1">
                      {isQueued ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : isUser ? (
                        <User className="w-3.5 h-3.5" />
                      ) : (
                        <Bot className="w-3.5 h-3.5" />
                      )}
                      <span className="text-xs opacity-70">
                        {isQueued ? t('Queued') : isUser ? t('You') : (agent.label || agent.name || t('Agent'))}
                      </span>
                      {message.timestamp && (
                        <span className="text-xs opacity-50 ml-auto">
                          {formatTimestamp(message.timestamp)}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Content — use markdown for assistant, plain for user */}
                  {content && (
                    (isUser || isQueued) ? (
                      <div className="text-sm whitespace-pre-wrap break-words">
                        {content}
                      </div>
                    ) : (
                      <MarkdownContent text={content} />
                    )
                  )}

                  {/* Tools — with contextual previews (power mode only) */}
                  {chatMode === 'power' && tools.length > 0 && (
                    <div className="mt-2 space-y-2">
                      {tools.filter(t => t.name !== 'AskUserQuestion').map((tool, toolIdx) => {
                        const toolId = `${index}-${toolIdx}`
                        const isExpanded = expandedTools.has(toolId)
                        const preview = getToolPreview(tool)

                        return (
                          <div
                            key={toolId}
                            className="bg-orange-900/30 rounded-lg border border-orange-800/50"
                          >
                            <button
                              onClick={() => toggleTool(toolId)}
                              className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-orange-900/20 transition-colors rounded-lg"
                            >
                              <Wrench className="w-3.5 h-3.5 text-orange-400 flex-shrink-0" />
                              <span className="text-xs text-orange-300 font-medium">
                                {tool.name || t('Tool')}
                              </span>
                              {preview && !isExpanded && (
                                <span className="text-xs text-orange-400/60 font-mono truncate flex-1 ml-1">
                                  {preview}
                                </span>
                              )}
                              {!preview && <span className="flex-1" />}
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-orange-400 flex-shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-orange-400 flex-shrink-0" />
                              )}
                            </button>

                            {isExpanded && tool.input && renderToolExpanded(tool)}
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* AskUserQuestion — interactive options (shown in both modes) */}
                  {(() => {
                    const askTool = getAskUserQuestion(message)
                    if (!askTool?.input?.questions) return null
                    // Not actionable unless it is BOTH unanswered and still the
                    // live question. Anything else renders as history.
                    const answered = askTool.id
                      ? isQuestionAnswered(askTool.id) || !isQuestionCurrent(askTool.id)
                      : false
                    const questions = askTool.input.questions as Array<{
                      question: string
                      header?: string
                      options: Array<{ label: string; description?: string }>
                      multiSelect?: boolean
                    }>

                    // A question that is answered, or that the conversation has
                    // moved past, collapses to ONE LINE.
                    //
                    // Greying the buttons out was not enough: the full six-option
                    // panel still rendered, on every reload and every switch back
                    // from the terminal, which is what people actually complained
                    // about. It is history — show it as history.
                    if (answered) {
                      return (
                        <div className="mt-2 space-y-1">
                          {questions.map((q, qIdx) => (
                            <div
                              key={qIdx}
                              className="flex items-center gap-2 text-xs text-gray-500 px-2 py-1 rounded bg-gray-800/20"
                            >
                              <Check className="w-3 h-3 flex-shrink-0 text-gray-600" />
                              <span className="truncate">{q.header || q.question}</span>
                              <span className="text-gray-600 flex-shrink-0">{t('· answered')}</span>
                            </div>
                          ))}
                        </div>
                      )
                    }

                    return (
                      <div className="mt-3 space-y-3">
                        {questions.map((q, qIdx) => (
                          <div key={qIdx} className="bg-cyan-900/30 rounded-lg border border-cyan-700/40 p-3">
                            {q.header && (
                              <div className="text-xs font-medium text-cyan-400 mb-1">{q.header}</div>
                            )}
                            <div className="text-sm text-cyan-100 mb-2">{q.question}</div>
                            <div className="space-y-1.5">
                              {q.options.map((opt, optIdx) => (
                                <button
                                  key={optIdx}
                                  onClick={() => {
                                    if (!answered && askTool.id) {
                                      setAnsweredQuestions(prev => new Set(prev).add(askTool.id!))
                                      sendQuickResponse(String(optIdx + 1))
                                    }
                                  }}
                                  disabled={answered || isSending}
                                  className={`flex items-start gap-2 w-full text-left px-3 py-2 rounded-lg transition-all ${
                                    answered
                                      ? 'opacity-50 cursor-default bg-gray-800/30'
                                      : 'bg-cyan-800/20 hover:bg-cyan-700/30 border border-cyan-600/30 hover:border-cyan-500/50'
                                  }`}
                                >
                                  <span className="text-cyan-400 font-bold w-5 text-center flex-shrink-0 mt-0.5">
                                    {optIdx + 1}
                                  </span>
                                  <div className="min-w-0 flex-1">
                                    <span className="text-sm text-cyan-200">{opt.label}</span>
                                    {opt.description && (
                                      <p className="text-xs text-cyan-400/60 mt-0.5">{opt.description}</p>
                                    )}
                                  </div>
                                </button>
                              ))}
                              {/* "Other" option — always present, matches terminal behavior */}
                              {!answered && (
                                <button
                                  onClick={() => {
                                    const input = document.querySelector<HTMLTextAreaElement>('[data-chat-input]')
                                    input?.focus()
                                  }}
                                  disabled={isSending}
                                  className="flex items-center gap-2 w-full text-left px-3 py-2 rounded-lg bg-gray-800/30 hover:bg-gray-700/40 border border-gray-600/30 hover:border-gray-500/50 transition-all"
                                >
                                  <span className="text-gray-400 font-bold w-5 text-center flex-shrink-0">
                                    {q.options.length + 1}
                                  </span>
                                  <span className="text-sm text-gray-300">{t('Other')}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  })()}
                </div>

                {/* Action buttons */}
                {content && (
                  <div className={`mt-1 flex items-center gap-1 ${(isUser || isQueued) ? 'justify-end' : ''}`}>
                    <button
                      onClick={() => copyToClipboard(content, index)}
                      className={`p-1 rounded text-xs transition-colors ${
                        isUser
                          ? 'text-blue-300 hover:text-white'
                          : 'text-gray-500 hover:text-gray-300'
                      }`}
                      title={t('Copy message')}
                    >
                      {copiedIndex === index ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                    {message.uuid && !isQueued && (
                      <ReactionBar
                        reactions={chatReactions.reactions[message.uuid]}
                        onToggle={emoji => chatReactions.toggle(message.uuid!, emoji)}
                      />
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })}

        {/* SECRET REQUESTS (F033): a credential an agent asked for. Not a chat message; the value goes to the vault. */}
        {secretRequests.map((r) => (
          <SecretRequestCard key={r.id} agentId={agent.id} request={r} onDone={refreshSecretRequests} />
        ))}

        {/* SQL WRITE REQUESTS (F037): a change the agent proposed through agentic-sql. Approving is typing the environment name. */}
        {sqlWriteRequests.map((r) => (
          <SqlWriteRequestCard key={r.id} agentId={agent.id} request={r} onDone={refreshSqlWriteRequests} />
        ))}

        {/* CLAUDE CODE SIGN-IN (/login): the screen read from the pane (lib/pane-login.mjs). Its code is typed by the server. */}
        {(hookState?.status === 'login_required' || loginResult?.ok) && (
          <LoginCard
            login={hookState?.status === 'login_required' ? hookState.login ?? null : null}
            cardId={hookState?.cardId}
            result={loginResult}
            onSubmit={(code) => sendChatMessage('chat:loginCode', { code, cardId: hookState?.cardId })}
            onDismiss={() => setLoginResult(null)}
          />
        )}

        {/* PERMISSION REQUEST — always from hookState */}
        {/* The id-less pane/hook permission card. Defer to the transcript's
            identity-governed AskUserQuestion card when this is the SAME question
            (matched by option text): otherwise an answered question, correctly
            hidden above, redraws here from screen position. See
            paneCardBelongsToTranscriptQuestion. Genuine tool-permission prompts
            ("Allow Edit?") match no transcript question and still render. */}
        {hookState?.status === 'permission_request' &&
          !paneCardBelongsToTranscriptQuestion(messages, hookState) && (
          <div className="flex justify-start">
            <div className="max-w-[85%] min-w-0 overflow-hidden">
              <div className="rounded-2xl px-4 py-3 bg-amber-900/40 border border-amber-600/50 text-amber-200">
                {/* Header: what tool is asking */}
                <div className="flex items-center gap-2 mb-2">
                  <div className="w-2 h-2 rounded-full animate-pulse bg-amber-400" />
                  <span className="text-xs font-medium text-amber-400">
                    {hookState.description || hookState.message || t('Allow {toolName}?', { toolName: hookState.toolName || t('action') })}
                  </span>
                </div>

                {/* Command preview for Bash */}
                {hookState.toolName === 'Bash' && hookState.toolInput?.command && (
                  <div className="text-xs bg-gray-950/50 p-2 rounded font-mono whitespace-pre-wrap break-all max-h-32 overflow-y-auto mb-3">
                    {hookState.toolInput.command}
                  </div>
                )}

                {/* File path for file operations */}
                {hookState.toolName !== 'Bash' && (hookState.toolInput?.file_path || hookState.toolInput?.path) && (
                  <div className="text-xs opacity-80 font-mono bg-gray-950/30 px-2 py-1 rounded mb-3">
                    {hookState.toolInput.file_path || hookState.toolInput.path}
                  </div>
                )}

                {/* Action buttons matching Claude Code terminal options */}
                {hookState.options && hookState.options.length > 0 && (
                  <div className="space-y-1.5">
                    {hookState.options.map((option: any, idx: number) => (
                      <button
                        key={idx}
                        // Every option presses its own key, No included, as in MobileChatView: typed text cannot
                        // refuse, because the send path holds text back while a dialog is on screen (chatPreflight)
                        onClick={() => sendQuickResponse(option.key, hookState.cardId)}
                        disabled={isSending}
                        className={`flex items-center gap-2 w-full text-left px-3 py-2 rounded-lg
                          transition-all disabled:opacity-50 ${
                          option.value === 'no'
                            ? 'bg-gray-800/50 hover:bg-gray-700/50 border border-gray-600/30 hover:border-gray-500/50'
                            : 'bg-amber-800/30 hover:bg-amber-700/40 border border-amber-600/30 hover:border-amber-500/50'
                        }`}
                      >
                        {/* A menu without numbers: the key is not a key to press, the server moves the selector to it */}
                        <span className="text-amber-400 font-bold w-5 text-center">{hookState.answerBy === 'arrows' ? (idx === hookState.selectedIndex ? '❯' : '') : option.key}</span>
                        <span className={`text-sm flex-1 ${option.value === 'no' ? 'text-gray-300' : 'text-amber-200'}`}>
                          {option.label}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Pending messages (sent via Chat but not yet echoed in the transcript) */}
        {pendingMessages.map((pending) => (
          <div key={pending.id} className="flex justify-end">
            <div className="max-w-[85%] min-w-0 overflow-hidden">
              <div className={`rounded-2xl px-4 py-3 text-white border ${
                pending.status === 'failed' || pending.status === 'rejected'
                  ? 'bg-red-900/60 border-red-600/60'
                  : pending.status === 'quarantined'
                    ? 'bg-amber-900/60 border-amber-600/60'
                    : 'bg-blue-600/70 border-blue-500/50'
              }`}>
                <div className="flex items-center gap-2 mb-1">
                  {pending.status === 'quarantined' ? (
                    <Clock className="w-3.5 h-3.5 text-amber-300" />
                  ) : pending.status === 'failed' || pending.status === 'rejected' ? (
                    <AlertCircle className="w-3.5 h-3.5 text-red-300" />
                  ) : pending.status === 'delivered' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  <span className="text-xs opacity-70">
                    {pending.status === 'quarantined' ? t('Held for approval') : pending.status === 'rejected' ? t('Not delivered') : pending.status === 'failed' ? t('Not delivered yet — it may not have reached the agent') : pending.status === 'delivered' ? t('Delivered') : t('Sending...')}
                  </span>
                  <span className="text-xs opacity-50 ml-auto">
                    {formatTimestamp(pending.timestamp)}
                  </span>
                </div>
                <div className="text-sm whitespace-pre-wrap break-words">{pending.text}</div>
                {pending.note && <div className="text-xs opacity-80 mt-1 break-words">{serverText(pending.note)}</div>}
                {(pending.status === 'failed' || pending.status === 'quarantined' || pending.status === 'rejected') && (
                  <div className="flex items-center gap-2 mt-2">
                    {pending.status === 'failed' && (
                      <button
                        onClick={() => retryPendingMessage(pending.id)}
                        className="px-2 py-1 text-xs rounded bg-red-700/60 hover:bg-red-600/60 border border-red-500/50 transition-colors"
                      >
                        {t('Retry')}
                      </button>
                    )}
                    <button
                      onClick={() => dismissPendingMessage(pending.id)}
                      className="px-2 py-1 text-xs rounded bg-gray-800/60 hover:bg-gray-700/60 border border-gray-600/50 transition-colors"
                    >
                      {t('Dismiss')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}

        {/* What the agent is doing now, from the shared status (B038), under the message just sent */}
        <ChatWorkingIndicator working={presence === 'working' && hookState?.status !== 'permission_request'} activity={liveActivity} />

        <div ref={messagesEndRef} />
      </div>

      {/* New-messages pill — shown when messages arrive while scrolled up */}
      {hasUnseenMessages && (
        <div className="relative flex-shrink-0">
          <button
            onClick={() => scrollToBottom()}
            className="absolute -top-12 left-1/2 -translate-x-1/2 z-10 px-3 py-1.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium shadow-lg flex items-center gap-1.5 transition-colors"
          >
            <ChevronDown className="w-3.5 h-3.5" />
            {t('New messages')}
          </button>
        </div>
      )}

      {/* Input Area */}
      <div className="border-t border-gray-700 bg-gray-800 p-4 flex-shrink-0">
        {!isOnline && (
          <div className="mb-3 px-3 py-2 bg-yellow-900/20 border border-yellow-800 rounded-lg text-xs text-yellow-400">
            {t('Agent is offline. Wake the session to send messages.')}
          </div>
        )}
        {isOnline && !chatWsConnected && (
          <div className="mb-3 px-3 py-2 bg-yellow-900/20 border border-yellow-800 rounded-lg text-xs text-yellow-400 flex items-center gap-2">
            <Loader2 className="w-3 h-3 animate-spin" />
            {t('Chat disconnected — reconnecting...')}
          </div>
        )}

        <SlashCommandMenu items={slash.items} index={slash.index} onPick={slash.pick} />
        <div className="flex items-end gap-3">
          <AttachButton onFiles={attach.uploadFiles} busy={attach.isUploading} className="py-3" />
          <textarea
            ref={inputRef}
            data-chat-input
            value={input}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onPaste={attach.onPaste}
            placeholder={isOnline ? t('Message {label}... (Enter to send)', { label: agent.label || agent.name || t('agent') }) : t('Agent is offline')}
            className="flex-1 bg-gray-900 text-gray-200 text-sm rounded-lg px-4 py-3 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 border border-gray-700 disabled:opacity-50"
            rows={1}
            style={{ maxHeight: '160px' }}
            disabled={!isOnline || isSending}
          />
          <button
            onClick={handleSend}
            disabled={!isOnline || isSending || !input.trim()}
            className="px-4 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-lg"
          >
            {isSending ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Send className="w-5 h-5" />
            )}
          </button>
        </div>

        <div className="mt-2 text-xs text-gray-500">
          {t('Enter = Send • Shift+Enter = New Line • Paste an image or use the clip to attach files')}
        </div>
      </div>
    </div>
  )
}
