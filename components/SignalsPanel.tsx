'use client'

import { useEffect, useRef } from 'react'
import type { AgentPresence } from '@/lib/agent-presence'
import { useT } from '@/lib/i18n'

export interface SignalsAgent { id: string; name: string; hostId?: string; presence: AgentPresence }

/**
 * The agent signals board, small, at the top of the sidebar: one line per agent that is working or needs you, and the
 * count under it. It draws every agent, whatever host filter or search the list below has (the board answers "what
 * is working", not "what is in this view"), with the same presenceOf, sent to the board page by postMessage. A click
 * opens the full board.
 */
export default function SignalsPanel({ agents }: { agents: SignalsAgent[] }) {
  const t = useT()
  const frame = useRef<HTMLIFrameElement>(null)
  const working = agents.filter(a => a.presence === 'working').length
  const needsYou = agents.filter(a => a.presence === 'needs-you').length

  const send = () => {
    const hostsDown = [...new Set(agents.filter(a => a.presence === 'unknown' && a.hostId).map(a => a.hostId as string))].map(id => ({ id }))
    const state = { agents: agents.filter(a => a.presence !== 'offline').map(({ id, name, hostId, presence }) => ({ id, name, hostId, presence })), hostsDown, events: [] }
    frame.current?.contentWindow?.postMessage({ type: 'signals', state }, window.location.origin)
  }
  useEffect(send) // every render: the list changed, or its statuses did

  return (
    <div className="relative h-24 flex-shrink-0 border-b border-sidebar-border bg-[#05070b]">
      <iframe ref={frame} onLoad={send} src="/signals?embed=1&feed=parent" title={t('Agent signals')} className="w-full h-full border-0 pointer-events-none" tabIndex={-1} />
      <div className="absolute inset-x-0 bottom-1 text-center text-[11px] text-[#8fa3b8] pointer-events-none">
        {working || needsYou ? t('{working} working{state}', { working, state: needsYou ? t.n(needsYou, ' · {n} needs you', ' · {n} need you') : '' }) : t('nothing working')}
      </div>
      <a href="/signals" target="_blank" rel="noopener" className="absolute inset-0" title={t('Agent signals: open full screen')} aria-label={t('Agent signals: open full screen')} />
    </div>
  )
}
