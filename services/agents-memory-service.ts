/**
 * Agents Memory Service
 *
 * Pure business logic extracted from app/api/agents/[id]/memory/** routes.
 * No HTTP concepts (Request, Response, NextResponse, headers) leak into this module.
 * API routes become thin wrappers that call these functions.
 *
 * Covers:
 *   GET    /api/agents/:id/memory                  -> getMemory
 *   POST   /api/agents/:id/memory                  -> initializeMemory
 *   GET    /api/agents/:id/memory/consolidate       -> getConsolidationStatus
 *   POST   /api/agents/:id/memory/consolidate       -> triggerConsolidation
 *   PATCH  /api/agents/:id/memory/consolidate       -> manageConsolidation
 *   GET    /api/agents/:id/memory/long-term         -> queryLongTermMemories
 *   DELETE /api/agents/:id/memory/long-term         -> deleteLongTermMemory
 *   PATCH  /api/agents/:id/memory/long-term         -> updateLongTermMemory
 *   GET    /api/agents/:id/search                   -> searchConversations
 *   POST   /api/agents/:id/search                   -> ingestConversations
 *   POST   /api/agents/:id/index-delta              -> runDeltaIndex
 *   GET    /api/agents/:id/tracking                 -> getTracking
 *   POST   /api/agents/:id/tracking                 -> initializeTracking
 *   GET    /api/agents/:id/metrics                  -> getMetrics
 *   PATCH  /api/agents/:id/metrics                  -> updateMetrics
 */

import { isConversationFile } from '@/lib/agent-readable-files'
import * as fs from 'fs'
import * as path from 'path'
import os from 'os'
import { readJsonlLines, summarizeJsonl } from '@/lib/jsonl'
import { agentRegistry } from '@/lib/agent'
import { AgentDatabase } from '@/lib/cozo-db'
import {
  initializeSimpleSchema,
  recordSession,
  recordProject,
  recordConversation,
  getSessions,
  getProjects,
  getConversations
} from '@/lib/cozo-schema-simple'
import { initializeRagSchema } from '@/lib/cozo-schema-rag'
import { getAgent as getRegistryAgent, getAgentBySession, updateAgentMetrics, incrementAgentMetric, getAgent as getAgentFromFileRegistry } from '@/lib/agent-registry'
import { getSelfHost } from '@/lib/hosts-config'
import { hybridSearch, semanticSearch, searchByTerm, searchBySymbol } from '@/lib/rag/search'
import { runIndexDelta } from '@/lib/index-delta'
import { writeBacklog } from '@/lib/memory/backlog'
import {
  initializeTrackingSchema,
  upsertAgent,
  createSession as createTrackingSession,
  upsertProject,
  createClaudeSession,
  getAgentFullContext,
  getAgentWorkHistory,
  getTrackedProjects,
  hasTrackingSchema
} from '@/lib/cozo-schema'
import { consolidateMemories, promoteMemories, pruneShortTermMemory } from '@/lib/memory/consolidate'
import type { PreparedConversation, ConversationMessage } from '@/lib/memory/types'
import {
  searchMemories,
  getStats,
  getRecentMemories,
  countMemories,
  getMostReinforcedMemories,
  buildMemoryContext,
  getMemoryById
} from '@/lib/memory/search'
import type { MemoryCategory } from '@/lib/cozo-schema-memory'
import { getConsolidatedOffsets, searchMemoriesByEmbedding } from '@/lib/cozo-schema-memory'
import { withCards, entityGraph, aboutEntity, entitiesMentionedIn } from '@/lib/memory/cards'
import { entityNeighbourhood, describeRelation } from '@/lib/memory/relations'
import { isGenericEntity } from '@/lib/memory/summarizer'
import { escapeForCozo } from '@/lib/cozo-utils'
import { embedTexts } from '@/lib/rag/embeddings'
import { parseConversationLine } from '@/lib/rag/ingest'
import { claudeProjectFolders } from '@/lib/claude-projects'
import type { UpdateAgentMetricsRequest } from '@/types/agent'
import { type ServiceResult, missingField, notFound, invalidField, invalidRequest, accessDenied, operationFailed } from '@/services/service-errors'
import { unknownAgentResult } from '@/services/agent-guard'

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Trigger delta indexing in the background (non-blocking)
 */
async function triggerBackgroundDeltaIndexing(agentId: string): Promise<void> {
  console.log(`[Memory Service] Triggering background delta indexing for agent ${agentId}`)

  try {
    const selfHost = getSelfHost()
    const response = await fetch(`${selfHost.url}/api/agents/${agentId}/index-delta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    })

    if (!response.ok) {
      console.error(`[Memory Service] Delta indexing returned status ${response.status}`)
      return
    }

    const result = await response.json()
    if (response.status === 202) {
      console.log('[Memory Service] Delta indexing is still running in the background')
    } else if (result.success && result.total_messages_processed > 0) {
      console.log(`[Memory Service] Delta indexed ${result.total_messages_processed} messages`)
    } else {
      console.log(`[Memory Service] No new messages to index`)
    }
  } catch (error) {
    console.error('[Memory Service] Failed to trigger delta indexing:', error)
  }
}

/**
 * Parse a transcript into the user/assistant text messages consolidation reads. Claude Code
 * (`~/.claude/projects`) and GitHub Copilot CLI (`~/.copilot/session-state`, mapped through the
 * Copilot reader) go through the same code from here on. Streamed, so a large transcript is
 * never held as one string.
 */
export async function messagesFromTranscript(jsonlFile: string): Promise<ConversationMessage[]> {
  const messages: ConversationMessage[] = []
  for await (const line of readJsonlLines(jsonlFile)) {
    try {
      for (const parsed of parseConversationLine(line) as any[]) {
        if (!parsed.type || !['user', 'assistant'].includes(parsed.type)) continue
        let content = ''
        if (parsed.message?.content) {
          if (typeof parsed.message.content === 'string') {
            content = parsed.message.content
          } else if (Array.isArray(parsed.message.content)) {
            content = parsed.message.content
              .filter((block: { type: string }) => block.type === 'text')
              .map((block: { text: string }) => block.text || '')
              .join('\n')
          }
        }
        if (!content.trim()) continue
        messages.push({
          role: parsed.type as 'user' | 'assistant',
          content: content.trim(),
          timestamp: parsed.timestamp ? new Date(parsed.timestamp).getTime() : undefined,
          tool_use: parsed.type === 'assistant' && parsed.message?.content?.some?.(
            (block: { type: string }) => block.type === 'tool_use'
          )
        })
      }
    } catch {
      // Skip malformed lines
    }
  }
  return messages
}

/**
 * A conversation rebuilt from the agent's own message index, for transcripts
 * Claude Code has deleted (cleanupPeriodDays, 30 by default). The index keeps
 * the full text of every message; it also has duplicate rows (random ids made
 * re-indexing insert twice), so identical consecutive messages are dropped.
 */
async function messagesFromIndex(agentDb: AgentDatabase, conversationFile: string): Promise<ConversationMessage[]> {
  const result = await agentDb.run(`
    ?[ts, role, text] := *messages{conversation_file, ts, role, text},
      conversation_file = ${escapeForCozo(conversationFile)}
    :order ts
  `)
  const messages: ConversationMessage[] = []
  for (const [ts, role, text] of result.rows as [number, string, string][]) {
    if (role !== 'user' && role !== 'assistant') continue
    const content = (text || '').trim()
    if (!content) continue
    const last = messages[messages.length - 1]
    if (last && last.role === role && last.content === content) continue
    messages.push({ role, content, timestamp: ts || undefined })
  }
  return messages
}

/** Progress for an index-rebuilt conversation is kept apart: its message count differs from the transcript's. */
const INDEX_OFFSET_SUFFIX = '#index'

/**
 * Conversations with messages not yet consolidated, newest first.
 *
 * Reads the transcript when it is still on disk, otherwise rebuilds the
 * conversation from the agent's message index. Before this, consolidation read
 * only transcripts: an agent with ten months of work (IaC: 422 conversations,
 * 47k indexed messages) had one surviving transcript, and so 8 memories.
 */
async function prepareConversations(
  agentDb: AgentDatabase,
  limit: number = 50
): Promise<PreparedConversation[]> {
  const offsets = await getConsolidatedOffsets(agentDb)

  // Every conversation the agent knows about, with its last activity
  const known = new Map<string, { projectPath?: string; lastAt: number }>()
  const convRows = await agentDb.run(`
    ?[jsonl_file, project_path, last_message_at] := *conversations{jsonl_file, project_path, last_message_at}
  `).catch(() => ({ rows: [] as unknown[][] }))
  for (const [file, projectPath, lastAt] of convRows.rows as [string, string, number | null][]) {
    known.set(file, { projectPath, lastAt: lastAt || 0 })
  }
  const indexed = await agentDb.run(`
    ?[conversation_file, max(ts)] := *messages{conversation_file, ts}
  `).catch(() => ({ rows: [] as unknown[][] }))
  for (const [file, lastTs] of indexed.rows as [string, number][]) {
    const entry = known.get(file)
    known.set(file, { projectPath: entry?.projectPath, lastAt: Math.max(entry?.lastAt || 0, lastTs || 0) })
  }

  const ordered = [...known.entries()].sort((a, b) => b[1].lastAt - a[1].lastAt)
  const prepared: PreparedConversation[] = []
  for (const [file, meta] of ordered) {
    if (prepared.length >= limit) break
    try {
      const onDisk = fs.existsSync(file)
      const offsetKey = onDisk ? file : `${file}${INDEX_OFFSET_SUFFIX}`
      const consolidatedOffset = offsets.get(offsetKey) || 0
      const messages = onDisk ? await messagesFromTranscript(file) : await messagesFromIndex(agentDb, file)
      // Only conversations with messages past the last consolidation count toward the limit
      if (messages.length > consolidatedOffset) {
        prepared.push({
          consolidated_offset: consolidatedOffset,
          offset_key: offsetKey,
          file_path: file,
          project_path: meta.projectPath,
          messages,
          message_count: messages.length,
          last_message_at: meta.lastAt || undefined,
        })
      }
    } catch (err) {
      console.error(`[Memory Service] Error preparing ${file}:`, err)
    }
  }
  return prepared
}

// ===========================================================================
// PUBLIC API — Memory (GET/POST /api/agents/:id/memory)
// ===========================================================================

export async function getMemory(agentId: string): Promise<ServiceResult<any>> {
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    const sessions = await getSessions(agentDb, agentId)
    const projects = await getProjects(agentDb)

    const projectsWithConversations = []
    for (const project of (projects.rows || [])) {
      const projectPath = project[0]
      const conversations = await getConversations(agentDb, projectPath)
      projectsWithConversations.push({
        project: project,
        conversations: conversations.rows || []
      })
    }

    return {
      data: {
        success: true,
        agent_id: agentId,
        sessions: sessions.rows || [],
        projects: projectsWithConversations
      },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] getMemory Error:', error)
    return operationFailed('get memory', (error as Error).message)
  }
}

export async function initializeMemory(
  agentId: string,
  body: { populateFromSessions?: boolean; force?: boolean }
): Promise<ServiceResult<any>> {
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    await initializeSimpleSchema(agentDb)
    await initializeRagSchema(agentDb)

    if (body.populateFromSessions) {
      if (!body.force) {
        const existingProjects = await getProjects(agentDb)
        if (existingProjects.rows && existingProjects.rows.length > 0) {
          console.log(`[Memory Service] Database already populated with ${existingProjects.rows.length} projects. Skipping.`)
          return {
            data: {
              success: true,
              agent_id: agentId,
              message: 'Memory schema initialized (already populated)',
              skipped_population: true
            },
            status: 200
          }
        }
      } else {
        console.log(`[Memory Service] Force flag set - re-populating database`)
      }

      console.log('[Memory Service] Populating from tmux sessions and historical conversations...')

      const selfHost = getSelfHost()
      // Local only: this host's tmux sessions, without the cross-host fan-out.
      const sessionsResponse = await fetch(`${selfHost.url}/api/sessions?local=true`, { signal: AbortSignal.timeout(10_000) })
      const sessionsData = await sessionsResponse.json()

      const agentSessionIds = new Set<string>()
      const projectPaths = new Set<string>()

      const registryAgent = getRegistryAgent(agentId) || getAgentBySession(agentId)
      if (registryAgent) {
        const sessionWd = registryAgent.workingDirectory ||
                          registryAgent.sessions?.[0]?.workingDirectory
        const preferenceWd = registryAgent.preferences?.defaultWorkingDirectory
        if (sessionWd) {
          projectPaths.add(sessionWd)
        }
        if (preferenceWd && preferenceWd !== sessionWd) {
          projectPaths.add(preferenceWd)
        }
      }

      for (const session of sessionsData.sessions || []) {
        if (session.agentId === agentId) {
          agentSessionIds.add(session.id)

          await recordSession(agentDb, {
            session_id: session.id,
            session_name: session.name,
            agent_id: agentId,
            working_directory: session.workingDirectory,
            started_at: new Date(session.createdAt).getTime(),
            status: session.status
          })

          if (session.workingDirectory) {
            projectPaths.add(session.workingDirectory)
          }
        }
      }

      const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects')

      if (fs.existsSync(claudeProjectsDir)) {
        const findJsonlFiles = (dir: string): string[] => {
          const files: string[] = []
          try {
            const items = fs.readdirSync(dir)
            for (const item of items) {
              const itemPath = path.join(dir, item)
              try {
                const stats = fs.statSync(itemPath)
                if (stats.isDirectory()) {
                  files.push(...findJsonlFiles(itemPath))
                } else if (item.endsWith('.jsonl')) {
                  files.push(itemPath)
                }
              } catch {
                // Skip
              }
            }
          } catch (err) {
            console.error(`[Memory Service] Error reading directory ${dir}:`, err)
          }
          return files
        }

        // Scan only this agent's own transcript folders. Walking every
        // transcript on the machine, once per agent, froze the server for
        // minutes on hosts with gigabytes of Claude Code history. Claude Code
        // files a transcript under its encoded cwd, and a transcript matches
        // an agent by cwd (session ids here are tmux ids, never transcript
        // ids), so nothing outside these folders could have matched.
        const allJsonlFiles = claudeProjectFolders(claudeProjectsDir, projectPaths).flatMap(findJsonlFiles)

        for (const jsonlPath of allJsonlFiles) {
          try {
            const { head, tail, messageCount } = await summarizeJsonl(jsonlPath)

            let sessionId: string | null = null
            let cwd: string | null = null
            let firstUserMessage: string | null = null
            let gitBranch: string | null = null
            let claudeVersion: string | null = null
            let firstMessageAt: number | null = null
            let lastMessageAt: number | null = null
            const modelSet = new Set<string>()

            const metadataLines = head
            for (const line of metadataLines) {
              try {
                const message = JSON.parse(line)
                if (message.sessionId && !sessionId) sessionId = message.sessionId
                if (message.cwd && !cwd) cwd = message.cwd
                if (message.gitBranch && !gitBranch) gitBranch = message.gitBranch
                if (message.version && !claudeVersion) claudeVersion = message.version
                if (message.timestamp) {
                  const ts = new Date(message.timestamp).getTime()
                  if (!firstMessageAt || ts < firstMessageAt) firstMessageAt = ts
                }
                if (message.type === 'user' && message.message?.content && !firstUserMessage) {
                  firstUserMessage = message.message.content.substring(0, 100)
                }
                if (message.type === 'assistant' && message.message?.model) {
                  const model = message.message.model
                  if (model.includes('sonnet')) modelSet.add('Sonnet 4.5')
                  else if (model.includes('haiku')) modelSet.add('Haiku 4.5')
                  else if (model.includes('opus')) modelSet.add('Opus 4.5')
                }
              } catch {
                // Skip
              }
            }

            for (let i = tail.length - 1; i >= 0; i--) {
              try {
                const message = JSON.parse(tail[i])
                if (message.timestamp) {
                  lastMessageAt = new Date(message.timestamp).getTime()
                  break
                }
              } catch {
                // Skip
              }
            }

            const belongsToAgent =
              (sessionId && agentSessionIds.has(sessionId)) ||
              (cwd && projectPaths.has(cwd))

            if (belongsToAgent && cwd) {
              const modelNames = Array.from(modelSet).join(', ')
              const projectName = cwd.split('/').pop() || 'unknown'
              const conversationsDir = path.dirname(jsonlPath)

              await recordProject(agentDb, {
                project_path: cwd,
                project_name: projectName,
                claude_dir: conversationsDir
              })

              await recordConversation(agentDb, {
                jsonl_file: jsonlPath,
                project_path: cwd,
                session_id: sessionId || 'unknown',
                message_count: messageCount,
                first_message_at: firstMessageAt || undefined,
                last_message_at: lastMessageAt || undefined,
                first_user_message: firstUserMessage || undefined,
                model_names: modelNames || undefined,
                git_branch: gitBranch || undefined,
                claude_version: claudeVersion || undefined
              })
            }
          } catch (err) {
            console.error(`[Memory Service] Error processing ${jsonlPath}:`, err)
          }
        }
      }
    }

    return {
      data: {
        success: true,
        agent_id: agentId,
        message: 'Memory initialized' + (body.populateFromSessions ? ' and populated from sessions' : '')
      },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] initializeMemory Error:', (error as Error)?.message ?? String(error))
    return operationFailed('initialize memory', (error as Error).message)
  }
}

// ===========================================================================
// PUBLIC API — Consolidation (GET/POST/PATCH /api/agents/:id/memory/consolidate)
// ===========================================================================

export async function getConsolidationStatus(agentId: string): Promise<ServiceResult<any>> {
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    const runsResult = await agentDb.run(`
      ?[run_id, started_at, completed_at, status, conversations_processed,
        memories_created, memories_reinforced, memories_linked, llm_provider, error] :=
        *consolidation_runs{run_id, agent_id, started_at, completed_at, status,
          conversations_processed, memories_created, memories_reinforced, memories_linked,
          llm_provider, error},
        agent_id = '${agentId}'

      :order -started_at
      :limit 20
    `)

    const memoryStats = await agentDb.run(`
      ?[category, count(memory_id)] :=
        *memories{memory_id, agent_id, category},
        agent_id = '${agentId}'
    `)

    const byCategory: Record<string, number> = {}
    for (const row of memoryStats.rows) {
      byCategory[row[0] as string] = row[1] as number
    }

    const subconscious = agent.getSubconscious()
    const consolidationStatus = subconscious?.getStatus().consolidation || null

    return {
      data: {
        success: true,
        agent_id: agentId,
        consolidation: consolidationStatus,
        memory_stats: {
          by_category: byCategory,
          total: Object.values(byCategory).reduce((a, b) => a + b, 0)
        },
        recent_runs: runsResult.rows.map((row: unknown[]) => ({
          run_id: row[0],
          started_at: row[1],
          completed_at: row[2],
          status: row[3],
          conversations_processed: row[4],
          memories_created: row[5],
          memories_reinforced: row[6],
          memories_linked: row[7],
          llm_provider: row[8],
          error: row[9]
        }))
      },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] getConsolidationStatus Error:', error)
    return operationFailed('get consolidation status', (error as Error).message)
  }
}

/**
 * Agents consolidating right now. The schedule (idle transition or sweep), the
 * in-memory nightly timer and the Consolidate button can all fire for the same
 * agent; two concurrent runs would classify the same messages twice.
 */
// On globalThis: the subconscious runs in the server.mjs copy of this module and the button in the Next copy
const consolidating: Set<string> = ((globalThis as Record<string, unknown>).__aimConsolidating as Set<string>) || ((globalThis as Record<string, unknown>).__aimConsolidating = new Set<string>()) as Set<string>

export async function triggerConsolidation(
  agentId: string,
  options: { dryRun?: boolean; provider?: string; maxConversations?: number }
): Promise<ServiceResult<any>> {
  const { isConsolidationPaused } = await import('@/lib/memory/settings')
  if (isConsolidationPaused() && !options.dryRun) {
    return {
      data: { success: true, status: 'paused', agent_id: agentId, message: 'Memory consolidation is paused for this host (memory-settings.json consolidation.paused)' },
      status: 200
    }
  }
  if (consolidating.has(agentId)) {
    return {
      data: { success: true, status: 'already_running', agent_id: agentId, message: 'Consolidation is already running for this agent' },
      status: 200
    }
  }
  consolidating.add(agentId)
  try {
    // Pinned: the agent's database must stay open for the whole run
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    return await agentRegistry.withAgent(agentId, () => runTriggeredConsolidation(agentId, options))
  } finally {
    consolidating.delete(agentId)
  }
}

async function runTriggeredConsolidation(
  agentId: string,
  options: { dryRun?: boolean; provider?: string; maxConversations?: number }
): Promise<ServiceResult<any>> {
  try {
    const dryRun = options.dryRun || false
    const provider = (options.provider || 'auto') as 'jev' | 'ollama' | 'claude' | 'auto'
    const maxConversations = options.maxConversations || 50

    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    const conversations = await prepareConversations(agentDb, maxConversations)

    // Runs even with no new conversations: the engine also scrubs secrets from
    // stored memories and links memories that have no graph edges yet.
    const result = await consolidateMemories(agentDb, agentId, conversations, {
      dryRun,
      provider,
      maxConversations
    })

    if (!dryRun && result.status !== 'failed') {
      // History left for the night backlog worker. prepareConversations stops at
      // maxConversations, so a full list means there may be more past it.
      writeBacklog(agentId, {
        moreRemaining: Boolean(result.more_remaining) || conversations.length >= maxConversations,
        at: Date.now(),
        conversationsProcessed: result.conversations_processed || 0,
        memoriesCreated: result.memories_created || 0,
      })
      // B014: indexed messages past the retention, from conversations now in memory, go after each run
      try {
        await pruneShortTermMemory(agentDb, agentId)
      } catch (err) {
        console.warn(`[Memory Service] Prune after consolidation failed for ${agentId}: ${(err as Error).message}`)
      }
    }

    const nothingNew = conversations.length === 0
      && result.status !== 'failed'
      && result.memories_created === 0
      && result.memories_linked === 0
      && !result.memories_reinforced
    return {
      data: {
        success: result.status !== 'failed',
        ...result,
        ...(nothingNew ? { status: 'no_data', message: 'Nothing new to consolidate: no conversations with messages since the last run' } : {})
      },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] triggerConsolidation Error:', error)
    return operationFailed('trigger consolidation', (error as Error).message)
  }
}

export async function manageConsolidation(
  agentId: string,
  body: { action: string; minReinforcements?: number; minAgeDays?: number; retentionDays?: number; dryRun?: boolean }
): Promise<ServiceResult<any>> {
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    switch (body.action) {
      case 'promote': {
        const result = await promoteMemories(agentDb, agentId, {
          minReinforcements: body.minReinforcements,
          minAgeDays: body.minAgeDays,
          dryRun: body.dryRun
        })
        return {
          data: { success: true, action: 'promote', ...result },
          status: 200
        }
      }

      case 'prune': {
        const result = await pruneShortTermMemory(agentDb, agentId, {
          retentionDays: body.retentionDays,
          dryRun: body.dryRun
        })
        return {
          data: { success: true, action: 'prune', ...result },
          status: 200
        }
      }

      default:
        return invalidRequest(`Unknown action: ${body.action}`)
    }
  } catch (error) {
    console.error('[Memory Service] manageConsolidation Error:', error)
    return operationFailed('manage consolidation', (error as Error).message)
  }
}

// ===========================================================================
// PUBLIC API — Long-Term Memory (GET/DELETE/PATCH /api/agents/:id/memory/long-term)
// ===========================================================================

// ===========================================================================
// PUBLIC API — Recall (GET /api/agents/:id/memory/recall)
// ===========================================================================

/**
 * Cosine distance cutoff for "this memory is about what the agent is doing".
 * Measured with bge-small on real passages (2026-09-22): on-topic prompts land
 * at 0.24–0.30, a different topic in the same codebase ~0.40, unrelated 0.50+.
 */
const RECALL_MAX_DISTANCE = 0.32

export interface RecalledMemory {
  memory_id: string
  category: string
  content: string
  created_at: number | null
  distance: number | null
  /** Distinct sessions this memory came up in: its weight */
  sessions: number
  tier: string
}

/**
 * Relevance first, weight second: among memories that are about the prompt, the
 * one seen in more sessions ranks higher. The bonus is capped small (10
 * sessions ≈ 0.045 of distance): it breaks ties between similar matches but a
 * barely relevant memory seen often must not outrank a clearly relevant one
 * (on-topic 0.24-0.30, borderline 0.30-0.32). A correction (the user told the
 * agent it was wrong) gets the same small edge as recurrence: it is what the
 * agent most needs not to repeat, but it still has to be about the prompt.
 */
export function recallScore(distance: number, sessions: number, tier: string, correction = false): number {
  return distance - 0.015 * Math.log(Math.max(1, sessions)) - (tier === 'recurring' ? 0.01 : 0) - (correction ? 0.01 : 0)
}

/** Memories whose card is a correction of the agent (action "corrected") */
async function correctionIds(agentDb: AgentDatabase, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const r = await agentDb.run(`
    ?[memory_id] := *memory_cards{memory_id, action, status}, status = 'done', action = 'corrected',
      memory_id in [${ids.map(id => escapeForCozo(id)).join(', ')}]
  `).catch(() => ({ rows: [] as unknown[][] }))
  return new Set((r.rows as [string][]).map(x => x[0]))
}

/**
 * What an agent should know before it starts reading files.
 *
 * With a query: the memories nearest to it, within maxDistance.
 * Without one (session start): the agent's standing decisions and preferences,
 * most reinforced first.
 */
/** Entities named in a prompt that get their relations recalled */
const RECALL_MAX_ENTITIES = 3
const RECALL_RELATIONS_PER_ENTITY = 6

interface RecalledEntity {
  entity_id: string
  name: string
  type: string
  /** One readable line per relation, current ones first ("winepro stores data in products.public (3 sessions)") */
  relations: string[]
}

async function recallEntities(agentDb: AgentDatabase, entityIds: string[]): Promise<RecalledEntity[]> {
  if (entityIds.length === 0) return []
  const rows = await agentDb.run(`
    ?[entity_id, name, type, mention_count] := *entities{entity_id, name, type, mention_count}, entity_id in [${entityIds.map(id => escapeForCozo(id)).join(', ')}]
  `)
  // A hub (in a quarter or more of the agent's memories, like the product it
  // works on) relates to everything; its relations tell the agent nothing.
  // Same rule as the graph view (lib/memory/cards.ts entityGraph).
  const total = await agentDb.run(`?[count(memory_id)] := *memories{memory_id, tier}, tier != 'faded'`)
  const hubAt = Math.max(8, Math.ceil(((total.rows[0]?.[0] as number) || 0) * 0.25))
  const out: RecalledEntity[] = []
  for (const [id, name, type, mentions] of rows.rows as [string, string, string, number][]) {
    if (isGenericEntity(name, type) || (mentions || 0) >= hubAt) continue
    const rels = await entityNeighbourhood(agentDb, id, RECALL_RELATIONS_PER_ENTITY)
    if (rels.length === 0) continue // a name with no relations adds nothing the memories do not say
    out.push({ entity_id: id, name, type, relations: rels.map(r => describeRelation(name, r)) })
  }
  return out
}

export async function recallMemories(
  agentId: string,
  params: { query?: string | null; limit?: number; maxDistance?: number }
): Promise<ServiceResult<any>> {
  try {
    const limit = Math.min(Math.max(params.limit || 5, 1), 20)
    const maxDistance = params.maxDistance ?? RECALL_MAX_DISTANCE
    const query = params.query?.trim()

    // Long-term memory is a per-agent skill; an agent without it is told nothing
    const { readMemorySkill } = await import('@/lib/memory/skill')
    if (!readMemorySkill(agentId).recall) {
      return { data: { success: true, agent_id: agentId, query: query || null, memories: [], entities: [], count: 0, disabled: true }, status: 200 }
    }

    // Recall runs on every user prompt of every agent. Going through
    // agentRegistry.getAgent() would load the agent into the 10-slot LRU and
    // evict another one (with its timers) each time. Use the loaded agent if
    // there is one; otherwise open its database just for this read.
    const loaded = agentRegistry.getExistingAgent(agentId)
    let transient: AgentDatabase | null = null
    let agentDb: AgentDatabase
    if (loaded) {
      agentDb = await loaded.getDatabase()
    } else {
      // Check before constructing: AgentDatabase creates the agent directory,
      // and agentId comes straight from the URL.
      if (!/^[A-Za-z0-9_-]+$/.test(agentId)
        || !fs.existsSync(path.join(os.homedir(), '.aimaestro', 'agents', agentId, 'agent.db'))) {
        return { data: { success: true, agent_id: agentId, query: query || null, memories: [], count: 0 }, status: 200 }
      }
      // Read-only: no migrations, no metadata write. A write here once raced the
      // agent's own connection ("database is locked") and left a table missing.
      transient = new AgentDatabase({ agentId, readOnly: true })
      await transient.initialize()
      agentDb = transient
    }

    try {
      let memories: RecalledMemory[]
      let entities: RecalledEntity[] = []
      if (query) {
        const [vec] = await embedTexts([query.slice(0, 2000)])
        const hits = await searchMemoriesByEmbedding(agentDb, agentId, Array.from(vec), { limit: limit * 3, minConfidence: 0 })
        const createdAt = await memoryCreatedAt(agentDb, hits.map(h => h.memory_id))
        const corrections = await correctionIds(agentDb, hits.map(h => h.memory_id))
        memories = hits
          .filter(h => h.tier !== 'faded' && h.similarity <= maxDistance) // similarity is a cosine distance
          .map(h => ({
            memory_id: h.memory_id,
            category: h.category,
            content: h.content,
            created_at: createdAt.get(h.memory_id) ?? null,
            distance: h.similarity,
            sessions: h.reinforcement_count,
            tier: h.tier,
          }))
          .sort((a, b) => recallScore(a.distance!, a.sessions, a.tier, corrections.has(a.memory_id)) - recallScore(b.distance!, b.sessions, b.tier, corrections.has(b.memory_id)))
          .slice(0, limit)
        // A prompt that names a known entity ("mini-lola", "pane readback") also
        // recalls that entity's newest memories, even if the wording differs.
        const named = await entitiesMentionedIn(agentDb, agentId, query)
        // What the agent knows about each named entity: what it relates to, what
        // depends on it, what ended. This is the recall an agent acts on.
        entities = await recallEntities(agentDb, named.slice(0, RECALL_MAX_ENTITIES))
        if (named.length > 0) {
          const byEntity = await agentDb.run(`
            ?[memory_id, category, content, created_at, reinforcement_count, tier] :=
              *memory_entities{memory_id, entity_id},
              entity_id in [${named.slice(0, 5).map(id => escapeForCozo(id)).join(', ')}],
              *memories{memory_id, category, content, created_at, reinforcement_count, tier},
              tier != 'faded'
            :order -reinforcement_count, -created_at
            :limit ${limit}
          `)
          const seen = new Set(memories.map(m => m.memory_id))
          for (const r of byEntity.rows as unknown[][]) {
            if (memories.length >= limit + 2) break
            if (seen.has(r[0] as string)) continue
            seen.add(r[0] as string)
            memories.push({ memory_id: r[0] as string, category: r[1] as string, content: r[2] as string, created_at: r[3] as number, distance: null, sessions: r[4] as number, tier: r[5] as string })
          }
        }
      } else {
        // Session start: the corrections the user gave (what the agent must not
        // get wrong again), then standing decisions, preferences and patterns,
        // the ones seen in the most sessions first
        const result = await agentDb.run(`
          corrected[memory_id] := *memory_cards{memory_id, action, status}, status = 'done', action = 'corrected'
          ?[memory_id, category, content, created_at, reinforcement_count, tier, is_correction] :=
            corrected[memory_id],
            *memories{memory_id, agent_id, category, content, created_at, reinforcement_count, tier},
            agent_id = ${escapeForCozo(agentId)},
            tier != 'faded',
            is_correction = 1
          ?[memory_id, category, content, created_at, reinforcement_count, tier, is_correction] :=
            *memories{memory_id, agent_id, category, content, created_at, reinforcement_count, tier},
            agent_id = ${escapeForCozo(agentId)},
            category in ['decision', 'preference', 'pattern'],
            tier != 'faded',
            not corrected[memory_id],
            is_correction = 0
          :order -is_correction, -reinforcement_count, -created_at
          :limit ${limit}
        `)
        memories = result.rows.map((row: unknown[]) => ({
          memory_id: row[0] as string,
          category: row[1] as string,
          content: row[2] as string,
          created_at: row[3] as number,
          distance: null,
          sessions: row[4] as number,
          tier: row[5] as string,
        }))
      }

      const withCardRows = await withCards(agentDb, memories)
      const recalled = withCardRows.map(({ evidence, ...m }) => ({
        ...m,
        statement: m.card?.status === 'done' ? m.card.statement : null,
        // When it was last said, not when it was consolidated: history is
        // backfilled, so a February decision is written today
        said_at: Math.max(0, ...evidence.map(e => e.ts || 0)) || null,
      }))
      return { data: { success: true, agent_id: agentId, query: query || null, memories: recalled, entities, count: recalled.length }, status: 200 }
    } finally {
      if (transient) await transient.close()
    }
  } catch (error) {
    console.error('[Memory Service] recallMemories Error:', error)
    return operationFailed('recall memories', (error as Error).message)
  }
}

async function memoryCreatedAt(
  agentDb: AgentDatabase,
  ids: string[]
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map()
  const result = await agentDb.run(`
    ?[memory_id, created_at] :=
      *memories{memory_id, created_at},
      memory_id in [${ids.map(id => escapeForCozo(id)).join(', ')}]
  `)
  return new Map(result.rows.map((row: unknown[]) => [row[0] as string, row[1] as number]))
}

// ===========================================================================
// PUBLIC API — Entity (GET /api/agents/:id/memory/entity?name=)
// ===========================================================================

/** What the agent knows about one entity: relations and the memories that mention it. */
export async function getMemoryEntity(agentId: string, name: string | null | undefined): Promise<ServiceResult<any>> {
  if (!name?.trim()) return missingField('name')
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()
    const about = await aboutEntity(agentDb, agentId, name.trim())
    if (!about) return notFound('Entity', name)
    return { data: { success: true, agent_id: agentId, ...about }, status: 200 }
  } catch (error) {
    console.error('[Memory Service] getMemoryEntity Error:', error)
    return operationFailed('get memory entity', (error as Error).message)
  }
}

export async function queryLongTermMemories(
  agentId: string,
  params: {
    query?: string | null
    category?: MemoryCategory | null
    limit?: number
    includeRelated?: boolean
    minConfidence?: number
    tier?: 'warm' | 'recurring' | null
    view?: string | null
    memoryId?: string | null
    maxTokens?: number
    offset?: number
    includeFaded?: boolean
    /** entity-graph view: one entity's neighbourhood */
    focus?: string | null
  }
): Promise<ServiceResult<any>> {
  try {
    const {
      query, category, limit = 20, includeRelated = false,
      minConfidence = 0, tier, view, memoryId, maxTokens = 2000, offset = 0, includeFaded = false
    } = params

    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    if (view === 'stats') {
      const stats = await getStats(agentDb, agentId)
      return { data: { success: true, agent_id: agentId, stats }, status: 200 }
    }

    if (view === 'recent') {
      const memories = await getRecentMemories(agentDb, agentId, limit)
      return { data: { success: true, agent_id: agentId, memories, count: memories.length }, status: 200 }
    }

    if (view === 'reinforced') {
      const memories = await getMostReinforcedMemories(agentDb, agentId, limit)
      return { data: { success: true, agent_id: agentId, memories, count: memories.length }, status: 200 }
    }

    if (view === 'entity-graph') {
      const graph = await entityGraph(agentDb, agentId, limit, params.focus)
      return { data: { success: true, agent_id: agentId, graph, count: graph.nodes.length }, status: 200 }
    }

    if (view === 'graph') {
      const memoriesResult = await agentDb.run(`
        ?[memory_id, category, tier, content, confidence, reinforcement_count] :=
          *memories{memory_id, agent_id, category, tier, content, confidence, reinforcement_count},
          agent_id = ${escapeForCozo(agentId)}
        :limit ${limit}
      `)

      const linksResult = await agentDb.run(`
        ?[from_memory_id, to_memory_id, relationship] :=
          *memory_links{from_memory_id, to_memory_id, relationship},
          *memories{memory_id: from_memory_id, agent_id},
          agent_id = ${escapeForCozo(agentId)}
      `)

      const nodes = memoriesResult.rows.map((row: unknown[]) => ({
        id: row[0] as string,
        category: row[1] as string,
        tier: row[2] as string,
        content: row[3] as string,
        confidence: row[4] as number,
        reinforcement_count: row[5] as number
      }))

      const links = linksResult.rows.map((row: unknown[]) => ({
        source: row[0] as string,
        target: row[1] as string,
        relationship: row[2] as string
      }))

      return { data: { success: true, agent_id: agentId, graph: { nodes, links }, count: nodes.length }, status: 200 }
    }

    if (view === 'context' && query) {
      const context = await buildMemoryContext(agentDb, agentId, query, {
        maxTokens,
        includeCategories: category ? [category] : undefined
      })
      return { data: { success: true, agent_id: agentId, context, query }, status: 200 }
    }

    if (memoryId) {
      const memory = await getMemoryById(agentDb, memoryId)
      if (!memory) {
        return notFound('Memory', memoryId)
      }
      return { data: { success: true, agent_id: agentId, memory }, status: 200 }
    }

    // Browsing (no search query): newest first, pageable, with the total so the
    // UI can say "100 of 342" instead of silently stopping at the limit.
    if (!query) {
      const [page, total] = await Promise.all([
        getRecentMemories(agentDb, agentId, limit, { offset, category, includeFaded }),
        countMemories(agentDb, agentId, category, includeFaded),
      ])
      const memories = await withCards(agentDb, page)
      return {
        data: { success: true, agent_id: agentId, ...(category ? { category } : {}), memories, count: memories.length, total, offset },
        status: 200
      }
    }

    // Search: ranked by relevance, top `limit` only (no paging through a ranking)
    const hits = await searchMemories(agentDb, agentId, query, {
      limit,
      includeRelated,
      categories: category ? [category] : undefined,
      minConfidence,
      tier: tier || undefined
    })
    const memories = await withCards(agentDb, hits)
    return { data: { success: true, agent_id: agentId, query, memories, count: memories.length }, status: 200 }
  } catch (error) {
    console.error('[Memory Service] queryLongTermMemories Error:', error)
    return operationFailed('query long-term memories', (error as Error).message)
  }
}

export async function deleteLongTermMemory(agentId: string, memoryId: string): Promise<ServiceResult<any>> {
  try {
    if (!memoryId) {
      return missingField('id')
    }

    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    const memory = await getMemoryById(agentDb, memoryId)
    if (!memory) {
      return notFound('Memory', memoryId)
    }

    if (memory.agent_id !== agentId) {
      return accessDenied('Memory does not belong to this agent')
    }

    await agentDb.run(`?[memory_id] <- [['${memoryId}']] :delete memories`)
    await agentDb.run(`?[memory_id] <- [['${memoryId}']] :delete memory_vec`)
    await agentDb.run(`
      ?[from_memory_id, to_memory_id] :=
        *memory_links{from_memory_id, to_memory_id},
        from_memory_id = '${memoryId}'
      :delete memory_links
    `)
    await agentDb.run(`
      ?[from_memory_id, to_memory_id] :=
        *memory_links{from_memory_id, to_memory_id},
        to_memory_id = '${memoryId}'
      :delete memory_links
    `)

    return { data: { success: true, deleted: memoryId }, status: 200 }
  } catch (error) {
    console.error('[Memory Service] deleteLongTermMemory Error:', error)
    return operationFailed('delete long-term memory', (error as Error).message)
  }
}

export async function updateLongTermMemory(
  agentId: string,
  body: { id: string; content?: string; category?: string; context?: string }
): Promise<ServiceResult<any>> {
  try {
    const { id: memoryId, content, category, context } = body

    if (!memoryId) {
      return missingField('id')
    }

    if (!content && !category && context === undefined) {
      return invalidRequest('At least one field (content, category, context) must be provided')
    }

    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    const memory = await getMemoryById(agentDb, memoryId)
    if (!memory) {
      return notFound('Memory', memoryId)
    }

    if (memory.agent_id !== agentId) {
      return accessDenied('Memory does not belong to this agent')
    }

    const newContent = content || memory.content
    const newCategory = category || memory.category
    const newContext = context !== undefined ? context : memory.context

    await agentDb.run(`
      ?[memory_id, agent_id, tier, system, category, content, context, source_conversations,
        source_message_ids, confidence, created_at, last_reinforced_at, reinforcement_count,
        access_count, last_accessed_at, promoted_at] :=
        *memories{memory_id, agent_id, tier, system, category: _, content: _, context: _,
          source_conversations, source_message_ids, confidence, created_at, last_reinforced_at,
          reinforcement_count, access_count, last_accessed_at, promoted_at},
        memory_id = ${escapeForCozo(memoryId)},
        category = ${escapeForCozo(newCategory)},
        content = ${escapeForCozo(newContent)},
        context = ${newContext ? escapeForCozo(newContext) : 'null'}

      :put memories {
        memory_id, agent_id, tier, system, category, content, context, source_conversations,
        source_message_ids, confidence, created_at, last_reinforced_at, reinforcement_count,
        access_count, last_accessed_at, promoted_at
      }
    `)

    if (content && content !== memory.content) {
      const embeddings = await embedTexts([content])
      const embeddingArray = Array.from(embeddings[0])

      await agentDb.run(`
        ?[memory_id, vec] <- [[${escapeForCozo(memoryId)}, vec(${JSON.stringify(embeddingArray)})]]
        :put memory_vec { memory_id, vec }
      `)
    }

    const updatedMemory = await getMemoryById(agentDb, memoryId)

    return { data: { success: true, memory: updatedMemory }, status: 200 }
  } catch (error) {
    console.error('[Memory Service] updateLongTermMemory Error:', error)
    return operationFailed('update long-term memory', (error as Error).message)
  }
}

// ===========================================================================
// PUBLIC API — Search (GET/POST /api/agents/:id/search)
// ===========================================================================

export async function searchConversations(
  agentId: string,
  params: {
    query: string
    mode?: string
    limit?: number
    minScore?: number
    roleFilter?: 'user' | 'assistant' | 'system' | null
    conversationFile?: string
    startTs?: number
    endTs?: number
    useRrf?: boolean
    bm25Weight?: number
    semanticWeight?: number
  }
): Promise<ServiceResult<any>> {
  try {
    const {
      query, mode = 'hybrid', limit = 10, minScore = 0,
      roleFilter, conversationFile, startTs, endTs,
      useRrf = true, bm25Weight = 0.4, semanticWeight = 0.6
    } = params

    if (!query) {
      return missingField('q')
    }

    if (!['hybrid', 'semantic', 'term', 'symbol'].includes(mode)) {
      return invalidField('mode', 'Mode must be: hybrid, semantic, term, or symbol')
    }

    // Trigger delta indexing before search
    triggerBackgroundDeltaIndexing(agentId).catch((err) => {
      console.error('[Memory Service] Background delta indexing failed:', err)
    })

    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    let results: Awaited<ReturnType<typeof hybridSearch>> = []

    if (mode === 'hybrid') {
      results = await hybridSearch(agentDb, query, {
        limit,
        minScore,
        useRrf,
        bm25Weight,
        semanticWeight,
        roleFilter: roleFilter || undefined,
        conversationFile: conversationFile || undefined,
        timeRange: startTs && endTs ? { start: startTs, end: endTs } : undefined
      })
    } else if (mode === 'semantic') {
      results = await semanticSearch(agentDb, query, limit, conversationFile)
    } else if (mode === 'term') {
      results = await searchByTerm(agentDb, query, limit, conversationFile)
    } else if (mode === 'symbol') {
      results = await searchBySymbol(agentDb, query, limit, conversationFile)
    }

    return {
      data: { success: true, agent_id: agentId, query, mode, results, count: results.length },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] searchConversations Error:', error)
    return operationFailed('search conversations', (error as Error).message)
  }
}

export async function ingestConversations(
  agentId: string,
  body: { conversationFiles: string[]; batchSize?: number }
): Promise<ServiceResult<any>> {
  try {
    const { conversationFiles, batchSize = 10 } = body

    if (!conversationFiles || !Array.isArray(conversationFiles)) {
      return invalidField('conversationFiles', 'conversationFiles must be an array')
    }
    if (!conversationFiles.every(isConversationFile)) return invalidField('conversationFiles', 'conversationFiles must be conversation files on this computer')

    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    const { ingestAllConversations } = await import('@/lib/rag/ingest')

    const stats = await ingestAllConversations(agentDb, conversationFiles, {
      batchSize,
      onProgress: (fileIdx, totalFiles, currentStats) => {
        console.log(`[Memory Service] Progress: ${fileIdx}/${totalFiles} files (${currentStats.processedMessages} messages)`)
      }
    })

    return {
      data: { success: true, agent_id: agentId, stats },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] ingestConversations Error:', error)
    return operationFailed('ingest conversations', (error as Error).message)
  }
}

// ===========================================================================
// PUBLIC API — Delta Index (POST /api/agents/:id/index-delta)
// ===========================================================================

/**
 * A delta index of a large history takes hours (about 6 messages a second on a 2-vCPU Linux VM), far
 * longer than an HTTP request may stay open: the server closes a socket that is idle for 15 minutes
 * (server.mjs), and a caller on a proxy gives up sooner. So the run is a job. POST starts it (or joins
 * the one already running for that agent), waits up to `waitSeconds` for it, and answers 202 with the
 * job's state if it is still going; the run carries on, and GET /api/agents/:id/index-delta tells how
 * it is doing and how it ended. A run that finishes inside the wait answers exactly as before (200).
 */
export interface DeltaIndexJob {
  state: 'running' | 'done' | 'failed'
  startedAt: string
  finishedAt?: string
  result?: any
  error?: string
}

/** Default wait before answering 202; the cap keeps a request under the server's 15-minute socket timeout */
export const DELTA_WAIT_DEFAULT_SECONDS = 60
export const DELTA_WAIT_MAX_SECONDS = 600

// Next can bundle this file more than once; the jobs must be one set for the whole process
const deltaJobs: Map<string, { job: DeltaIndexJob; promise: Promise<void> }> =
  ((globalThis as any)._aimDeltaIndexJobs ??= new Map())

function snapshotOf(job: DeltaIndexJob): DeltaIndexJob {
  return { state: job.state, startedAt: job.startedAt, ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
    ...(job.result !== undefined ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}) }
}

function startDeltaJob(agentId: string, dryRun: boolean, batchSize: number) {
  const job: DeltaIndexJob = { state: 'running', startedAt: new Date().toISOString() }
  const promise = runIndexDelta(agentId, { dryRun, batchSize }).then(
    (result) => {
      job.result = result
      job.state = result.success ? 'done' : 'failed'
      if (!result.success) job.error = (result as { error?: string }).error || 'index-delta reported failure'
      job.finishedAt = new Date().toISOString()
    },
    (e: unknown) => {
      job.state = 'failed'
      job.error = e instanceof Error ? e.message : String(e)
      job.finishedAt = new Date().toISOString()
    },
  )
  const entry = { job, promise }
  deltaJobs.set(agentId, entry)
  return entry
}

export async function runDeltaIndex(
  agentId: string,
  options: { dryRun?: boolean; batchSize?: number; waitSeconds?: number }
): Promise<ServiceResult<any>> {
  // B009: an unknown (or hostile) id is a 404, not a database folder and a 500
  const unknownAgent = unknownAgentResult(agentId)
  if (unknownAgent) return unknownAgent

  const dryRun = options.dryRun || false
  const batchSize = options.batchSize || 10

  // A dry run changes nothing and may overlap a real run: answer it directly, as before
  if (dryRun) {
    const result = await runIndexDelta(agentId, { dryRun, batchSize })
    return { data: result, status: result.success ? 200 : 500 }
  }

  const asked = Number.isFinite(options.waitSeconds) ? (options.waitSeconds as number) : DELTA_WAIT_DEFAULT_SECONDS
  const waitSeconds = Math.min(Math.max(asked, 0), DELTA_WAIT_MAX_SECONDS)

  // One run per agent: a second call joins the one in progress instead of queueing another
  let entry = deltaJobs.get(agentId)
  const joined = !!entry && entry.job.state === 'running'
  if (!entry || entry.job.state !== 'running') entry = startDeltaJob(agentId, dryRun, batchSize)
  const { job, promise } = entry

  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = await Promise.race([
    promise.then(() => 'finished' as const),
    new Promise<'waiting'>((resolve) => { timer = setTimeout(() => resolve('waiting'), waitSeconds * 1000) }),
  ])
  if (timer) clearTimeout(timer)

  if (waited === 'finished' && job.state === 'done') return { data: job.result, status: 200 }
  if (waited === 'finished') {
    return { data: job.result ?? { success: false, error: job.error }, status: 500 }
  }
  return {
    status: 202,
    data: {
      success: true,
      running: true,
      joined,
      startedAt: job.startedAt,
      message: `Indexing is still running (it can take hours on a large history). It carries on in the background; ask GET /api/agents/${agentId}/index-delta for its state.`,
    },
  }
}

/** GET /api/agents/:id/index-delta: the state of the current or the last run (none if this server has not run one) */
export async function getDeltaIndexStatus(agentId: string): Promise<ServiceResult<any>> {
  const unknownAgent = unknownAgentResult(agentId)
  if (unknownAgent) return unknownAgent
  const entry = deltaJobs.get(agentId)
  if (!entry) return { data: { state: 'none' }, status: 200 }
  return { data: snapshotOf(entry.job), status: 200 }
}

// ===========================================================================
// PUBLIC API — Tracking (GET/POST /api/agents/:id/tracking)
// ===========================================================================

export async function getTracking(agentId: string): Promise<ServiceResult<any>> {
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    // AgentGraph reads `projects` to find the project to index. It comes from
    // the projects relation in either schema, so it is useful even when the
    // tracking schema was never initialized.
    const projects = await getTrackedProjects(agentDb, agentId)

    // Most agent databases never ran initializeTrackingSchema (POST). That is
    // a normal state, not an error: report it instead of querying relations
    // that are missing or have the simple schema's columns.
    if (!(await hasTrackingSchema(agentDb))) {
      return {
        data: { success: true, agent_id: agentId, initialized: false, context: null, history: [], projects },
        status: 200
      }
    }

    const context = await getAgentFullContext(agentDb, agentId)
    const history = await getAgentWorkHistory(agentDb, agentId)

    return {
      data: { success: true, agent_id: agentId, initialized: true, context, history, projects },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] getTracking Error:', error)
    return operationFailed('get tracking', (error as Error).message)
  }
}

export async function initializeTracking(
  agentId: string,
  body: { addSampleData?: boolean }
): Promise<ServiceResult<any>> {
  try {
    const unknownAgent = unknownAgentResult(agentId)
    if (unknownAgent) return unknownAgent
    const agent = await agentRegistry.getAgent(agentId)
    const agentDb = await agent.getDatabase()

    await initializeTrackingSchema(agentDb)

    if (body.addSampleData) {
      await upsertAgent(agentDb, {
        agent_id: agentId,
        name: agentId,
        type: 'local',
        model: 'sonnet'
      })

      await createTrackingSession(agentDb, {
        session_id: `${agentId}-session-1`,
        agent_id: agentId,
        session_name: agentId,
        project_path: '~/projects/example-project',
        log_file: `~/.aimaestro/agents/${agentId}/logs/session-1.log`
      })

      const projectId = 'example-project-id'
      await upsertProject(agentDb, {
        project_id: projectId,
        agent_id: agentId,
        project_path: '~/projects/example-project',
        project_name: 'example-project'
      })

      await createClaudeSession(agentDb, {
        claude_session_id: 'claude-session-1',
        agent_id: agentId,
        project_id: projectId,
        ai_maestro_session_id: `${agentId}-session-1`,
        jsonl_file: '~/.claude/projects/example-project/8ae3f2.jsonl',
        session_type: 'main'
      })

      await createClaudeSession(agentDb, {
        claude_session_id: 'claude-session-2',
        agent_id: agentId,
        project_id: projectId,
        ai_maestro_session_id: `${agentId}-session-1`,
        jsonl_file: '~/.claude/projects/example-project/7bc2a1.jsonl',
        session_type: 'sidechain'
      })
    }

    return {
      data: {
        success: true,
        agent_id: agentId,
        message: 'Tracking schema initialized' + (body.addSampleData ? ' with sample data' : '')
      },
      status: 200
    }
  } catch (error) {
    console.error('[Memory Service] initializeTracking Error:', error)
    return operationFailed('initialize tracking', (error as Error).message)
  }
}

// ===========================================================================
// PUBLIC API — Metrics (GET/PATCH /api/agents/:id/metrics)
// ===========================================================================

export function getMetrics(agentId: string): ServiceResult<any> {
  try {
    const agent = getAgentFromFileRegistry(agentId)
    if (!agent) {
      return notFound('Agent', agentId)
    }
    return { data: { metrics: agent.metrics || {} }, status: 200 }
  } catch (error) {
    console.error('Failed to get agent metrics:', error)
    return operationFailed('get agent metrics', (error as Error).message)
  }
}

export function updateMetrics(
  agentId: string,
  body: { action?: string; metric?: string; amount?: number; [key: string]: any }
): ServiceResult<any> {
  try {
    const { action, metric, amount, ...metrics } = body

    if (action === 'increment' && metric) {
      const success = incrementAgentMetric(agentId, metric as any, amount || 1)
      if (!success) {
        return notFound('Agent', agentId)
      }
      const agent = getAgentFromFileRegistry(agentId)
      return { data: { metrics: agent?.metrics }, status: 200 }
    }

    const agent = updateAgentMetrics(agentId, metrics as UpdateAgentMetricsRequest)
    if (!agent) {
      return notFound('Agent', agentId)
    }

    return { data: { metrics: agent.metrics }, status: 200 }
  } catch (error) {
    console.error('Failed to update agent metrics:', error)
    return invalidRequest((error as Error).message)
  }
}

// ---------------------------------------------------------------------------
// Night backlog (history not consolidated yet)
// ---------------------------------------------------------------------------

/**
 * Start working the fleet's history backlog in the background, if it is night
 * and nothing is running already. See lib/memory/backlog.ts.
 */
export async function startMemoryBacklog(): Promise<ServiceResult<any>> {
  const { runBacklogPass, agentsWithBacklog, inNightWindow } = await import('@/lib/memory/backlog')
  const { loadConsolidationSettings } = await import('@/lib/memory/settings')
  const host = loadConsolidationSettings()
  const pending = agentsWithBacklog().length
  if (host.paused) {
    return { data: { success: true, started: false, reason: 'consolidation is paused', pending }, status: 200 }
  }
  if (!host.backlog) {
    return { data: { success: true, started: false, reason: 'history backfill is off', pending }, status: 200 }
  }
  if (!inNightWindow()) {
    return { data: { success: true, started: false, reason: `outside the consolidation window (${host.startHour}:00-${host.endHour}:00)`, pending }, status: 200 }
  }
  if (pending === 0) {
    return { data: { success: true, started: false, reason: 'no backlog', pending }, status: 200 }
  }
  runBacklogPass(async (agentId) => {
    const r = await triggerConsolidation(agentId, {})
    return (r.data as any) || null
  })
    .then(r => { if (r.runs) console.log(`[Memory Backlog] pass ended (${r.stoppedBecause}): ${r.runs} runs over ${r.agents} agents`) })
    .catch(err => console.error('[Memory Backlog] pass failed:', err))
  return { data: { success: true, started: true, pending }, status: 202 }
}
