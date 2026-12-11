'use client'

/**
 * The side panels of the World view: the agent card with its ways in (chat, terminal, full screen,
 * Companion, a team meeting), what is waiting on you, the relations and teams lists, and the replay bar.
 * Presentation only; the page owns the data.
 */

import { useState } from 'react'
import { Pause, Pencil, Play, X } from 'lucide-react'
import { PRESENCE_STYLE, type AgentPresence } from '@/lib/agent-presence'
import { ManagerSection, type ManagerView } from '@/components/ReportsTo'
import type { MeshCard } from '@/hooks/useOpenTasks'
import { isWaitingOnOperator } from '@/types/task'
import type { WorldTeam } from '@/hooks/useWorldTeams'
import type { WorkSummary } from '@/lib/world/relations'
import { useT, msg, rich, getT } from '@/lib/i18n'

const KIND_DOT: Record<string, string> = { talk: 'text-amber-400', task: 'text-sky-400' }

export interface Partner {
  id: string
  name: string
  talk: number
  task: number
}

/** A card's status in a sentence */
const STATUS: Record<string, string> = { backlog: msg('backlog'), pending: msg('pending'), in_progress: msg('in progress'), review: msg('review'), completed: msg('completed') }

/** A card's due date as people say it: "overdue", "today", or the date */
export function dueLabel(due: string | null | undefined, today: string): { text: string; late: boolean } | null {
  if (!due) return null
  const t = getT()
  if (due < today) return { text: t('due {date}', { date: due }), late: true }
  if (due === today) return { text: t('due today'), late: false }
  return { text: t('due {date}', { date: due }), late: false }
}

function LinkButton({ href, label, title, tone = 'teal' }: { href: string; label: string; title: string; tone?: 'teal' | 'violet' | 'gray' }) {
  const color = tone === 'teal' ? 'bg-teal-600 hover:bg-teal-700' : tone === 'violet' ? 'bg-violet-600 hover:bg-violet-700' : 'bg-gray-700 hover:bg-gray-600'
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={title}
      className={`rounded-lg px-3 py-1 text-xs text-white transition-colors ${color}`}>{label}</a>
  )
}

/** The agent you clicked: where it stands, what is on its plate, who it works with, and the ways to reach it */
export function AgentPanel({ agent, name, presence, place, work, cards, partners, teams, today, onClose, onGo, onSpotlightTeam, manager }: {
  agent: { id: string; hostName?: string; hostId: string; taskDescription?: string }
  name: string
  presence: AgentPresence
  place: string
  work?: WorkSummary
  cards: MeshCard[]
  partners: Partner[]
  teams: WorldTeam[]
  today: string
  onClose: () => void
  onGo: (id: string) => void
  onSpotlightTeam: (id: string) => void
  /** Who it reports to, with a way to change it */
  manager?: { view: ManagerView; onSave: (patch: { humanManager?: string | null; managerAgentId?: string | null }) => Promise<string | null> }
}) {
  const t = useT()
  const id = encodeURIComponent(agent.id)
  const style = PRESENCE_STYLE[presence]
  return (
    <div className="space-y-3 border-b border-gray-800 bg-gray-900/60 px-4 py-3" data-testid="agent-panel">
      <div className="flex items-start gap-2">
        <span className={`mt-1 h-2.5 w-2.5 flex-shrink-0 rounded-full ${style.dot}`} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-gray-100">{name}</p>
          <p className="truncate text-xs text-gray-500">{place} · {agent.hostName || agent.hostId} · <span className={style.text}>{t(style.label)}</span></p>
        </div>
        <button onClick={onClose} className="rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-300" aria-label={t('Close the agent card')}><X className="h-3.5 w-3.5" /></button>
      </div>
      {agent.taskDescription && <p className="line-clamp-3 text-xs text-gray-400">{agent.taskDescription}</p>}

      <div className="flex flex-wrap gap-1.5" aria-label={t('Ways to reach this agent')}>
        <LinkButton href={`/?agent=${id}&tab=chat`} label={t('Chat')} title={t("The agent's chat in the dashboard")} />
        <LinkButton href={`/?agent=${id}&tab=terminal`} label={t('Terminal')} title={t("The agent's terminal in the dashboard")} />
        <LinkButton href={`/zoom/agent?id=${id}`} label={t('Zoom')} title={t('Join this agent in a Zoom call: its card full screen with its terminal')} tone="gray" />
        <LinkButton href={`/companion?agent=${id}`} label={t('Companion')} title={t('Call this agent in Companion: its face and its voice')} tone="violet" />
      </div>

      {(work || cards.length > 0) && (
        <div>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">
            {t('Work')} · {t.n(work?.open ?? cards.length, '{n} open card', '{n} open cards')}{work && work.waitingOnYou > 0 ? t(' · {n} for you', { n: work.waitingOnYou }) : ''}{work && work.overdue > 0 ? t.n(work.overdue, ' · {n} late', ' · {n} late') : ''}
          </p>
          <ul className="space-y-0.5">
            {cards.slice(0, 5).map(c => {
              const due = dueLabel(c.due, today)
              return (
                <li key={c.id} className="truncate text-xs text-gray-300" title={c.subject}>
                  <span className={c.status === 'waiting' && isWaitingOnOperator(c.waitingOn) ? 'text-sky-400' : 'text-gray-600'}>●</span> {c.subject}
                  <span className="text-gray-600"> · {c.status === 'waiting' ? isWaitingOnOperator(c.waitingOn) ? t('waiting on you') : t('waiting on {who}', { who: c.waitingOn }) : t(STATUS[c.status] ?? c.status.replace('_', ' '))}</span>
                  {due && <span className={due.late ? 'text-red-400' : 'text-gray-600'}> · {due.text}</span>}
                </li>
              )
            })}
            {cards.length > 5 && <li className="text-xs text-gray-600">{t('and {n} more', { n: cards.length - 5 })}</li>}
          </ul>
        </div>
      )}

      {manager && <ManagerSection view={manager.view} onGo={onGo} onSave={manager.onSave} />}

      {partners.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">{t('Works with')}</p>
          <ul className="space-y-0.5">
            {partners.slice(0, 5).map(p => (
              <li key={p.id}>
                <button onClick={() => onGo(p.id)} className="flex w-full items-center gap-1 truncate text-left text-xs text-gray-300 hover:text-teal-300" title={t('Go to this agent')}>
                  {p.name}
                  <span className="text-gray-600">
                    {p.talk > 0 && <span className={KIND_DOT.talk}> · {t.n(p.talk, '{n} message', '{n} messages')}</span>}
                    {p.task > 0 && <span className={KIND_DOT.task}> · {t.n(p.task, '{n} card', '{n} cards')}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {teams.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">{t('Teams')}</p>
          <ul className="space-y-1">
            {teams.slice(0, 4).map(x => (
              <li key={`${x.hostId}-${x.id}`} className="flex items-center gap-2 text-xs">
                <button onClick={() => onSpotlightTeam(x.id)} className="min-w-0 flex-1 truncate text-left text-gray-300 hover:text-teal-300" title={t('Light up this team in the world')}>{x.name} <span className="text-gray-600">· {x.agentIds.length}</span></button>
                <a href={`${x.hostBase}/team-meeting?meeting=new&team=${encodeURIComponent(x.id)}`} target="_blank" rel="noopener noreferrer"
                  className="rounded bg-gray-700 px-2 py-0.5 text-white hover:bg-gray-600" title={t('Open a team meeting with this team')}>{t('Meet')}</a>
              </li>
            ))}
            {teams.length > 4 && <li className="text-xs text-gray-600">{t('and {n} more (Relations lens)', { n: teams.length - 4 })}</li>}
          </ul>
        </div>
      )}
    </div>
  )
}

/** Cards waiting on you, across every host, most urgent first */
export function WaitingList({ cards, nameOf, placeOf, today, onGo, limit }: {
  cards: MeshCard[]
  nameOf: (agentId: string) => string
  placeOf: (agentId: string) => string
  today: string
  onGo: (agentId: string) => void
  limit?: number
}) {
  const t = useT()
  if (cards.length === 0) return null
  const shown = limit ? cards.slice(0, limit) : cards
  return (
    <div className="border-b border-gray-800 px-4 py-2.5" data-testid="waiting-list">
      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-sky-400">{t('Waiting on you · {n}', { n: cards.length })}</p>
      <ul className="space-y-1">
        {shown.map(c => {
          const holder = c.assigneeAgentId || c.agentId
          const due = dueLabel(c.due, today)
          return (
            <li key={`${c.hostId}-${c.id}`}>
              <button onClick={() => onGo(holder)} className="block w-full rounded px-1 py-0.5 text-left hover:bg-gray-900" title={t('Go to this agent')}>
                <span className="block truncate text-xs text-gray-100">{c.subject}</span>
                <span className="block truncate text-[11px] text-gray-500">
                  {nameOf(holder)} · {placeOf(holder)}
                  {due && <span className={due.late ? 'text-red-400' : ''}> · {due.text}</span>}
                  {c.waitingNote ? ` · ${c.waitingNote}` : ''}
                </span>
              </button>
            </li>
          )
        })}
        {limit && cards.length > limit && <li className="px-1 text-[11px] text-gray-600">{t('and {n} more (Work lens)', { n: cards.length - limit })}</li>}
      </ul>
    </div>
  )
}

export interface PairRow {
  key: string
  a: string
  b: string
  aName: string
  bName: string
  /** Where each one stands (island › building), since first names repeat */
  aPlace: string
  bPlace: string
  talk: number
  task: number
}

/** The busiest pairs, and the busiest links between orgs / hosts */
export function TiesList({ pairs, arcs, spanH, onSpan, onGo }: {
  pairs: PairRow[]
  arcs: Array<{ key: string; label: string; weight: number }>
  spanH: number
  onSpan: (h: number) => void
  onGo: (agentId: string) => void
}) {
  const t = useT()
  return (
    <div className="border-b border-gray-800 px-4 py-2.5" data-testid="ties-list">
      <div className="mb-1 flex items-center gap-2">
        <p className="flex-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">{t('Who works with whom')}</p>
        <select value={spanH} onChange={e => onSpan(Number(e.target.value))} aria-label={t('Message window')}
          className="rounded border border-gray-800 bg-gray-900 px-1 py-0.5 text-[11px] text-gray-300">
          <option value={1}>{t('last hour')}</option>
          <option value={6}>{t('last 6 h')}</option>
          <option value={24}>{t('last 24 h')}</option>
        </select>
      </div>
      <p className="mb-1.5 text-[11px] text-gray-600">{rich(t('{line} messages {line2} cards {line3} both'), { line: <span className="text-amber-400">━</span>, line2: <span className="text-sky-400">━</span>, line3: <span className="text-purple-400">━</span> })}</p>
      {pairs.length === 0 ? (
        <p className="text-xs text-gray-600">{t('No messages or shared cards in this window.')}</p>
      ) : (
        <ul className="space-y-0.5">
          {pairs.map(p => (
            <li key={p.key} className="truncate text-xs text-gray-300">
              <button onClick={() => onGo(p.a)} className="hover:text-teal-300" title={p.aPlace}>{p.aName}</button>
              <span className="text-gray-600"> ↔ </span>
              <button onClick={() => onGo(p.b)} className="hover:text-teal-300" title={p.bPlace}>{p.bName}</button>
              {p.talk > 0 && <span className={KIND_DOT.talk}> · {t.n(p.talk, '{n} msg', '{n} msgs')}</span>}
              {p.task > 0 && <span className={KIND_DOT.task}> · {t.n(p.task, '{n} card', '{n} cards')}</span>}
            </li>
          ))}
        </ul>
      )}
      {arcs.length > 0 && (
        <>
          <p className="mb-1 mt-2.5 text-[11px] font-medium uppercase tracking-wide text-gray-500">{t('Busiest links between islands')}</p>
          <ul className="space-y-0.5">
            {arcs.map(a => <li key={a.key} className="truncate text-xs text-gray-400">{a.label} <span className="text-gray-600">· {a.weight}</span></li>)}
          </ul>
        </>
      )}
    </div>
  )
}

export function TeamsList({ teams, activeId, onPick }: { teams: WorldTeam[]; activeId: string | null; onPick: (id: string | null) => void }) {
  const t = useT()
  const [all, setAll] = useState(false)
  if (teams.length === 0) return null
  const shown = all ? teams : teams.slice(0, 8)
  return (
    <div className="border-b border-gray-800 px-4 py-2.5" data-testid="teams-list">
      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">{t('Teams · click to light one up')}</p>
      <ul className="space-y-1">
        {shown.map(x => (
          <li key={`${x.hostId}-${x.id}`} className="flex items-center gap-2 text-xs">
            <button onClick={() => onPick(activeId === x.id ? null : x.id)}
              className={`min-w-0 flex-1 truncate rounded px-1.5 py-0.5 text-left ${activeId === x.id ? 'bg-teal-600/30 text-teal-200' : 'text-gray-300 hover:bg-gray-900'}`}>
              {x.name} <span className="text-gray-600">{t.n(x.agentIds.length, '· {n} agents · {host}', '· {n} agents · {host}', { host: x.hostName })}</span>
            </button>
            <a href={`${x.hostBase}/team-meeting?meeting=new&team=${encodeURIComponent(x.id)}`} target="_blank" rel="noopener noreferrer"
              className="rounded bg-gray-700 px-2 py-0.5 text-white hover:bg-gray-600" title={t('Open a team meeting with this team')}>{t('Meet')}</a>
          </li>
        ))}
      </ul>
      {teams.length > 8 && (
        <button onClick={() => setAll(!all)} className="mt-1 text-[11px] text-gray-500 hover:text-gray-300">{all ? t('Show fewer') : t('Show all {n} teams', { n: teams.length })}</button>
      )}
    </div>
  )
}

export interface ReplayState {
  playing: boolean
  /** The replay clock, epoch ms */
  cursor: number
  /** The earliest the replay can go, epoch ms */
  start: number
  /** Virtual seconds per real second */
  speed: number
}

export const REPLAY_SPEEDS = [
  { speed: 60, label: msg('1 h / min') },
  { speed: 360, label: msg('6 h / min') },
  { speed: 1440, label: msg('24 h / min') },
]

const clock = (ms: number) => new Date(ms).toLocaleString(getT().locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Play the last hours of messages back as pulses */
export function ReplayBar({ replay, rangeH, count, loaded, onRange, onToggle, onSeek, onSpeed, onClose }: {
  replay: ReplayState
  rangeH: number
  /** Deliveries in the replayed range */
  count: number
  loaded: boolean
  onRange: (h: number) => void
  onToggle: () => void
  onSeek: (t: number) => void
  onSpeed: (s: number) => void
  onClose: () => void
}) {
  const t = useT()
  const now = Date.now()
  return (
    <div className="absolute bottom-3 left-3 right-24 z-10 rounded-xl border border-gray-800 bg-gray-950/90 px-3 py-2 text-xs text-gray-300 backdrop-blur" data-testid="replay-bar">
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={onToggle} className="rounded-full bg-teal-600 p-1.5 text-white hover:bg-teal-700" aria-label={replay.playing ? t('Pause the replay') : t('Play the replay')}>
          {replay.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <span className="min-w-[8.5rem] tabular-nums text-gray-100">{clock(replay.cursor)}</span>
        <input type="range" min={replay.start} max={now} step={1000} value={Math.min(replay.cursor, now)} onChange={e => onSeek(Number(e.target.value))}
          aria-label={t('Replay time')} className="min-w-[8rem] flex-1 accent-teal-500" />
        <select value={rangeH} onChange={e => onRange(Number(e.target.value))} aria-label={t('Replay range')} className="rounded border border-gray-800 bg-gray-900 px-1 py-0.5">
          <option value={1}>1 h</option>
          <option value={6}>6 h</option>
          <option value={24}>24 h</option>
        </select>
        <select value={replay.speed} onChange={e => onSpeed(Number(e.target.value))} aria-label={t('Replay speed')} className="rounded border border-gray-800 bg-gray-900 px-1 py-0.5">
          {REPLAY_SPEEDS.map(s => <option key={s.speed} value={s.speed}>{t(s.label)}</option>)}
        </select>
        <button onClick={onClose} className="rounded p-1 text-gray-500 hover:bg-gray-800 hover:text-gray-300" aria-label={t('Close the replay')}><X className="h-3.5 w-3.5" /></button>
      </div>
      <p className="mt-1 text-[11px] text-gray-500">
        {!loaded ? t('Reading the last day of messages…') : count === 0 ? t('No messages in this range.') : t.n(count, '{n} message in the last {hours} h, played back as pulses.', '{n} messages in the last {hours} h, played back as pulses.', { hours: rangeH })}
      </p>
    </div>
  )
}

export { ManagerSection, type ManagerView } from '@/components/ReportsTo'

export interface ManagerRow { key: string; label: string; count: number; id?: string }
export interface NoManagerRow { id: string; name: string; place: string; suggestion: string | null }

/** The Reports lens in the side panel: who manages how many, and who has no manager yet */
export function ManagersPanel({ agentManagers, humanManagers, noManager, total, onGo, onApplyAll, applying, note }: {
  agentManagers: ManagerRow[]
  humanManagers: ManagerRow[]
  noManager: NoManagerRow[]
  total: number
  onGo: (id: string) => void
  onApplyAll: () => void
  applying: boolean
  note: string | null
}) {
  const t = useT()
  const [all, setAll] = useState(false)
  const suggested = noManager.filter(r => r.suggestion).length
  const shown = all ? noManager : noManager.slice(0, 6)
  return (
    <div className="border-b border-gray-800 px-4 py-2.5" data-testid="managers-panel">
      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-gray-500">{t('Who manages whom')}</p>
      <p className="mb-1.5 text-[11px] text-gray-600"><span className="text-teal-400">━</span>{' '}{t('a line from each agent to its manager agent')}</p>
      {humanManagers.length > 0 && (
        <ul className="mb-1.5 space-y-0.5">
          {humanManagers.slice(0, 6).map(m => <li key={m.key} className="truncate text-xs text-gray-300">{m.label} <span className="text-gray-600">{t.n(m.count, '· person · {n} agent', '· person · {n} agents')}</span></li>)}
        </ul>
      )}
      {agentManagers.length > 0 ? (
        <ul className="mb-1.5 space-y-0.5">
          {agentManagers.slice(0, 8).map(m => (
            <li key={m.key} className="truncate text-xs text-gray-300">
              <button onClick={() => m.id && onGo(m.id)} className="hover:text-teal-300">{m.label}</button>
              <span className="text-gray-600">{' '}{t('· agent · manages {count}', { count: m.count })}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-1.5 text-xs text-gray-600">{t('No agent manages another yet.')}</p>
      )}
      <p className={`mt-2 text-[11px] font-medium uppercase tracking-wide ${noManager.length > 0 ? 'text-amber-400' : 'text-gray-500'}`}>
        {t('No manager · {n} of {total}', { n: noManager.length, total })}
      </p>
      {noManager.length > 0 && (
        <>
          <ul className="mt-1 space-y-0.5">
            {shown.map(r => (
              <li key={r.id} className="truncate text-xs text-gray-300">
                <button onClick={() => onGo(r.id)} className="hover:text-teal-300" title={r.place}>{r.name}</button>
                {r.suggestion && <span className="text-gray-600">{' '}{t('· suggest {suggestion}', { suggestion: r.suggestion })}</span>}
              </li>
            ))}
          </ul>
          {noManager.length > 6 && <button onClick={() => setAll(!all)} className="mt-1 text-[11px] text-gray-500 hover:text-gray-300">{all ? t('Show fewer') : t('Show all {n}', { n: noManager.length })}</button>}
          {suggested > 0 && (
            <button onClick={onApplyAll} disabled={applying} className="mt-2 block rounded bg-teal-600 px-2.5 py-1 text-xs text-white hover:bg-teal-700 disabled:opacity-50"
              title={t("Sets each agent's manager to the one suggested from its owner")}>
              {applying ? t('Applying…') : t('Apply {suggested} suggested', { suggested })}
            </button>
          )}
          {note && <p className="mt-1 text-[11px] text-gray-500">{note}</p>}
        </>
      )}
    </div>
  )
}
