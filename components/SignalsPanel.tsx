'use client'

import { useEffect, useRef } from 'react'
import type { AgentPresence } from '@/lib/agent-presence'

export interface SignalsAgent { id: string; name: string; hostId?: string; presence: AgentPresence }

/**
 * The agent signals board, small, at the top of the sidebar: one line per agent that is working or needs you, and the
 * count under it. It draws exactly the agents the list below shows (same host filter, same search, same presenceOf),
 * sent to the board page by postMessage, so the board and the list never disagree. A click opens the full board.
 */
export default function SignalsPanel({ agents }: { agents: SignalsAgent[] }) {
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
      <iframe ref={frame} onLoad={send} src="/signals?embed=1&feed=parent" title="Agent signals" className="w-full h-full border-0 pointer-events-none" tabIndex={-1} />
      <div className="absolute inset-x-0 bottom-1 text-center text-[11px] text-[#8fa3b8] pointer-events-none">
        {working || needsYou ? `${working} working${needsYou ? ` · ${needsYou} need${needsYou === 1 ? 's' : ''} you` : ''}` : 'nothing working'}
      </div>
      <a href="/signals" target="_blank" rel="noopener" className="absolute inset-0" title="Agent signals: open full screen" aria-label="Agent signals: open full screen" />
    </div>
  )
}
