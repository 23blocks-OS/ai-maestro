'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { getT } from '@/lib/i18n'
import { useKeepScrollOnPrepend } from '@/hooks/useKeepScrollOnPrepend'

/** Messages asked for per page */
export const CONVERSATION_PAGE = 100

/**
 * A parsed conversation (POST /api/conversations/parse), newest page first, older pages added on
 * scroll-up or loadOlder(). A host without paging answers with every message and no nextCursor:
 * that is shown whole. `onPrepend` gets the number of messages added above, for index-keyed state.
 */
export function useConversationPages<M, Meta>(
  parseUrl: string,
  conversationFile: string,
  scrollRef: RefObject<HTMLDivElement | null>,
  onPrepend?: (count: number) => void,
) {
  const [messages, setMessages] = useState<M[]>([])
  const [metadata, setMetadata] = useState<Meta | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const generation = useRef(0) // a page that answers an earlier conversation is dropped
  const busy = useRef(false)
  const cursorGen = useRef(-1) // the load the cursor belongs to; an older one never pages a newer file
  const [olderFailed, setOlderFailed] = useState(false)
  const toBottom = useRef(false)
  const keepScroll = useKeepScrollOnPrepend(scrollRef, messages)

  const fetchPage = useCallback(async (from: string | null) => {
    const response = await fetch(parseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationFile, limit: CONVERSATION_PAGE, ...(from ? { cursor: from } : {}) }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || data.error || getT()('Failed to load conversation ({status})', { status: response.status }))
    if (!data.success) throw new Error(data.message || data.error || getT()('Failed to parse conversation'))
    return data
  }, [parseUrl, conversationFile])

  const load = useCallback(async () => {
    const gen = ++generation.current
    setLoading(true)
    setError(null)
    setCursor(null)
    setOlderFailed(false)
    try {
      const data = await fetchPage(null)
      if (gen !== generation.current) return
      toBottom.current = true
      cursorGen.current = gen
      setMessages(data.messages || [])
      setMetadata(data.metadata || null)
      setCursor(data.hasMore && data.nextCursor ? data.nextCursor : null)
    } catch (err) {
      if (gen === generation.current) setError(err instanceof Error ? err.message : getT()('Unknown error'))
    } finally {
      if (gen === generation.current) setLoading(false)
    }
  }, [fetchPage])

  useEffect(() => { load() }, [load])

  const loadOlder = useCallback(async () => {
    const gen = generation.current
    if (!cursor || busy.current || cursorGen.current !== gen) return
    busy.current = true
    setLoadingOlder(true)
    setOlderFailed(false)
    try {
      const data = await fetchPage(cursor)
      if (gen !== generation.current) return
      const older: M[] = data.messages || []
      keepScroll()
      setMessages(prev => [...older, ...prev])
      onPrepend?.(older.length)
      setCursor(data.hasMore && data.nextCursor ? data.nextCursor : null)
    } catch (err) {
      console.error('[Conversation] Older page failed:', err)
      if (gen === generation.current) setOlderFailed(true) // the cursor stays for the button; scrolling stops retrying
    } finally {
      busy.current = false
      setLoadingOlder(false)
    }
  }, [cursor, fetchPage, keepScroll, onPrepend])

  // The newest page opens at its end, where the conversation is now
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (loading || !toBottom.current || !el) return
    el.scrollTop = el.scrollHeight
    toBottom.current = false
  }, [loading, messages, scrollRef])

  // Near the top: fetch the page before
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !cursor || olderFailed) return
    const onScroll = () => { if (el.scrollTop < 200) loadOlder() }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [cursor, loadOlder, scrollRef, olderFailed])

  return { messages, metadata, loading, error, hasMore: !!cursor, loadingOlder, loadOlder, reload: load }
}
