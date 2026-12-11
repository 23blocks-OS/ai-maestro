/**
 * Shared utilities for ChatView and MobileChatView
 * - Tool burst grouping (collapsing consecutive tool-only messages)
 * - Tool preview text generation
 * - Path shortening
 */

import { getT } from '@/lib/i18n/languages'
// ── Types ─────────────────────────────────────────────────────────

interface ContentBlock {
  type: string
  text?: string
  name?: string
  input?: any
  id?: string
  [key: string]: any
}

interface Message {
  type: string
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
  operation?: 'enqueue' | 'dequeue'
  content?: string
  /** system_notice (B024): what kind of system text, and the text */
  kind?: string
  text?: string
  /** device_message (F098): the device's name, and whether the words were said or typed */
  device?: string
  source?: string | null
}

export interface ToolBurst {
  _isBurst: true
  messages: Message[]
  tools: { name: string; count: number }[]
  totalCount: number
  startTimestamp?: string
  endTimestamp?: string
}

export type GroupedItem = Message | ToolBurst

// ── Helpers ───────────────────────────────────────────────────────

/** Shorten a file path to last 3 segments */
export function shortenPath(p: string): string {
  const parts = p.split('/')
  if (parts.length <= 3) return p
  return '.../' + parts.slice(-3).join('/')
}

/** Get tools from a message's content blocks */
function getToolsFromContent(message: Message): ContentBlock[] {
  const content = message.message?.content
  if (!Array.isArray(content)) return []
  return content.filter(block => block.type === 'tool_use')
}

/** Get text content from a message */
function getTextContent(message: Message): string {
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

/** Returns true if the message is an assistant message with tools but no text content.
 *  AskUserQuestion messages are excluded — they need interactive rendering. */
export function isToolOnlyMessage(msg: Message): boolean {
  if (msg.type !== 'assistant') return false
  const tools = getToolsFromContent(msg)
  if (tools.length === 0) return false
  if (tools.some(t => t.name === 'AskUserQuestion')) return false
  const text = getTextContent(msg)
  return !text
}

// ── Tool Preview (Desktop — from ContentBlock) ────────────────────

/** Get a one-line contextual preview for a tool (desktop ChatView) */
export function getToolPreview(tool: ContentBlock): string {
  const input = tool.input
  if (!input) return ''
  const name = tool.name || ''

  switch (name) {
    case 'Bash':
      return (input.command || '').slice(0, 80) + ((input.command?.length || 0) > 80 ? '...' : '')
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return input.file_path ? shortenPath(input.file_path) : ''
    case 'Glob':
      return input.pattern || ''
    case 'Grep':
      return `/${input.pattern || ''}/${input.path ? ' ' + shortenPath(input.path) : ''}`
    case 'Task':
      return (input.description || '').slice(0, 80)
    case 'WebSearch':
      return input.query || ''
    case 'WebFetch':
      return input.url || ''
    default: {
      const keys = Object.keys(input)
      if (keys.length === 0) return ''
      const k = keys[0]
      const v = typeof input[k] === 'string' ? input[k] : JSON.stringify(input[k])
      const preview = `${k}: ${v}`
      return preview.slice(0, 80) + (preview.length > 80 ? '...' : '')
    }
  }
}

// ── Tool Preview (Mobile — from name + input) ─────────────────────

/** Get a tool-specific preview string (mobile MobileChatView) */
export function getToolPreviewText(name: string, input: any): string {
  if (!input) return ''
  switch (name) {
    case 'Bash':
      return (input.command || '').slice(0, 60) + ((input.command?.length || 0) > 60 ? '...' : '')
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit':
      return input.file_path ? shortenPath(input.file_path) : ''
    case 'Glob':
      return input.pattern || ''
    case 'Grep':
      return `/${input.pattern || ''}/${input.path ? ' ' + shortenPath(input.path) : ''}`
    case 'Task':
      return (input.description || '').slice(0, 60)
    case 'WebSearch':
      return input.query || ''
    case 'WebFetch':
      return input.url || ''
    default: {
      const keys = Object.keys(input)
      if (keys.length === 0) return ''
      const k = keys[0]
      const v = typeof input[k] === 'string' ? input[k] : JSON.stringify(input[k])
      const preview = `${k}: ${v}`
      return preview.slice(0, 60) + (preview.length > 60 ? '...' : '')
    }
  }
}

// ── Message Grouping ──────────────────────────────────────────────

/**
 * Group consecutive tool-only assistant messages into ToolBurst objects.
 *
 * Rules:
 * - Only tool-only assistant messages are candidates (has tools, no text)
 * - Streaks of 3+ consecutive tool-only messages become a ToolBurst
 * - Streaks of 1-2 pass through unchanged (not worth grouping)
 * - In 'assisted' mode, tool-only messages are filtered out entirely
 * - Non-assistant messages pass through unchanged
 */
const norm = (t: string) => t.replace(/\s+/g, ' ').trim()

/** The text of a user message, a queued entry or a system note, for matching one against another. */
function plainText(m: Message): string {
  if (m.type === 'system_notice' || m.type === 'device_message' || m.type === 'speaking_message') return m.text || ''
  if (m.type === 'queue-operation') return m.content || ''
  const c = m.message?.content
  if (typeof c === 'string') return c
  return Array.isArray(c) ? c.filter(b => b.type === 'text' && b.text).map(b => b.text).join('\n\n') : ''
}

/**
 * What the chat draws (B024, B027):
 * - a "Queued" entry only until its text is delivered (a later user line, or the system note it became);
 *   Claude Code writes the enqueue and the delivery as separate lines, often in separate updates;
 * - system notes (skills, Stop hook feedback, message notices) only when `showSystemNotes` (X-Ray).
 */
export function visibleMessages<T extends Message>(messages: T[], showSystemNotes: boolean): T[] {
  const delivered = new Set<string>()
  const out: T[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.type === 'user' || m.type === 'system_notice') delivered.add(norm(plainText(m)))
    if (m.type === 'queue-operation' && m.operation === 'enqueue' && delivered.has(norm(plainText(m)))) continue
    if (m.type === 'system_notice' && !showSystemNotes) continue
    out.push(m)
  }
  return out.reverse()
}

export function groupMessages(messages: Message[], chatMode: 'power' | 'assisted', showSystemNotes = chatMode === 'power'): GroupedItem[] {
  messages = visibleMessages(messages, showSystemNotes)
  if (chatMode === 'assisted') {
    // Assisted mode: filter out tool-only messages entirely (existing behavior)
    return messages.filter(msg => !isToolOnlyMessage(msg))
  }

  const result: GroupedItem[] = []
  let streak: Message[] = []

  const flushStreak = () => {
    if (streak.length === 0) return

    if (streak.length >= 3) {
      // Build tool summary
      const toolCounts = new Map<string, number>()
      for (const msg of streak) {
        const tools = getToolsFromContent(msg)
        for (const tool of tools) {
          const name = tool.name || 'Unknown'
          toolCounts.set(name, (toolCounts.get(name) || 0) + 1)
        }
      }

      const tools = Array.from(toolCounts.entries())
        .sort((a, b) => b[1] - a[1]) // Most frequent first
        .map(([name, count]) => ({ name, count }))

      const totalCount = tools.reduce((sum, t) => sum + t.count, 0)

      const burst: ToolBurst = {
        _isBurst: true,
        messages: [...streak],
        tools,
        totalCount,
        startTimestamp: streak[0].timestamp,
        endTimestamp: streak[streak.length - 1].timestamp,
      }
      result.push(burst)
    } else {
      // 1-2 tool-only messages: pass through individually
      for (const msg of streak) {
        result.push(msg)
      }
    }
    streak = []
  }

  for (const msg of messages) {
    if (isToolOnlyMessage(msg)) {
      streak.push(msg)
    } else {
      flushStreak()
      result.push(msg)
    }
  }

  // Flush any remaining streak
  flushStreak()

  return result
}

/** A line in the message list: a day, WhatsApp style, or the mark above a message found by search. */
export interface ChatDivider {
  _isDivider: true
  key: string
  label: string
  found?: boolean
}

const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

export function dayLabel(timestamp: string, now = new Date()): string {
  const t = getT()
  const date = new Date(timestamp)
  const days = Math.round((dayStart(now) - dayStart(date)) / 86400000)
  if (days === 0) return t('Today')
  if (days === 1) return t('Yesterday')
  if (days > 1 && days < 7) return date.toLocaleDateString(t.locale(), { weekday: 'long' })
  return date.toLocaleDateString(t.locale(), { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

export function messageTime(timestamp?: string): string {
  return timestamp ? new Date(timestamp).toLocaleTimeString(getT().locale(), { hour: 'numeric', minute: '2-digit' }) : ''
}

/** A key that finds a message again after search: the uuid, or its time when the program writes none. */
export const foundKey = (m: { uuid?: string; timestamp?: string }) => m.uuid || m.timestamp || ''

/** The list with a divider where the day changes, and above the message search jumped to. */
export function withDividers<T extends object>(items: T[], foundMessage: string | null = null, now = new Date()): (T | ChatDivider)[] {
  const out: (T | ChatDivider)[] = []
  let day: number | null = null
  for (const item of items) {
    const m = item as { timestamp?: string; startTimestamp?: string; uuid?: string }
    const timestamp = m.timestamp || m.startTimestamp
    const date = timestamp ? new Date(timestamp) : null
    if (date && !isNaN(date.getTime()) && dayStart(date) !== day) {
      day = dayStart(date)
      out.push({ _isDivider: true, key: `day-${day}`, label: dayLabel(timestamp!, now) })
    }
    if (foundMessage && foundKey(m) === foundMessage) out.push({ _isDivider: true, key: 'found', label: 'Found', found: true })
    out.push(item)
  }
  return out
}

