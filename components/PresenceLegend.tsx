'use client'

/**
 * What the status colours mean, in one line (lib/agent-presence.ts):
 * green working, orange needs you, yellow ready, grey offline.
 * With onSelect it is also the status filter: click a status to show only those agents, click it again for all.
 */

import { PRESENCE_STYLE, type AgentPresence } from '@/lib/agent-presence'

export const PRESENCE_FILTERS: AgentPresence[] = ['working', 'needs-you', 'ready', 'offline']

interface Props {
  className?: string
  counts?: Partial<Record<AgentPresence, number>>
  selected?: AgentPresence | null
  onSelect?: (presence: AgentPresence | null) => void
}

export default function PresenceLegend({ className = '', counts, selected = null, onSelect }: Props) {
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-gray-500 ${className}`} aria-label={onSelect ? 'Filter by status' : 'Status colours'}>
      {PRESENCE_FILTERS.map(p => {
        const content = (
          <>
            <span className={`w-1.5 h-1.5 rounded-full ${PRESENCE_STYLE[p].dot.replace('animate-pulse', '')}`} />
            {PRESENCE_STYLE[p].label}
            {counts && <span className="tabular-nums text-gray-600">{counts[p] ?? 0}</span>}
          </>
        )
        if (!onSelect) return <span key={p} className="flex items-center gap-1" title={PRESENCE_STYLE[p].title}>{content}</span>
        const on = selected === p
        return (
          <button
            key={p}
            type="button"
            onClick={() => onSelect(on ? null : p)}
            aria-pressed={on}
            title={on ? 'Show all agents' : `Show only: ${PRESENCE_STYLE[p].title}`}
            className={`flex items-center gap-1 rounded px-1 -mx-1 transition-colors ${on ? `bg-gray-700/70 ${PRESENCE_STYLE[p].text}` : selected ? 'opacity-50 hover:opacity-100' : 'hover:text-gray-300'}`}
          >
            {content}
          </button>
        )
      })}
    </div>
  )
}
