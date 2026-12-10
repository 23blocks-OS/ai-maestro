'use client'

import React, { useEffect, useState, useCallback, useRef } from 'react'
import dynamic from 'next/dynamic'
import { pageMessage } from '@/lib/canvas-page'
import { isA2uiFile, actionToInteraction, type A2uiAction } from '@/lib/a2ui-canvas'
import {
  PanelTop,
  RefreshCw,
  FileCode2,
  AlertCircle,
  Clock,
  Tag,
  Pencil,
} from 'lucide-react'

// A2UI pages (F114): the renderer loads only when one is opened
const A2uiCanvasView = dynamic(() => import('./canvas/A2uiCanvasView'), { ssr: false })

interface CanvasFile {
  name: string
  path: string
  size: number
  modifiedAt: string
  tags?: string[] // AAP page tags; missing from hosts that predate them
}

interface CanvasPanelProps {
  agentId: string
  hostUrl?: string
  isActive?: boolean
}

/** Why the agent was not told about a click (CanvasNotNotified), in words. */
const NOT_NOTIFIED: Record<string, string> = {
  not_running: 'it is not running',
  at_shell: 'its terminal is at a shell prompt, with no agent running',
  question_open: 'it has a question open',
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 60_000) return 'just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
  return d.toLocaleDateString()
}

export default function CanvasPanel({ agentId, hostUrl, isActive = false }: CanvasPanelProps) {
  const [files, setFiles] = useState<CanvasFile[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedFile, setSelectedFile] = useState<CanvasFile | null>(null)
  const [iframeUrl, setIframeUrl] = useState<string | null>(null)
  const [a2uiText, setA2uiText] = useState<string | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const prevBlobUrl = useRef<string | null>(null)
  const baseUrl = hostUrl || ''
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [tagDraft, setTagDraft] = useState<string | null>(null) // non-null while editing the open page's tags
  const [savingTags, setSavingTags] = useState(false)

  // Every tag in use, case-insensitive, first spelling wins
  const allTags = Array.from(new Map(files.flatMap(f => f.tags || []).map(t => [t.toLowerCase(), t] as const)).values())
    .sort((a, b) => a.localeCompare(b))
  const shownFiles = tagFilter
    ? files.filter(f => (f.tags || []).some(t => t.toLowerCase() === tagFilter.toLowerCase()))
    : files

  const saveTags = useCallback(async (file: CanvasFile, draft: string) => {
    setSavingTags(true)
    setError(null)
    try {
      const tags = draft.split(',').map(t => t.trim()).filter(Boolean)
      const response = await fetch(`${baseUrl}/api/agents/${agentId}/canvas/tags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: file.path, tags }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setError(data?.message || `Failed to save tags (${response.status})`)
        return
      }
      const saved: string[] = data?.tags || tags
      setFiles(prev => prev.map(f => (f.path === file.path ? { ...f, tags: saved } : f)))
      setSelectedFile(prev => (prev?.path === file.path ? { ...prev, tags: saved } : prev))
      setTagDraft(null)
    } catch {
      setError('Failed to save tags')
    } finally {
      setSavingTags(false)
    }
  }, [agentId, baseUrl])

  const fetchFiles = useCallback(async () => {
    if (!agentId) return

    setLoading(true)
    setError(null)
    try {
      const response = await fetch(`${baseUrl}/api/agents/${agentId}/canvas`)
      const data = await response.json()
      if (data.files) {
        setFiles(data.files)
      } else if (data.error) {
        setError(data.message || 'Failed to load canvas files')
      }
    } catch (err) {
      setError('Failed to connect to server')
    } finally {
      setLoading(false)
    }
  }, [agentId, baseUrl])

  useEffect(() => {
    if (!agentId || !isActive) return
    fetchFiles()
  }, [agentId, isActive, fetchFiles])

  // Cleanup blob URLs
  useEffect(() => {
    return () => {
      if (prevBlobUrl.current) {
        URL.revokeObjectURL(prevBlobUrl.current)
      }
    }
  }, [])

  // One path for every canvas interaction: HTML pages (maestro.send) and A2UI actions
  const postInteraction = useCallback((body: { canvasFile: string; action: string; element?: string | null; data?: unknown }) => {
    if (!agentId) return
    setNotice(null)
    fetch(`${baseUrl}/api/agents/${agentId}/canvas/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async response => {
      const result = await response.json()
      if (result.notified === false) {
        setNotice(`Saved, but the agent was not told: ${NOT_NOTIFIED[result.reason] || 'its terminal could not be reached'}.`)
      }
    }).catch(() => {
      // Fire-and-forget
    })
  }, [agentId, baseUrl])

  // Listen for canvas interaction postMessages from the iframe
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = pageMessage(event, frameRef.current)
      if (message?.type !== 'canvas:interaction' || !selectedFile) return
      const { action, element, data } = message
      postInteraction({ canvasFile: selectedFile.path, action, element, data })
    }

    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [selectedFile, postInteraction])

  const openFile = useCallback(async (file: CanvasFile) => {
    setSelectedFile(file)
    setTagDraft(null)
    setNotice(null)
    setLoadingFile(true)
    setError(null)

    try {
      const response = await fetch(
        `${baseUrl}/api/agents/${agentId}/canvas?file=${encodeURIComponent(file.path)}`
      )

      if (!response.ok) {
        const data = await response.json().catch(() => null)
        setError(data?.message || `Failed to load file (${response.status})`)
        setLoadingFile(false)
        return
      }

      const html = await response.text()
      if (isA2uiFile(file.path)) {
        setA2uiText(html)
        return
      }
      setA2uiText(null)

      // Revoke previous blob URL
      if (prevBlobUrl.current) {
        URL.revokeObjectURL(prevBlobUrl.current)
      }

      // Inject maestro bridge script for canvas interactions
      const bridgeScript = `<script>
window.maestro = {
  send: function(action, element, data) {
    window.parent.postMessage({
      type: 'canvas:interaction',
      action: action,
      element: element || null,
      data: data || null
    }, '*');
  }
};
</script>`
      const injectedHtml = html.includes('<head>')
        ? html.replace('<head>', '<head>' + bridgeScript)
        : bridgeScript + html

      const blob = new Blob([injectedHtml], { type: 'text/html' })
      const url = URL.createObjectURL(blob)
      prevBlobUrl.current = url
      setIframeUrl(url)
    } catch (err) {
      setError('Failed to load file')
    } finally {
      setLoadingFile(false)
    }
  }, [agentId, baseUrl])

  if (!agentId) {
    return (
      <div className="h-full flex items-center justify-center text-gray-500">
        <div className="text-center">
          <AlertCircle className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>No agent selected</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 h-full w-full flex flex-col bg-gray-900 text-gray-100 overflow-hidden">
      {/* Header */}
      <div className="flex-shrink-0 border-b border-gray-800 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <PanelTop className="w-5 h-5 text-cyan-400" />
          <h2 className="text-lg font-semibold">Canvas</h2>
          {files.length > 0 && (
            <span className="text-xs text-gray-500 bg-gray-800 px-2 py-0.5 rounded">
              {files.length} file{files.length !== 1 ? 's' : ''}
            </span>
          )}
        </div>
        <button
          onClick={fetchFiles}
          className="p-1.5 hover:bg-gray-800 rounded transition-colors"
          title="Refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Tag filter */}
      {allTags.length > 0 && (
        <div className="flex-shrink-0 border-b border-gray-800 px-4 py-2 flex items-center gap-1.5 flex-wrap">
          <Tag className="w-3.5 h-3.5 text-gray-500" />
          <button
            onClick={() => setTagFilter(null)}
            className={`text-xs px-2 py-0.5 rounded ${!tagFilter ? 'bg-cyan-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-gray-200'}`}
          >
            All
          </button>
          {allTags.map(tag => {
            const active = tagFilter?.toLowerCase() === tag.toLowerCase()
            return (
              <button
                key={tag}
                onClick={() => setTagFilter(active ? null : tag)}
                className={`text-xs px-2 py-0.5 rounded ${active ? 'bg-cyan-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-gray-200'}`}
              >
                {tag}
              </button>
            )
          })}
        </div>
      )}

      {notice && (
        <div role="status" className="flex-shrink-0 mx-4 mt-3 p-3 bg-amber-900/30 border border-amber-800 rounded-lg flex items-center gap-2 text-amber-300 text-sm">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span className="flex-1">{notice}</span>
          <button onClick={() => setNotice(null)} className="px-2 py-0.5 rounded hover:bg-amber-900/50">Dismiss</button>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="flex-shrink-0 mx-4 mt-3 p-3 bg-red-900/30 border border-red-800 rounded-lg flex items-center gap-2 text-red-400 text-sm">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 overflow-hidden flex min-h-0">
        {loading ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="flex items-center gap-2 text-gray-400">
              <RefreshCw className="w-5 h-5 animate-spin" />
              <span>Loading canvas files...</span>
            </div>
          </div>
        ) : files.length === 0 ? (
          /* Empty state */
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center max-w-md">
              <PanelTop className="w-16 h-16 mx-auto mb-4 text-gray-600" />
              <h3 className="text-lg font-medium mb-2">No canvas files yet</h3>
              <p className="text-gray-400 text-sm">
                Agents can write self-contained HTML files, or A2UI pages (.a2ui.json), to their canvas directory for viewing here.
              </p>
              <code className="block mt-3 text-xs text-gray-500 bg-gray-800 px-3 py-2 rounded">
                ~/.aimaestro/agents/$AIM_AGENT_ID/canvas/
              </code>
              <p className="text-gray-500 text-xs mt-3">
                HTML must be self-contained (inline styles, base64 images). Relative asset paths are not supported.
              </p>
            </div>
          </div>
        ) : (
          /* Split view: file list + iframe */
          <>
            {/* File list sidebar */}
            <div className="w-60 flex-shrink-0 border-r border-gray-800 overflow-y-auto">
              {shownFiles.map((file) => (
                <button
                  key={file.path}
                  onClick={() => openFile(file)}
                  className={`w-full flex items-start gap-2 px-3 py-2.5 text-left hover:bg-gray-800 transition-colors ${
                    selectedFile?.path === file.path ? 'bg-gray-800 border-l-2 border-cyan-500' : ''
                  }`}
                >
                  <FileCode2 className="w-4 h-4 text-cyan-400 flex-shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm truncate">{file.name}</div>
                    {file.path !== file.name && (
                      <div className="text-xs text-gray-500 truncate">{file.path}</div>
                    )}
                    <div className="flex items-center gap-2 text-xs text-gray-500 mt-0.5">
                      <span>{formatFileSize(file.size)}</span>
                      <span className="flex items-center gap-0.5">
                        <Clock className="w-3 h-3" />
                        {formatDate(file.modifiedAt)}
                      </span>
                    </div>
                    {file.tags && file.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {file.tags.map(tag => (
                          <span key={tag} className="text-[10px] leading-4 px-1.5 rounded bg-gray-800 text-cyan-300">{tag}</span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>

            {/* Preview area: tags bar, then the page */}
            <div className="flex-1 flex flex-col min-w-0">
              {selectedFile && files.some(f => f.path === selectedFile.path) && (
                <div className="flex-shrink-0 border-b border-gray-800 px-3 py-1.5 flex items-center gap-2 text-xs">
                  <Tag className="w-3.5 h-3.5 text-gray-500 flex-shrink-0" />
                  {tagDraft !== null ? (
                    <form
                      className="flex-1 flex items-center gap-2"
                      onSubmit={(e) => { e.preventDefault(); saveTags(selectedFile, tagDraft) }}
                    >
                      <input
                        autoFocus
                        value={tagDraft}
                        onChange={(e) => setTagDraft(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Escape') setTagDraft(null) }}
                        placeholder="report, weekly"
                        aria-label="Tags, separated by commas"
                        className="flex-1 min-w-0 bg-gray-800 border border-gray-700 rounded px-2 py-1 text-gray-100 focus:outline-none focus:border-cyan-500"
                      />
                      <button type="submit" disabled={savingTags} className="px-2 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50">
                        {savingTags ? 'Saving...' : 'Save'}
                      </button>
                      <button type="button" onClick={() => setTagDraft(null)} className="px-2 py-1 rounded text-gray-400 hover:text-gray-200">
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <>
                      <div className="flex-1 flex flex-wrap gap-1 min-w-0">
                        {(selectedFile.tags || []).length > 0
                          ? selectedFile.tags!.map(tag => (
                              <span key={tag} className="px-1.5 rounded bg-gray-800 text-cyan-300">{tag}</span>
                            ))
                          : <span className="text-gray-500">No tags</span>}
                      </div>
                      {/\.a2ui\.jsonl$/i.test(selectedFile.path) ? (
                        <span className="text-gray-500" title="A2UI JSONL pages have no place for tags">Tags not editable</span>
                      ) : (
                        <button
                          onClick={() => setTagDraft((selectedFile.tags || []).join(', '))}
                          className="flex items-center gap-1 px-2 py-1 rounded text-gray-400 hover:text-gray-200 hover:bg-gray-800"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit tags
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            <div className="flex-1 flex items-center justify-center min-h-0">
              {loadingFile ? (
                <div className="flex items-center gap-2 text-gray-400">
                  <RefreshCw className="w-5 h-5 animate-spin" />
                  <span>Loading...</span>
                </div>
              ) : selectedFile && a2uiText !== null && isA2uiFile(selectedFile.path) ? (
                <A2uiCanvasView
                  key={selectedFile.path + selectedFile.modifiedAt}
                  text={a2uiText}
                  fileName={selectedFile.path}
                  onAction={(a: A2uiAction) => postInteraction(actionToInteraction(selectedFile.path, a))}
                />
              ) : iframeUrl ? (
                <iframe
                  ref={frameRef}
                  src={iframeUrl}
                  sandbox="allow-scripts"
                  className="w-full h-full border-0 bg-white rounded"
                />
              ) : (
                <div className="text-center text-gray-500">
                  <FileCode2 className="w-12 h-12 mx-auto mb-4 opacity-50" />
                  <p>Select a file to preview</p>
                </div>
              )}
            </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
