'use client'

import { serverText } from '@/lib/server-text'
import React, { useEffect, useState, useCallback, useRef } from 'react'
import dynamic from 'next/dynamic'
import { pageMessage, injectScript, downloadablePage, canvasLink, printHeight, pickedPart, BRIDGE_SCRIPT, EDIT_REQUEST, PICK_STYLE, type PickedPart } from '@/lib/canvas-page'
import { isA2uiFile, actionToInteraction, type A2uiAction } from '@/lib/a2ui-canvas'
import {
  PanelTop,
  RefreshCw,
  FileCode2,
  AlertCircle,
  Clock,
  Tag,
  Pencil,
  Expand,
  Maximize,
  Link2,
  Check,
  Download,
  Printer,
  MessageSquarePlus,
  FolderDown,
  X,
} from 'lucide-react'
import { getT, msg, useT } from '@/lib/i18n'
import { copyText } from '@/lib/copy-text'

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
  hostId?: string
  isActive?: boolean
  /** Show this page alone, with no list (the /canvas address) */
  onlyFile?: string
}

/** Why the agent was not told about a click (CanvasNotNotified), in words. */
const NOT_NOTIFIED: Record<string, string> = {
  not_running: msg('it is not running'),
  at_shell: msg('its terminal is at a shell prompt, with no agent running'),
  question_open: msg('it has a question open'),
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatDate(iso: string): string {
  const t = getT()
  const d = new Date(iso)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 60_000) return t('just now')
  if (diff < 3_600_000) return t('{n}m ago', { n: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t('{n}h ago', { n: Math.floor(diff / 3_600_000) })
  return d.toLocaleDateString(t.locale())
}

export default function CanvasPanel({ agentId, hostUrl, hostId, isActive = false, onlyFile }: CanvasPanelProps) {
  const t = useT()
  const [files, setFiles] = useState<CanvasFile[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [asking, setAsking] = useState(false) // asking for a change: a click on the page picks a part
  const [picked, setPicked] = useState<PickedPart | null>(null)
  const [request, setRequest] = useState('')
  const [sending, setSending] = useState(false)
  const requestRef = useRef<HTMLTextAreaElement>(null)
  const [loading, setLoading] = useState(true)
  const [selectedFile, setSelectedFile] = useState<CanvasFile | null>(null)
  const [iframeUrl, setIframeUrl] = useState<string | null>(null)
  const [pageText, setPageText] = useState<string | null>(null) // the open page's file, as the agent wrote it
  const [loadingFile, setLoadingFile] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const prevBlobUrl = useRef<string | null>(null)
  const baseUrl = hostUrl || ''
  const [fullPage, setFullPage] = useState(false)
  const alone = fullPage || !!onlyFile
  const rootRef = useRef<HTMLDivElement>(null)
  const pageBoxRef = useRef<HTMLDivElement>(null)
  const openCount = useRef(0)
  const [copied, setCopied] = useState(false)
  const [canFullscreen, setCanFullscreen] = useState(false)
  useEffect(() => setCanFullscreen(!!document.fullscreenEnabled), []) // false on an iPhone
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
        setError(data?.message || getT()('Failed to save tags ({status})', { status: response.status }))
        return
      }
      const saved: string[] = data?.tags || tags
      setFiles(prev => prev.map(f => (f.path === file.path ? { ...f, tags: saved } : f)))
      setSelectedFile(prev => (prev?.path === file.path ? { ...prev, tags: saved } : prev))
      setTagDraft(null)
    } catch {
      setError(getT()('Failed to save tags'))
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
        setFiles([])
        setError(data.message || getT()('Failed to load canvas files'))
      }
    } catch (err) {
      setError(getT()('Failed to connect to server'))
    } finally {
      setLoading(false)
    }
  }, [agentId, baseUrl])

  useEffect(() => {
    if (!agentId || !isActive) return
    if (!onlyFile) fetchFiles()
  }, [agentId, isActive, onlyFile, fetchFiles])

  // Cleanup blob URLs
  useEffect(() => {
    return () => {
      if (prevBlobUrl.current) {
        URL.revokeObjectURL(prevBlobUrl.current)
      }
    }
  }, [])

  // One path for every canvas interaction: HTML pages (maestro.send) and A2UI actions
  // Resolves to null when the host did not take it.
  const postInteraction = useCallback((body: { canvasFile: string; action: string; element?: string | null; data?: unknown }) => {
    setNotice(null)
    return fetch(`${baseUrl}/api/agents/${agentId}/canvas/interactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async response => {
      const result: { notified?: boolean; reason?: string } = await response.json()
      if (!response.ok) return null
      if (result.notified === false) {
        setNotice(getT()('Saved, but the agent was not told: {reason}.', { reason: getT()(NOT_NOTIFIED[result.reason || ''] || msg('its terminal could not be reached')) }))
      }
      return result
    }).catch(() => null)
  }, [agentId, baseUrl])

  // Listen for canvas interaction postMessages from the iframe
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      const message = pageMessage(event, frameRef.current)
      if (!message || !selectedFile) return
      if (asking && message.type === 'canvas:picked') pick(pickedPart(message))
      if (message.type === 'canvas:pick-cancel') setAsking(false)
      if (message.type !== 'canvas:interaction') return
      const { action, element, data } = message
      if (action === EDIT_REQUEST.action) return // only a person asks for a change, with the box below the page
      postInteraction({ canvasFile: selectedFile.path, action, element, data })
    }

    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [selectedFile, postInteraction, asking])

  const pick = (part: PickedPart) => {
    setPicked(part)
    requestRef.current?.focus()
  }

  // Tell the page's script when a click picks a part
  const tellPage = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage({ type: 'canvas:pick', on: asking }, '*')
  }, [asking])
  useEffect(() => {
    tellPage()
    if (!asking) { setPicked(null); setRequest('') }
  }, [asking, tellPage])

  const sendRequest = async (file: CanvasFile) => {
    setSending(true)
    setError(null)
    const result = await postInteraction({
      canvasFile: file.path,
      action: EDIT_REQUEST.action,
      element: picked?.element,
      data: { request: request.trim(), ...(picked?.text && { text: picked.text }) },
    })
    setSending(false)
    if (!result) {
      setError(t('The request could not be sent. Your text is still here.'))
      return
    }
    setAsking(false)
    if (result.notified !== false) setNotice(t('Sent to the agent. Refresh when it has changed the page.'))
  }

  const openFile = useCallback(async (file: CanvasFile) => {
    const count = ++openCount.current // a slower answer for a page opened before is dropped
    setSelectedFile(file)
    setTagDraft(null)
    setNotice(null)
    setAsking(false)
    setLoadingFile(true)
    setError(null)
    setPageText(null)
    setIframeUrl(null)

    try {
      const response = await fetch(
        `${baseUrl}/api/agents/${agentId}/canvas?file=${encodeURIComponent(file.path)}`
      )

      if (!response.ok) {
        const data = await response.json().catch(() => null)
        if (count === openCount.current) setError(data?.message || getT()('Failed to load file ({status})', { status: response.status }))
        return
      }

      const html = await response.text()
      if (count !== openCount.current) return
      setPageText(html)
      if (isA2uiFile(file.path)) return

      // Revoke previous blob URL
      if (prevBlobUrl.current) {
        URL.revokeObjectURL(prevBlobUrl.current)
      }

      const blob = new Blob([injectScript(html, BRIDGE_SCRIPT)], { type: 'text/html' })
      const url = URL.createObjectURL(blob)
      prevBlobUrl.current = url
      setIframeUrl(url)
    } catch (err) {
      if (count === openCount.current) setError(getT()('Failed to load file'))
    } finally {
      if (count === openCount.current) setLoadingFile(false)
    }
  }, [agentId, baseUrl])

  useEffect(() => {
    if (onlyFile) openFile({ name: onlyFile.split('/').pop()!, path: onlyFile, size: 0, modifiedAt: '' })
  }, [onlyFile, openFile])

  // Esc leaves asking for a change, then full page. Inside the page the iframe has the keyboard, so the button in the corner is always there.
  useEffect(() => {
    if (!fullPage && !asking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (asking) setAsking(false)
      else setFullPage(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullPage, asking])

  const copyLink = async (file: CanvasFile) => {
    const link = window.location.origin + canvasLink(agentId, hostId, file.path)
    try {
      await copyText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      window.prompt(t('Copy this link'), link) // the browser refused to copy
    }
  }

  const publish = async (file: CanvasFile, overwrite = false) => {
    setError(null)
    setNotice(null)
    try {
      const response = await fetch(`${baseUrl}/api/agents/${agentId}/canvas/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: file.path, overwrite }),
      })
      const result = await response.json().catch(() => null)
      if (response.ok && result) setNotice(t('Saved to {path}. It is not committed.', { path: result.path }))
      else if (response.status === 409 && !overwrite) {
        if (window.confirm(t('{reason}. Replace it?', { reason: result?.message || t('The file already exists') }))) await publish(file, true)
      } else setError(result?.message || t('Failed to save to the project ({status})', { status: response.status }))
    } catch {
      setError(t('Failed to save to the project'))
    }
  }

  const download = (file: CanvasFile, text: string) => {
    const a2ui = isA2uiFile(file.path)
    const url = URL.createObjectURL(new Blob([a2ui ? text : downloadablePage(text)], { type: a2ui ? 'application/json' : 'text/html' }))
    const link = document.createElement('a')
    link.href = url
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  // Print the whole page. The sandboxed frame cannot print itself: it is sized to its content, and the dashboard prints
  // with everything else hidden (the data-canvas-print rules in globals.css).
  const print = async () => {
    const page = pageBoxRef.current?.firstElementChild as HTMLElement | null
    if (!page || page.hasAttribute('data-canvas-print')) return
    const frame = frameRef.current
    page.setAttribute('data-canvas-print', 'page') // the width of the paper, so the frame reports the right height
    if (frame) {
      const height = await new Promise<number | null>(resolve => {
        const finish = (h: number | null) => { window.removeEventListener('message', answer); clearTimeout(timer); resolve(h) }
        const answer = (event: MessageEvent) => {
          const message = pageMessage(event, frame)
          if (message?.type === 'canvas:height') finish(printHeight(message.height))
        }
        const timer = setTimeout(() => finish(null), 2000) // a page whose scripts are broken prints at the size it has
        window.addEventListener('message', answer)
        frame.contentWindow?.postMessage({ type: 'canvas:measure' }, '*')
      })
      frame.style.height = `${height ?? frame.clientHeight}px`
      await new Promise(resolve => setTimeout(resolve, 200)) // charts redraw at the new size
    }
    const around: HTMLElement[] = []
    for (let el = page.parentElement; el; el = el.parentElement) { el.setAttribute('data-canvas-print', 'around'); around.push(el) }
    window.addEventListener('afterprint', () => {
      for (const el of [page, ...around]) el.removeAttribute('data-canvas-print')
      page.style.height = ''
    }, { once: true })
    window.print()
  }

  if (!agentId) {
    return (
      <div className="h-full flex items-center justify-center text-gray-500">
        <div className="text-center">
          <AlertCircle className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>{t('No agent selected')}</p>
        </div>
      </div>
    )
  }

  const actionClass = 'p-1.5 rounded text-gray-400 hover:text-gray-100 hover:bg-gray-800 flex items-center justify-center'
  const pageActions = selectedFile && pageText !== null && (
    <div className="flex items-center gap-0.5" role="toolbar" aria-label={t('Page')}>
      <button
        onClick={() => setAsking(!asking)}
        aria-pressed={asking}
        className={`${actionClass} ${asking ? 'bg-gray-800 text-cyan-300' : ''}`}
        title={t('Ask for a change')}
        aria-label={t('Ask for a change')}
      >
        <MessageSquarePlus className="w-4 h-4" />
      </button>
      <button onClick={() => copyLink(selectedFile)} className={actionClass} title={t('Copy link')} aria-label={t('Copy link')}>
        {copied ? <Check className="w-4 h-4 text-green-400" /> : <Link2 className="w-4 h-4" />}
      </button>
      <button onClick={() => download(selectedFile, pageText)} className={actionClass} title={t('Download')} aria-label={t('Download')}>
        <Download className="w-4 h-4" />
      </button>
      <button onClick={() => publish(selectedFile)} className={actionClass} title={t('Save to project')} aria-label={t('Save to project')}>
        <FolderDown className="w-4 h-4" />
      </button>
      <button onClick={print} className={actionClass} title={t('Print or save as PDF')} aria-label={t('Print or save as PDF')}>
        <Printer className="w-4 h-4" />
      </button>
      {canFullscreen && (
        <button
          onClick={() => (document.fullscreenElement ? document.exitFullscreen() : rootRef.current?.requestFullscreen())?.catch(() => {})}
          className={actionClass}
          title={t('Full screen in the browser')}
          aria-label={t('Full screen in the browser')}
        >
          <Maximize className="w-4 h-4" />
        </button>
      )}
      {!onlyFile && !fullPage && (
        <button onClick={() => setFullPage(true)} className={actionClass} title={t('Show only this page')} aria-label={t('Show only this page')}>
          <Expand className="w-4 h-4" />
        </button>
      )}
    </div>
  )

  return (
    <div ref={rootRef} className={`${fullPage ? 'fixed inset-0 z-[100]' : 'flex-1 h-full w-full'} flex flex-col bg-gray-900 text-gray-100 overflow-hidden`}>
      {/* Header */}
      {!alone && <div className="flex-shrink-0 border-b border-gray-800 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <PanelTop className="w-5 h-5 text-cyan-400" />
          <h2 className="text-lg font-semibold">{t('Canvas')}</h2>
          {files.length > 0 && (
            <span className="text-xs text-gray-500 bg-gray-800 px-2 py-0.5 rounded">
              {t.n(files.length, '{n} file', '{n} files')}
            </span>
          )}
        </div>
        <button
          onClick={fetchFiles}
          className="p-1.5 hover:bg-gray-800 rounded transition-colors"
          title={t('Refresh')}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>}

      {/* Tag filter */}
      {!alone && allTags.length > 0 && (
        <div className="flex-shrink-0 border-b border-gray-800 px-4 py-2 flex items-center gap-1.5 flex-wrap">
          <Tag className="w-3.5 h-3.5 text-gray-500" />
          <button
            onClick={() => setTagFilter(null)}
            className={`text-xs px-2 py-0.5 rounded ${!tagFilter ? 'bg-cyan-600 text-white' : 'bg-gray-800 text-gray-400 hover:text-gray-200'}`}
          >
            {t('All')}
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
          <span className="flex-1">{serverText(notice)}</span>
          <button onClick={() => setNotice(null)} className="px-2 py-0.5 rounded hover:bg-amber-900/50">{t('Dismiss')}</button>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="flex-shrink-0 mx-4 mt-3 p-3 bg-red-900/30 border border-red-800 rounded-lg flex items-center gap-2 text-red-400 text-sm">
          <AlertCircle className="w-4 h-4 flex-shrink-0" />
          <span>{serverText(error)}</span>
        </div>
      )}

      {(fullPage || (alone && pageActions)) && (
        // a row of its own: over the page it would cover the page's own buttons
        <div className="flex-shrink-0 flex justify-end px-2 py-1 border-b border-gray-800">
          {pageActions}
          {fullPage && (
            <button onClick={() => setFullPage(false)} className={actionClass} title={t('Back to the list (Esc)')} aria-label={t('Back to the list')}>
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 overflow-hidden flex min-h-0">
        {loading && !onlyFile ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="flex items-center gap-2 text-gray-400">
              <RefreshCw className="w-5 h-5 animate-spin" />
              <span>{t('Loading canvas files...')}</span>
            </div>
          </div>
        ) : files.length === 0 && !onlyFile && error ? (
          /* The list was not read: the error above says why, and nothing claims the canvas is empty */
          <div className="flex-1" />
        ) : files.length === 0 && !onlyFile ? (
          /* Empty state */
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center max-w-md">
              <PanelTop className="w-16 h-16 mx-auto mb-4 text-gray-600" />
              <h3 className="text-lg font-medium mb-2">{t('No canvas files yet')}</h3>
              <p className="text-gray-400 text-sm">
                {t('Agents can write self-contained HTML files, or A2UI pages (.a2ui.json), to their canvas directory for viewing here.')}
              </p>
              <code className="block mt-3 text-xs text-gray-500 bg-gray-800 px-3 py-2 rounded">
                ~/.aimaestro/agents/$AIM_AGENT_ID/canvas/
              </code>
              <p className="text-gray-500 text-xs mt-3">
                {t('HTML must be self-contained (inline styles, base64 images). Relative asset paths are not supported.')}
              </p>
            </div>
          </div>
        ) : (
          /* Split view: file list + iframe */
          <>
            {/* File list sidebar */}
            {!alone && <div className="w-60 flex-shrink-0 border-r border-gray-800 overflow-y-auto">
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
            </div>}

            {/* Preview area: tags bar, then the page */}
            <div className="flex-1 flex flex-col min-w-0">
              {!alone && selectedFile && files.some(f => f.path === selectedFile.path) && (
                <div className="flex-shrink-0 border-b border-gray-800 px-3 py-1.5 flex flex-wrap items-center gap-2 text-xs">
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
                        placeholder={t('report, weekly')}
                        aria-label={t('Tags, separated by commas')}
                        className="flex-1 min-w-0 bg-gray-800 border border-gray-700 rounded px-2 py-1 text-gray-100 focus:outline-none focus:border-cyan-500"
                      />
                      <button type="submit" disabled={savingTags} className="px-2 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50">
                        {savingTags ? t('Saving...') : t('Save')}
                      </button>
                      <button type="button" onClick={() => setTagDraft(null)} className="px-2 py-1 rounded text-gray-400 hover:text-gray-200">
                        {t('Cancel')}
                      </button>
                    </form>
                  ) : (
                    <>
                      <div className="flex-1 flex flex-wrap gap-1 min-w-0">
                        {(selectedFile.tags || []).length > 0
                          ? selectedFile.tags!.map(tag => (
                              <span key={tag} className="px-1.5 rounded bg-gray-800 text-cyan-300">{tag}</span>
                            ))
                          : <span className="text-gray-500">{t('No tags')}</span>}
                      </div>
                      {/\.a2ui\.jsonl$/i.test(selectedFile.path) ? (
                        <span className="text-gray-500" title={t('A2UI JSONL pages have no place for tags')}>{t('Tags not editable')}</span>
                      ) : (
                        <button
                          onClick={() => setTagDraft((selectedFile.tags || []).join(', '))}
                          className="flex items-center gap-1 px-2 py-1 rounded text-gray-400 hover:text-gray-200 hover:bg-gray-800"
                        >
                          <Pencil className="w-3 h-3" />
                          {t('Edit tags')}
                        </button>
                      )}
                    </>
                  )}
                  {pageActions}
                </div>
              )}
            <div
              ref={pageBoxRef}
              className="flex-1 flex items-center justify-center min-h-0"
              onClickCapture={e => {
                // an A2UI page has no frame, so no script in it: pick here. The buttons around the page are outside this box
                if (!asking || !selectedFile || !isA2uiFile(selectedFile.path)) return
                e.preventDefault()
                e.stopPropagation()
                const el = e.target as HTMLElement
                pick(pickedPart({ element: el.tagName.toLowerCase(), text: el.innerText }))
              }}
            >
              {loadingFile ? (
                <div className="flex items-center gap-2 text-gray-400">
                  <RefreshCw className="w-5 h-5 animate-spin" />
                  <span>{t('Loading...')}</span>
                </div>
              ) : selectedFile && pageText !== null && isA2uiFile(selectedFile.path) ? (
                <A2uiCanvasView
                  key={selectedFile.path + selectedFile.modifiedAt}
                  text={pageText}
                  fileName={selectedFile.path}
                  onAction={(a: A2uiAction) => { if (a.name !== EDIT_REQUEST.action) postInteraction(actionToInteraction(selectedFile.path, a)) }}
                />
              ) : iframeUrl ? (
                <iframe
                  ref={frameRef}
                  title={selectedFile?.name}
                  onLoad={tellPage}
                  src={iframeUrl}
                  sandbox="allow-scripts"
                  className="w-full h-full border-0 bg-white rounded"
                />
              ) : (
                <div className="text-center text-gray-500">
                  <FileCode2 className="w-12 h-12 mx-auto mb-4 opacity-50" />
                  <p>{t('Select a file to preview')}</p>
                </div>
              )}
            </div>
              {asking && selectedFile && (
                <form
                  className="flex-shrink-0 border-t border-gray-800 p-3 flex flex-col gap-2 text-sm"
                  onSubmit={e => { e.preventDefault(); sendRequest(selectedFile) }}
                >
                  {isA2uiFile(selectedFile.path) && <style>{`[data-testid="a2ui-canvas"] { ${PICK_STYLE.replace('body *', '*')} }`}</style>}
                  {picked ? (
                    <div className="flex items-start gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="text-xs text-gray-500 font-mono break-all">{picked.element}</div>
                        <div className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-cyan-300">{picked.text || t('This part has no text')}</div>
                      </div>
                      <button type="button" onClick={() => setPicked(null)} className="px-2 py-1 rounded text-xs text-gray-400 hover:text-gray-200 hover:bg-gray-800">{t('Whole page')}</button>
                    </div>
                  ) : (
                    <p className="text-gray-400">{t('Click the part of the page to change, or ask about the whole page.')}</p>
                  )}
                  <textarea
                    ref={requestRef}
                    autoFocus
                    rows={2}
                    value={request}
                    maxLength={EDIT_REQUEST.maxRequest}
                    onChange={e => setRequest(e.target.value)}
                    placeholder={t('What should change?')}
                    aria-label={t('What should change?')}
                    className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-gray-100 focus:outline-none focus:border-cyan-500"
                  />
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setAsking(false)} className="px-3 py-1 rounded text-gray-400 hover:text-gray-200">{t('Cancel')}</button>
                    <button type="submit" disabled={sending || !request.trim()} className="px-3 py-1 rounded bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50">
                      {sending ? t('Sending...') : t('Send to the agent')}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
