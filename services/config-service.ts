/**
 * Config Service
 *
 * Pure business logic extracted from miscellaneous config/system routes.
 * No HTTP concepts (Request, Response, NextResponse, headers) leak into this module.
 * API routes become thin wrappers that call these functions.
 *
 * Covers:
 *   GET    /api/config                            -> getSystemConfig
 *   GET    /api/organization                      -> getOrganization
 *   POST   /api/organization                      -> setOrganizationName
 *   GET    /api/subconscious                      -> getSubconsciousStatus
 *   GET    /api/debug/pty                         -> getPtyDebugInfo
 *   GET    /api/docker/info                       -> getDockerInfo
 *   POST   /api/conversations/parse               -> parseConversationFile
 *   GET    /api/conversations/[file]/messages      -> getConversationMessages
 *   GET    /api/export/jobs/[jobId]               -> getExportJobStatus
 *   DELETE /api/export/jobs/[jobId]               -> deleteExportJob
 */

import { isConversationFile } from '@/lib/agent-readable-files'
import os from 'os'
import fs from 'fs'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { discoverAgentDatabases } from '@/lib/agent-startup'
import { agentRegistry } from '@/lib/agent'
import {
  getOrganizationInfo,
  setOrganization,
  isValidOrganizationName,
} from '@/lib/hosts-config'
import type {
  MemoryRunResult,
  MessageCheckResult,
} from '@/types/subconscious'
import { type ServiceResult, missingField, notFound, operationFailed, invalidRequest } from '@/services/service-errors'
import { linesBackward } from '@/lib/jsonl-backward.mjs'
import { escapeForCozo } from '@/lib/cozo-utils'
import { unknownAgentResult } from '@/services/agent-guard'
import { pageLimit } from '@/lib/messageQueue'

const execFileAsync = promisify(execFile)

// -- Config types --

export interface SystemConfig {
  version: string
  /** The public API's version: docs/api/README.md says when it goes up */
  apiVersion: number
  loggingEnabled: boolean
  platform: string
  nodeVersion: string
  port: string
}

// -- Organization types --

export interface OrganizationInfo {
  organization: string | null
  setAt: string | null
  setBy: string | null
  isSet: boolean
}

export interface SetOrganizationParams {
  organization: string
  setBy?: string
}

// -- Subconscious types --

interface StatusFileContent {
  agentId: string
  lastUpdated: number
  isRunning: boolean
  activityState: 'active' | 'idle' | 'disconnected'
  startedAt: number | null
  memoryCheckInterval: number
  messageCheckInterval: number
  lastMemoryRun: number | null
  lastMessageRun: number | null
  lastMemoryResult: MemoryRunResult | null
  lastMessageResult: MessageCheckResult | null
  totalMemoryRuns: number
  totalMessageRuns: number
  cumulativeMessagesIndexed: number
  cumulativeConversationsIndexed: number
  consolidation?: {
    enabled: boolean
    scheduledHour: number
    lastRun: number | null
    nextRun: number | null
    lastResult: unknown | null
    totalRuns: number
  }
}

interface AgentStatus {
  agentId: string
  isRunning: boolean
  initialized: boolean
  hasStatusFile: boolean
  lastUpdated: number | null
  status: {
    lastMemoryRun: number | null
    lastMessageRun: number | null
    lastMemoryResult: MemoryRunResult | null
    lastMessageResult: MessageCheckResult | null
    totalMemoryRuns: number
    totalMessageRuns: number
  } | null
  cumulativeMessagesIndexed: number
  cumulativeConversationsIndexed: number
}

// -- PTY Debug types --

export interface PtyDebugInfo {
  health: 'healthy' | 'warning' | 'critical'
  system: {
    ptyLimit: number
    ptyInUse: number
    usagePercent: number
    topProcesses: { command: string; count: number }[]
  }
  aiMaestro: { activeSessions: number; sessions: any[] }
  timestamp: string
}

// -- Docker types --

export interface DockerInfo {
  available: boolean
  version?: string
  error?: string
}

// -- Conversation types --

export interface ParsedConversation {
  success: boolean
  messages: any[]
  /** More, older messages before this page; ask with cursor = nextCursor */
  hasMore?: boolean
  nextCursor?: string | null
  metadata: {
    sessionId?: string
    cwd?: string
    gitBranch?: string
    claudeVersion?: string
    model?: string
    firstMessageAt?: Date
    lastMessageAt?: Date
    totalMessages: number
    toolsUsed: string[]
  }
}

export interface ConversationMessages {
  success: boolean
  messages: any[]
  hasMore?: boolean
  nextCursor?: string | null
  metadata: {
    totalMessages: number
    source: string
    conversationFile: string
  }
}

// -- Export Job types --

type ExportJobStatus = 'pending' | 'processing' | 'completed' | 'failed'
type ExportType = 'json' | 'markdown' | 'plaintext'

interface ExportJob {
  id: string
  agentId: string
  agentName: string
  sessionId?: string
  type: ExportType
  status: ExportJobStatus
  createdAt: string
  startedAt?: string
  completedAt?: string
  progress: number
  filePath?: string
  errorMessage?: string
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Read subconscious status from file (no agent loading!)
 * Reads static files instead of loading agents into memory.
 */
function readAgentStatusFile(agentId: string): AgentStatus {
  const statusPath = path.join(os.homedir(), '.aimaestro', 'agents', agentId, 'status.json')

  const defaultStatus: AgentStatus = {
    agentId,
    isRunning: false,
    initialized: false,
    hasStatusFile: false,
    lastUpdated: null,
    status: null,
    cumulativeMessagesIndexed: 0,
    cumulativeConversationsIndexed: 0,
  }

  try {
    if (!fs.existsSync(statusPath)) {
      return defaultStatus
    }

    const content = fs.readFileSync(statusPath, 'utf-8')
    const data = JSON.parse(content) as StatusFileContent

    const staleThreshold = 10 * 60 * 1000 // 10 minutes
    const isStale = data.lastUpdated && (Date.now() - data.lastUpdated) > staleThreshold
    const isRunning = data.isRunning && !isStale

    return {
      agentId,
      isRunning,
      initialized: true,
      hasStatusFile: true,
      lastUpdated: data.lastUpdated,
      status: {
        lastMemoryRun: data.lastMemoryRun,
        lastMessageRun: data.lastMessageRun,
        lastMemoryResult: data.lastMemoryResult,
        lastMessageResult: data.lastMessageResult,
        totalMemoryRuns: data.totalMemoryRuns || 0,
        totalMessageRuns: data.totalMessageRuns || 0,
      },
      cumulativeMessagesIndexed: data.cumulativeMessagesIndexed || 0,
      cumulativeConversationsIndexed: data.cumulativeConversationsIndexed || 0,
    }
  } catch (error) {
    console.error(`[Subconscious API] Error reading status for ${agentId}:`, error)
    return defaultStatus
  }
}

// ===========================================================================
// PUBLIC API -- called by API routes
// ===========================================================================

// ---------------------------------------------------------------------------
// GET /api/config
// ---------------------------------------------------------------------------

/**
 * Get system configuration and version info.
 */
export function getSystemConfig(): ServiceResult<SystemConfig> {
  let version = 'unknown'
  try {
    const versionPath = path.join(process.cwd(), 'version.json')
    const versionData = JSON.parse(fs.readFileSync(versionPath, 'utf-8'))
    version = versionData.version || 'unknown'
  } catch (err) {
    console.error('[Config API] Failed to read version.json:', err)
  }

  const globalLoggingEnabled = process.env.ENABLE_LOGGING === 'true'

  return {
    data: {
      version,
      apiVersion: 1,
      loggingEnabled: globalLoggingEnabled,
      platform: os.platform(),
      nodeVersion: process.version,
      port: process.env.PORT || '23000',
    },
    status: 200,
  }
}

// ---------------------------------------------------------------------------
// GET /api/organization
// ---------------------------------------------------------------------------

/**
 * Get the current organization configuration.
 */
export function getOrganization(): ServiceResult<OrganizationInfo> {
  const info = getOrganizationInfo()

  return {
    data: {
      organization: info.organization,
      setAt: info.setAt,
      setBy: info.setBy,
      isSet: info.organization !== null,
    },
    status: 200,
  }
}

// ---------------------------------------------------------------------------
// POST /api/organization
// ---------------------------------------------------------------------------

/**
 * Set the organization name. Can only be done once.
 */
export function setOrganizationName(
  params: SetOrganizationParams
): ServiceResult<{
  success: boolean
  organization?: string | null
  setAt?: string | null
  setBy?: string | null
  error?: string
  currentOrganization?: string | null
  examples?: string[]
}> {
  const { organization, setBy } = params

  if (!organization || typeof organization !== 'string') {
    return {
      data: {
        success: false,
        error: 'Organization name is required',
      },
      status: 400,
    }
  }

  const normalizedName = organization.toLowerCase().trim()

  if (!isValidOrganizationName(normalizedName)) {
    return {
      data: {
        success: false,
        error: 'Invalid organization name. Must be 1-63 lowercase characters (letters, numbers, hyphens). Must start with a letter and cannot start/end with a hyphen.',
        examples: ['acme-corp', 'mycompany', 'team-alpha'],
      },
      status: 400,
    }
  }

  const result = setOrganization(normalizedName, setBy)

  if (!result.success) {
    const currentInfo = getOrganizationInfo()
    if (currentInfo.organization) {
      return {
        data: {
          success: false,
          error: result.error,
          currentOrganization: currentInfo.organization,
        },
        status: 409,
      }
    }

    return {
      data: {
        success: false,
        error: result.error,
      },
      status: 400,
    }
  }

  const newInfo = getOrganizationInfo()
  return {
    data: {
      success: true,
      organization: newInfo.organization,
      setAt: newInfo.setAt,
      setBy: newInfo.setBy,
    },
    status: 200,
  }
}

// ---------------------------------------------------------------------------
// GET /api/subconscious
// ---------------------------------------------------------------------------

/**
 * Get the global subconscious status across all agents.
 * Reads from status FILES instead of loading agents into memory.
 */
export function getSubconsciousStatus(): ServiceResult<any> {
  try {
    const discoveredAgentIds = discoverAgentDatabases()

    if (discoveredAgentIds.length === 0) {
      return {
        data: {
          success: true,
          discoveredAgents: 0,
          activeAgents: 0,
          runningSubconscious: 0,
          isWarmingUp: false,
          totalMemoryRuns: 0,
          totalMessageRuns: 0,
          lastMemoryRun: null,
          lastMessageRun: null,
          lastMemoryResult: null,
          lastMessageResult: null,
          agents: [],
        },
        status: 200,
      }
    }

    const statuses = discoveredAgentIds.map(readAgentStatusFile)

    const activeAgents = statuses.filter(s => s.initialized).length
    const runningSubconscious = statuses.filter(s => s.isRunning).length

    let lastMemoryRun: number | null = null
    let lastMessageRun: number | null = null
    let lastMemoryResult: MemoryRunResult | null = null
    let lastMessageResult: MessageCheckResult | null = null
    let totalMemoryRuns = 0
    let totalMessageRuns = 0
    let cumulativeMessagesIndexed = 0
    let cumulativeConversationsIndexed = 0

    for (const s of statuses) {
      if (s.status) {
        totalMemoryRuns += s.status.totalMemoryRuns || 0
        totalMessageRuns += s.status.totalMessageRuns || 0

        if (s.status.lastMemoryRun && (!lastMemoryRun || s.status.lastMemoryRun > lastMemoryRun)) {
          lastMemoryRun = s.status.lastMemoryRun
          lastMemoryResult = s.status.lastMemoryResult
        }
        if (s.status.lastMessageRun && (!lastMessageRun || s.status.lastMessageRun > lastMessageRun)) {
          lastMessageRun = s.status.lastMessageRun
          lastMessageResult = s.status.lastMessageResult
        }
      }

      cumulativeMessagesIndexed += s.cumulativeMessagesIndexed || 0
      cumulativeConversationsIndexed += s.cumulativeConversationsIndexed || 0
    }

    const isWarmingUp = discoveredAgentIds.length > 0 && runningSubconscious === 0

    return {
      data: {
        success: true,
        discoveredAgents: discoveredAgentIds.length,
        activeAgents,
        runningSubconscious,
        isWarmingUp,
        totalMemoryRuns,
        totalMessageRuns,
        lastMemoryRun,
        lastMessageRun,
        lastMemoryResult,
        lastMessageResult,
        cumulativeMessagesIndexed,
        cumulativeConversationsIndexed,
        agents: statuses.map(s => ({
          agentId: s.agentId,
          hasStatusFile: s.hasStatusFile,
          lastUpdated: s.lastUpdated,
          status: s.isRunning ? {
            isRunning: s.isRunning,
            ...s.status,
            cumulativeMessagesIndexed: s.cumulativeMessagesIndexed,
            cumulativeConversationsIndexed: s.cumulativeConversationsIndexed,
          } : null,
        })),
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Subconscious API] Error:', error)
    return operationFailed('get subconscious status', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/debug/pty
// ---------------------------------------------------------------------------

/**
 * Get PTY usage statistics for monitoring and debugging PTY leaks.
 */
export async function getPtyDebugInfo(): Promise<ServiceResult<PtyDebugInfo>> {
  try {
    // Get session data from server.mjs internal endpoint
    let aiMaestroData = { activeSessions: 0, sessions: [] as any[] }
    try {
      const internalResponse = await fetch(`http://127.0.0.1:${process.env.PORT || '23000'}/api/internal/pty-sessions`, {
        cache: 'no-store',
      })
      if (internalResponse.ok) {
        aiMaestroData = await internalResponse.json()
      }
    } catch {
      // Internal endpoint may not be available during startup
    }

    // Get system PTY info (macOS specific)
    let systemPtyCount = 0
    let ptyLimit = 511 // Default macOS limit
    let ptyProcesses: { command: string; count: number }[] = []

    // argv, no shell. Each step falls back on its own, as `|| echo 511` and `2>/dev/null` did.
    const sysctl = await execFileAsync('sysctl', ['-n', 'kern.tty.ptmx_max'], { timeout: 3000 }).catch(() => ({ stdout: '' }))
    ptyLimit = parseInt(sysctl.stdout.trim()) || 511

    let ttys: string[] = []
    try {
      ttys = fs.readdirSync('/dev').filter(name => name.startsWith('ttys')).map(name => `/dev/${name}`)
    } catch {
      // No /dev listing: not a macOS-style host
    }
    systemPtyCount = ttys.length

    if (ttys.length > 0) {
      // lsof exits 1 when some of the ttys are not open; its stdout is still the answer.
      const lsofOutput = await execFileAsync('lsof', ttys, { timeout: 5000, maxBuffer: 8 * 1024 * 1024 })
        .then(r => r.stdout, (err: { stdout?: string }) => err?.stdout || '')
      const counts = new Map<string, number>()
      for (const line of lsofOutput.split('\n').slice(1)) { // slice(1): the COMMAND header row
        const command = line.trim().split(/\s+/)[0]
        if (command) counts.set(command, (counts.get(command) || 0) + 1)
      }
      ptyProcesses = [...counts].map(([command, count]) => ({ command, count })).sort((a, b) => b.count - a.count).slice(0, 10)
    }

    const usagePercent = (systemPtyCount / ptyLimit) * 100
    let health: 'healthy' | 'warning' | 'critical' = 'healthy'
    if (usagePercent > 80) health = 'critical'
    else if (usagePercent > 60) health = 'warning'

    return {
      data: {
        health,
        system: {
          ptyLimit,
          ptyInUse: systemPtyCount,
          usagePercent: Math.round(usagePercent * 10) / 10,
          topProcesses: ptyProcesses,
        },
        aiMaestro: aiMaestroData,
        timestamp: new Date().toISOString(),
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Debug PTY] Error:', error)
    return operationFailed('get PTY debug info', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/docker/info
// ---------------------------------------------------------------------------

const DOCKER_INFO_TTL_MS = 5000
let dockerInfoCache: { at: number; result: ServiceResult<DockerInfo> } | null = null
let dockerInfoProbe: Promise<ServiceResult<DockerInfo>> | null = null

/**
 * Check if Docker is available on this host.
 */
export async function getDockerInfo(): Promise<ServiceResult<DockerInfo>> {
  if (dockerInfoCache && Date.now() - dockerInfoCache.at < DOCKER_INFO_TTL_MS) return dockerInfoCache.result
  // Concurrent callers share one `docker version` instead of each spawning one.
  dockerInfoProbe ??= probeDockerInfo()
    .then((result) => { dockerInfoCache = { at: Date.now(), result }; return result })
    .finally(() => { dockerInfoProbe = null })
  return dockerInfoProbe
}

async function probeDockerInfo(): Promise<ServiceResult<DockerInfo>> {
  try {
    const { stdout } = await execFileAsync('docker', ['version', '--format', '{{.Server.Version}}'], {
      timeout: 5000,
    })
    const version = stdout.trim()
    return {
      data: { available: true, version },
      status: 200,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Docker not available'
    return {
      data: { available: false, error: message },
      status: 200,
    }
  }
}

// ---------------------------------------------------------------------------
// POST /api/conversations/parse
// ---------------------------------------------------------------------------

/** Entries in one page of a parsed conversation when the caller names no limit */
export const CONVERSATION_PAGE_SIZE = 100
/** The most entries one page returns (limit 0 still returns the whole conversation) */
export const CONVERSATION_PAGE_MAX = 1000

/** One transcript line as the conversation viewer shows it: thinking blocks first, then the line itself. */
function conversationLineMessages(message: any): any[] {
  const out: any[] = []
  // Extract thinking blocks from assistant messages
  if (message.type === 'assistant' && Array.isArray(message.message?.content)) {
    for (const block of message.message.content) {
      if (block.type === 'thinking' && block.thinking) {
        out.push({
          type: 'thinking',
          thinking: block.thinking,
          signature: block.signature,
          timestamp: message.timestamp,
          uuid: message.uuid,
          sessionId: message.sessionId,
        })
      }
    }
  }

  // Detect skill expansion messages
  if (message.type === 'user' && message.message?.content) {
    const content = typeof message.message.content === 'string'
      ? message.message.content
      : Array.isArray(message.message.content)
        ? message.message.content.find((b: any) => b.type === 'text')?.text || ''
        : ''

    if (
      content.includes('Base directory for this skill:') ||
      content.includes('<skill>') ||
      content.match(/^#\s+\w+/m)
    ) {
      message.isSkill = true
      message.originalType = message.type
      message.type = 'skill'
    }
  }
  out.push(message)
  return out
}

/** Metadata of the lines read, oldest first (the first value found wins, as in a whole-file read). */
function conversationMetadata(lines: any[], totalMessages: number): ParsedConversation['metadata'] {
  const metadata: ParsedConversation['metadata'] = { totalMessages, toolsUsed: [] }
  const tools = new Set<string>()
  for (const message of lines) {
    if (!metadata.sessionId && message.sessionId) metadata.sessionId = message.sessionId
    if (!metadata.cwd && message.cwd) metadata.cwd = message.cwd
    if (!metadata.gitBranch && message.gitBranch) metadata.gitBranch = message.gitBranch
    if (!metadata.claudeVersion && message.version) metadata.claudeVersion = message.version
    if (!metadata.model && message.message?.model) metadata.model = message.message.model
    if (message.timestamp) {
      const ts = new Date(message.timestamp)
      if (!metadata.firstMessageAt || ts < metadata.firstMessageAt) metadata.firstMessageAt = ts
      if (!metadata.lastMessageAt || ts > metadata.lastMessageAt) metadata.lastMessageAt = ts
    }
    if (message.type === 'tool_use' && message.toolName) tools.add(message.toolName)
  }
  metadata.toolsUsed = Array.from(tools)
  return metadata
}

/**
 * Parse a JSONL conversation file: the newest page of messages, read from the end of the file, so a
 * transcript of hundreds of MB is never loaded for one page. `limit` counts messages (default
 * CONVERSATION_PAGE_SIZE, 0 = the whole conversation); `cursor` is the previous page's nextCursor,
 * the byte offset where that page began. Metadata describes the lines of this page.
 */
export async function parseConversationFile(
  conversationFile: string,
  options: { limit?: unknown; cursor?: unknown } = {}
): Promise<ServiceResult<ParsedConversation>> {
  if (!conversationFile) {
    console.error('[Parse Conversation] Missing conversationFile parameter')
    return missingField('conversationFile')
  }

  if (!isConversationFile(conversationFile)) {
    console.error('[Parse Conversation] Not a conversation file, or not found:', conversationFile)
    return notFound('Conversation file', conversationFile)
  }

  const limit = pageLimit(options.limit, CONVERSATION_PAGE_SIZE, CONVERSATION_PAGE_MAX)
  let end: number | undefined
  if (options.cursor !== undefined && options.cursor !== null && options.cursor !== '') {
    if (!/^\d+$/.test(String(options.cursor))) return invalidRequest('cursor must be a nextCursor from a previous page')
    end = Number(options.cursor)
  }

  try {
    const pageLines: any[][] = [] // newest line first
    const raws: any[] = []
    let count = 0
    let pageStart = 0
    let reachedLimit = false
    for await (const { line, start } of linesBackward(conversationFile, { end })) {
      if (!line.trim()) continue
      let message: any
      try {
        message = JSON.parse(line)
      } catch (parseErr) {
        console.error('[Parse Conversation] Failed to parse line:', parseErr)
        console.error('[Parse Conversation] Problematic line:', line.substring(0, 200))
        continue
      }
      raws.push(message)
      const msgs = conversationLineMessages(message)
      pageLines.push(msgs)
      count += msgs.length
      pageStart = start
      if (limit > 0 && count >= limit) { reachedLimit = true; break }
    }

    const messages = pageLines.reverse().flat()
    const hasMore = reachedLimit && pageStart > 0
    return {
      data: {
        success: true,
        messages,
        metadata: conversationMetadata(raws.reverse(), messages.length),
        hasMore,
        nextCursor: hasMore ? String(pageStart) : null,
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Parse Conversation] Error:', error)
    return operationFailed('parse conversation file', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/conversations/[file]/messages
// ---------------------------------------------------------------------------

/**
 * Get messages for a conversation from the RAG database (fast, cached).
 */
export async function getConversationMessages(
  encodedFile: string,
  agentId: string,
  options: { limit?: string | null; cursor?: string | null } = {}
): Promise<ServiceResult<ConversationMessages | { error: string; fallback_to_parse: boolean; conversation_file: string }>> {
  if (!agentId) {
    return missingField('agentId')
  }

  try {
    const conversationFile = decodeURIComponent(encodedFile)

    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent

    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    // Newest page first, like /api/conversations/parse: limit (default CONVERSATION_PAGE_SIZE, 0 = all),
    // cursor = the previous page's nextCursor ("<ts>:<msg_id>" of its oldest message)
    const limit = pageLimit(options.limit, CONVERSATION_PAGE_SIZE, CONVERSATION_PAGE_MAX)
    let older = ''
    if (options.cursor) {
      const at = options.cursor.indexOf(':')
      const cts = Number(options.cursor.slice(0, at))
      if (at < 1 || at === options.cursor.length - 1 || !Number.isInteger(cts)) return invalidRequest('cursor must be a nextCursor from a previous page')
      older = `, ts < ${cts} || (ts == ${cts} && msg_id < ${escapeForCozo(options.cursor.slice(at + 1))})`
    }
    const result = await agentDb.run(`
      ?[msg_id, conversation_file, role, ts, text] :=
        *messages{msg_id, conversation_file, role, ts, text},
        conversation_file = ${escapeForCozo(conversationFile)}${older}

      :order -ts, -msg_id
      ${limit > 0 ? `:limit ${limit + 1}` : ''}
    `)

    const hasMore = limit > 0 && (result.rows?.length || 0) > limit
    const rows: any[][] = (hasMore ? result.rows.slice(0, limit) : result.rows || []).reverse()

    if (rows.length === 0 && !options.cursor) {
      return {
        data: {
          error: 'No messages found in RAG database. Conversation may not be indexed yet.',
          fallback_to_parse: true,
          conversation_file: conversationFile,
        } as any,
        status: 404,
      }
    }

    const messages = rows.map((row: any[]) => ({
      msg_id: row[0],
      conversation_file: row[1],
      type: row[2],
      timestamp: new Date(row[3]).toISOString(),
      message: {
        content: row[4],
      },
    }))

    return {
      data: {
        success: true,
        messages,
        hasMore,
        nextCursor: hasMore ? `${rows[0][3]}:${rows[0][0]}` : null,
        metadata: {
          totalMessages: messages.length,
          source: 'rag_database',
          conversationFile,
        },
      },
      status: 200,
    }
  } catch (error) {
    console.error('[Messages API] Error:', error)
    return operationFailed('get conversation messages', (error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// GET /api/export/jobs/[jobId]
// ---------------------------------------------------------------------------

/**
 * Get status of a specific export job.
 */
export function getExportJobStatus(jobId: string): ServiceResult<{
  success: boolean
  job: ExportJob
  message: string
}> {
  if (!jobId || typeof jobId !== 'string') {
    return missingField('jobId')
  }

  console.log(`[Export Jobs API] Get status: Job=${jobId}`)

  // TODO: Load export job from database or file system
  const exportJob: ExportJob = {
    id: jobId,
    agentId: 'unknown',
    agentName: 'Unknown Agent',
    sessionId: undefined,
    type: 'json',
    status: 'pending',
    createdAt: new Date().toISOString(),
    progress: 0,
    filePath: undefined,
    errorMessage: undefined,
  }

  return {
    data: {
      success: true,
      job: exportJob,
      message: 'Export job status retrieved (placeholder - Phase 5 implementation pending)',
    },
    status: 200,
  }
}

// ---------------------------------------------------------------------------
// DELETE /api/export/jobs/[jobId]
// ---------------------------------------------------------------------------

/**
 * Cancel or delete an export job.
 */
export function deleteExportJob(jobId: string): ServiceResult<{
  success: boolean
  message: string
}> {
  if (!jobId || typeof jobId !== 'string') {
    return missingField('jobId')
  }

  console.log(`[Export Jobs API] Delete job: Job=${jobId}`)

  // TODO: Delete export job from database or file system
  return {
    data: {
      success: true,
      message: 'Export job deleted (placeholder - Phase 5 implementation pending)',
    },
    status: 200,
  }
}
