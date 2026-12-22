/**
 * Agents Canvas Service
 *
 * Business logic for listing and serving canvas pages (HTML, or A2UI JSON) from agent canvas directories.
 * Canvas dir: ~/.aimaestro/agents/<id>/canvas/
 *
 * Routes are thin wrappers that call these functions.
 */

import fs from 'fs'
import path from 'path'
import os from 'os'
import crypto from 'crypto'
import { getAgent, getAgentByName, getAgentByAlias } from '@/lib/agent-registry'
import { type ServiceResult, invalidRequest, notFound, missingField, alreadyExists, operationFailed } from '@/services/service-errors'
import type { Agent } from '@/types/agent'
import { computeSessionName } from '@/types/agent'
import { getRuntime } from '@/lib/agent-runtime'
import { withPaneLock, chatPreflight } from '@/lib/chat-verify.mjs'
import { isPaneAtBareShell } from '@/lib/pane-occupant'
import { paneSafeLine } from '@/lib/pane-text.mjs'
import { isA2uiFile } from '@/lib/a2ui-canvas'
import { EDIT_REQUEST } from '@/lib/canvas-page'
import { readPageTags, writePageTags, validateTags } from '@/lib/canvas-tags'
import { isRemoteAgent, onRemoteCanvas, remoteCanvasFiles, remoteCanvasRecords } from '@/lib/remote-agent-canvas'
import { sendRemoteChat } from '@/lib/remote-agent-chat'
import { BARE_SHELL_MESSAGE, PERMISSION_PENDING_MESSAGE, QUESTION_PENDING_MESSAGE } from '@/lib/chat-verify.mjs'

/** HTML pages, and A2UI pages (F114) */
const isCanvasPage = (name: string) => /\.html?$/i.test(name) || isA2uiFile(name)

/** For a page's raw address: opened in a tab, its script runs without the dashboard's origin (B052) */
export const CANVAS_PAGE_HEADERS = {
  'Content-Security-Policy': 'sandbox allow-scripts',
  'X-Content-Type-Options': 'nosniff',
}

export interface CanvasInteraction {
  id: string
  timestamp: string
  canvasFile: string
  action: string
  element?: string
  data?: Record<string, unknown>
  summary: string
}

export interface CanvasFile {
  name: string       // "report.html"
  path: string       // "reports/report.html" (relative to canvas dir)
  size: number
  modifiedAt: string // ISO timestamp
  tags: string[]     // AAP page tags, read from the file
}

const AIMAESTRO_DIR = path.join(os.homedir(), '.aimaestro')

function resolveAgent(idOrName: string): Agent | null {
  return getAgent(idOrName) || getAgentByName(idOrName) || getAgentByAlias(idOrName) || null
}

function getCanvasDir(agentId: string): string {
  return path.join(AIMAESTRO_DIR, 'agents', agentId, 'canvas')
}

/** Tags per file, re-read only when the file's mtime or size changes. */
const tagCache = new Map<string, { mtimeMs: number; size: number; tags: string[] }>()

function tagsOf(fullPath: string, stat: fs.Stats): string[] {
  const hit = tagCache.get(fullPath)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.tags
  let tags: string[] = []
  try { tags = readPageTags(fullPath, fs.readFileSync(fullPath, 'utf-8')) } catch { /* unreadable: no tags */ }
  tagCache.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size, tags })
  return tags
}

/**
 * Recursively scan for HTML files in a directory.
 */
function scanHtmlFiles(dir: string, baseDir: string): CanvasFile[] {
  const files: CanvasFile[] = []

  if (!fs.existsSync(dir)) return files

  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...scanHtmlFiles(fullPath, baseDir))
    } else if (entry.isFile() && isCanvasPage(entry.name)) {
      const stat = fs.statSync(fullPath)
      files.push({
        name: entry.name,
        path: path.relative(baseDir, fullPath),
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        tags: tagsOf(fullPath, stat),
      })
    }
  }

  return files
}

/** The path rules every canvas page address passes, for a page on this host or on the agent's machine */
function badPagePath(filePath: string): ServiceResult<never> | null {
  // Path traversal protection
  if (typeof filePath !== 'string' || !filePath || filePath.includes('..') || path.isAbsolute(filePath)) {
    return invalidRequest('Invalid file path')
  }

  if (!isCanvasPage(filePath)) {
    return invalidRequest('Only .html, .htm, .a2ui.json and .a2ui.jsonl files are supported')
  }
  return null
}

/** A page path inside the agent's canvas dir, or the error to return. */
function resolveCanvasPage(agentId: string, filePath: string): { path: string } | ServiceResult<never> {
  const bad = badPagePath(filePath)
  if (bad) return bad

  const canvasDir = getCanvasDir(agentId)
  const resolvedPath = path.resolve(canvasDir, filePath)

  // Defense in depth: ensure resolved path is within canvas dir
  if (!resolvedPath.startsWith(canvasDir + path.sep)) {
    return invalidRequest('Invalid file path')
  }

  if (!fs.existsSync(resolvedPath)) {
    return notFound('Canvas file', filePath)
  }
  return { path: resolvedPath }
}

// ── Public Functions ────────────────────────────────────────────────────────

/**
 * List HTML files in an agent's canvas directory.
 */
export async function listCanvasFiles(
  agentIdOrName: string
): Promise<ServiceResult<{ files: CanvasFile[] }>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) {
    return notFound('Agent', agentIdOrName)
  }

  let files: CanvasFile[]
  if (isRemoteAgent(agent)) {
    const listed = await onRemoteCanvas(agent, c => c.canvasList())
    if ('status' in listed) return listed
    files = remoteCanvasFiles(listed.value)
  } else {
    const canvasDir = getCanvasDir(agent.id)
    files = scanHtmlFiles(canvasDir, canvasDir)
  }

  // Sort by modifiedAt descending (newest first)
  files.sort((a, b) => new Date(b.modifiedAt).getTime() - new Date(a.modifiedAt).getTime())

  return { data: { files }, status: 200 }
}

/**
 * Get a canvas file's raw HTML content.
 */
export async function getCanvasFile(
  agentIdOrName: string,
  filePath: string
): Promise<ServiceResult<{ content: string; fileName: string; size: number; contentType: string }>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) {
    return notFound('Agent', agentIdOrName)
  }

  let content: string
  let size: number
  if (isRemoteAgent(agent)) {
    const bad = badPagePath(filePath)
    if (bad) return bad
    const read = await onRemoteCanvas(agent, c => c.canvasFile(filePath), filePath)
    if ('status' in read) return read
    content = read.value
    size = Buffer.byteLength(content)
  } else {
    const resolved = resolveCanvasPage(agent.id, filePath)
    if ('status' in resolved) return resolved
    content = fs.readFileSync(resolved.path, 'utf-8')
    size = fs.statSync(resolved.path).size
  }

  return {
    data: {
      content,
      fileName: path.basename(filePath),
      size,
      contentType: isA2uiFile(filePath) ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
    },
    status: 200,
  }
}

/**
 * Set a canvas page's tags (AAP page tags). Rewrites only the aap:tags meta element (HTML)
 * or the top-level tags member (A2UI JSON); A2UI JSONL pages are rejected.
 */
export function setCanvasTags(
  agentIdOrName: string,
  input: { file?: string; tags?: unknown }
): ServiceResult<{ file: string; tags: string[] }> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) return notFound('Agent', agentIdOrName)
  if (!input?.file) return missingField('file')

  if (isRemoteAgent(agent)) return invalidRequest("Tags cannot be changed for a remote agent: its pages are on its own machine")

  const checked = validateTags(input.tags)
  if ('error' in checked) return invalidRequest(checked.error)

  const resolved = resolveCanvasPage(agent.id, input.file)
  if ('status' in resolved) return resolved

  let next: string
  try {
    next = writePageTags(resolved.path, fs.readFileSync(resolved.path, 'utf-8'), checked.tags)
  } catch (err) {
    return invalidRequest((err as Error).message)
  }
  // temp file + rename, so a failed write never leaves a truncated page
  const tmp = `${resolved.path}.${process.pid}.tags.tmp`
  fs.writeFileSync(tmp, next)
  fs.renameSync(tmp, resolved.path)
  return { data: { file: input.file, tags: readPageTags(resolved.path, next) }, status: 200 }
}

/**
 * Copy a page to docs/canvas/ in the agent's working directory, to keep it with the project. Never commits it.
 */
export function publishCanvasPage(
  agentIdOrName: string,
  input: { file?: string; overwrite?: unknown }
): ServiceResult<{ path: string }> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) return notFound('Agent', agentIdOrName)
  if (!input?.file) return missingField('file')
  // a container, or a machine of its own
  if (agent.deployment?.type === 'cloud') return invalidRequest("This agent's working directory is not on this host")

  const page = resolveCanvasPage(agent.id, input.file)
  if ('status' in page) return page
  if (!fs.lstatSync(page.path).isFile()) return notFound('Canvas file', input.file)

  const workDir = agent.workingDirectory || agent.preferences?.defaultWorkingDirectory
  if (!workDir) return invalidRequest('This agent has no working directory')
  try {
    if (!fs.statSync(workDir, { throwIfNoEntry: false })?.isDirectory()) return invalidRequest(`The working directory ${workDir} does not exist`)
    const root = fs.realpathSync(workDir)
    const target = path.join(root, 'docs', 'canvas', path.relative(getCanvasDir(agent.id), page.path))

    // A link in the project must not take the copy outside it: the real path of the folders that exist already
    let folder = path.dirname(target)
    while (!fs.existsSync(folder)) folder = path.dirname(folder)
    const real = fs.realpathSync(folder)
    const existing = fs.lstatSync(target, { throwIfNoEntry: false })
    if ((real !== root && !real.startsWith(root + path.sep)) || existing?.isSymbolicLink()) {
      return invalidRequest('docs/canvas in this project leads outside the working directory')
    }

    const content = fs.readFileSync(page.path)
    if (existing) {
      if (fs.readFileSync(target).equals(content)) return { data: { path: target }, status: 200 }
      if (input.overwrite !== true) return alreadyExists('File', target)
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
    return { data: { path: target }, status: 200 }
  } catch (err) {
    return operationFailed('save the page', (err as Error).message)
  }
}

// ── Canvas Interactions ───────────────────────────────────────────────────────

function getInteractionsDir(agentId: string): string {
  return path.join(AIMAESTRO_DIR, 'agents', agentId, 'canvas', 'interactions')
}

function buildSummary(action: string, element?: string, canvasFile?: string, data?: Record<string, unknown>): string {
  let summary = `User ${action}`
  if (element) summary += ` '${element}'`
  if (canvasFile) summary += ` on ${canvasFile}`
  if (data && Object.keys(data).length > 0) {
    const preview = JSON.stringify(data)
    summary += ` with data: ${preview.length > 200 ? preview.slice(0, 200) + '...' : preview}`
  }
  return summary
}

/** Why the agent was not told about an interaction. The record is saved either way. */
export type CanvasNotNotified = 'not_running' | 'at_shell' | 'question_open' | 'failed'

/** Types the line into the agent's pane. Returns why it did not, or null. */
async function notifyCanvasInteraction(agent: Agent, summary: string): Promise<CanvasNotNotified | null> {
  try {
    // The live session decides: an agent's stored session list can be empty while it runs
    const primarySession = agent.sessions?.find(s => s.index === 0) || agent.sessions?.[0]
    const sessionName = computeSessionName(agent.name, primarySession?.index ?? 0)
    const runtime = getRuntime()
    const exists = await runtime.sessionExists(sessionName)
    if (!exists) return 'not_running'

    // action, element and file name come from the page or any LAN client: one line, no control characters
    const escaped = paneSafeLine(summary).replace(/'/g, "'\\''")
    const target = `${sessionName}:0.0`
    return await withPaneLock(sessionName, async () => {
      // The check every chat send makes (lib/chat-verify): the Enter below would answer an open permission menu
      const refusal = chatPreflight({
        atShell: await isPaneAtBareShell(sessionName),
        paneText: await runtime.capturePane(target, 200),
        program: agent.program,
      })
      if (refusal) return refusal === BARE_SHELL_MESSAGE ? 'at_shell' : 'question_open'
      await runtime.cancelCopyMode(sessionName) // a scrolled pane takes the keys as commands
      await runtime.sendKeys(target, `echo '${escaped}'`, { literal: true })
      await new Promise(resolve => setTimeout(resolve, 150))
      await runtime.sendKeys(target, 'Enter')
      return null
    })
  } catch {
    return 'failed'
  }
}

/** The same line for a remote agent, through the chat send its machine takes. Returns why it did not go, or null. */
async function notifyRemoteInteraction(agent: Agent, line: string): Promise<CanvasNotNotified | null> {
  try {
    const sent = await sendRemoteChat(agent, paneSafeLine(line))
    if (sent.ok) return null
    if (sent.error === BARE_SHELL_MESSAGE) return 'at_shell'
    if (sent.error === PERMISSION_PENDING_MESSAGE || sent.error === QUESTION_PENDING_MESSAGE) return 'question_open'
    return sent.error === 'Agent session is not online' ? 'not_running' : 'failed'
  } catch {
    return 'failed'
  }
}

/**
 * Submit a canvas interaction from the UI.
 */
export async function submitInteraction(
  agentIdOrName: string,
  input: { action?: string; element?: string; canvasFile?: string; data?: Record<string, unknown> }
): Promise<ServiceResult<{ id: string; summary: string; notified: boolean; reason?: CanvasNotNotified }>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) return notFound('Agent', agentIdOrName)

  if (!input.action) return missingField('action')
  if (!input.canvasFile) return missingField('canvasFile')

  if (input.action === EDIT_REQUEST.action) {
    const request = typeof input.data?.request === 'string' ? input.data.request.trim() : ''
    if (!request) return missingField('data.request')
    if (request.length > EDIT_REQUEST.maxRequest) return invalidRequest(`The request is too long (at most ${EDIT_REQUEST.maxRequest} characters)`)
    const { text } = input.data!
    input = {
      ...input,
      element: typeof input.element === 'string' ? input.element.slice(0, EDIT_REQUEST.maxElement) : undefined,
      // request first: the line in the pane is cut
      data: { request, ...(typeof text === 'string' && text && { text: text.slice(0, EDIT_REQUEST.maxText) }) },
    }
  }

  const id = crypto.randomUUID()
  const timestamp = new Date().toISOString()
  const summary = buildSummary(input.action!, input.element, input.canvasFile, input.data)

  const interaction: CanvasInteraction = {
    id,
    timestamp,
    canvasFile: input.canvasFile!,
    action: input.action!,
    element: input.element,
    data: input.data,
    summary,
  }

  const notificationOf = (record: string) => `[CANVAS] ${input.canvasFile}: ${summary}${input.action === EDIT_REQUEST.action ? ` (full request: ${record})` : ''}`

  if (isRemoteAgent(agent)) {
    // Saved where the program reads it, on the agent's machine, then told through the remote chat
    const saved = await onRemoteCanvas(agent, c => c.saveCanvasInteraction(interaction))
    if ('status' in saved) return saved
    const reason = await notifyRemoteInteraction(agent, notificationOf(String(saved.value?.path || '')))
    return { data: { id, summary, notified: !reason, ...(reason && { reason }) }, status: 201 }
  }

  const dir = getInteractionsDir(agent.id)
  fs.mkdirSync(dir, { recursive: true })
  const fileName = `${timestamp.replace(/[:.]/g, '-')}-${id}.json`
  const record = path.join(dir, fileName)
  fs.writeFileSync(record, JSON.stringify(interaction, null, 2))

  const reason = await notifyCanvasInteraction(agent, notificationOf(record))

  return { data: { id, summary, notified: !reason, ...(reason && { reason }) }, status: 201 }
}

/**
 * List canvas interactions for an agent.
 */
export async function listInteractions(
  agentIdOrName: string,
  limit = 50
): Promise<ServiceResult<{ interactions: CanvasInteraction[] }>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) return notFound('Agent', agentIdOrName)

  if (isRemoteAgent(agent)) {
    const listed = await onRemoteCanvas(agent, c => c.canvasInteractions(limit))
    if ('status' in listed) return listed
    return { data: { interactions: remoteCanvasRecords(listed.value) }, status: 200 }
  }

  const dir = getInteractionsDir(agent.id)
  if (!fs.existsSync(dir)) {
    return { data: { interactions: [] }, status: 200 }
  }

  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().reverse()
  const interactions: CanvasInteraction[] = []

  for (const file of files.slice(0, limit)) {
    try {
      const raw = fs.readFileSync(path.join(dir, file), 'utf-8')
      interactions.push(JSON.parse(raw))
    } catch {
      // Skip malformed files
    }
  }

  return { data: { interactions }, status: 200 }
}
