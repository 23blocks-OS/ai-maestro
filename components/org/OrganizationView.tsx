'use client'

import { useMemo, useState } from 'react'
import { Hourglass, Link2, List, Lock, Network, Pencil, UserRound } from 'lucide-react'
import { PRESENCE_STYLE, type AgentPresence } from '@/lib/agent-presence'
import { type Organization, type OrgAgent, type OrgCardInput, type OrgRelation, type RelationKind } from '@/lib/organization'
import OrgChart from './OrgChart'
import { useT, msg } from '@/lib/i18n'

type Tab = 'members' | 'work' | 'projects' | 'relations'

const MEMBERSHIP_TEXT = { member: msg('member'), manages: msg('manages agents here'), both: msg('member · manages agents here') } as const

const RELATION_TEXT: Record<RelationKind, string> = {
  'hands-work-to': msg('hands work to'),
  'waits-on': msg('waits on'),
  'blocked-by': msg('is blocked by'),
}

const STATUS_LABEL: Record<string, string> = {
  backlog: msg('Backlog'), pending: msg('To do'), in_progress: msg('In progress'), review: msg('Review'), waiting: msg('Waiting'), completed: msg('Done'),
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900/60 px-3 py-2 min-w-[96px]">
      <div className={`text-lg font-semibold ${tone || 'text-gray-100'}`}>{value}</div>
      <div className="text-[11px] text-gray-500">{label}</div>
    </div>
  )
}

interface Props {
  org: Organization
  nameOf: (agentId: string) => string
  presenceOf: (agentId: string) => AgentPresence
  /** Open the form to name or describe this organization (creates the record when there is none) */
  onEdit?: () => void
  /** Make this the organization that agents and cards with none of their own are shown under */
  onMakeDefault?: () => void
}

/** One organization: its agents, the work they hold, the projects it takes part in, and how the agents relate. */
export default function OrganizationView({ org, nameOf, presenceOf, onEdit, onMakeDefault }: Props) {
  const t = useT()
  const [tab, setTab] = useState<Tab>('members')
  const [layout, setLayout] = useState<'list' | 'chart'>('list')
  const s = org.stats

  const byKind = useMemo(() => {
    const groups = new Map<string, OrgAgent[]>()
    for (const a of org.agents) groups.set(a.kind || 'other', [...(groups.get(a.kind || 'other') || []), a])
    return [...groups.entries()]
  }, [org.agents])

  const cardsByAgent = useMemo(() => {
    const m = new Map<string, OrgCardInput[]>()
    for (const c of org.cards) m.set(c.agentId, [...(m.get(c.agentId) || []), c])
    return [...m.entries()].sort((a, b) => nameOf(a[0]).localeCompare(nameOf(b[0])))
  }, [org.cards, nameOf])

  const tabs: Array<[Tab, string]> = [
    ['members', t('Members ({n})', { n: s.people + s.agents })], ['work', t('Work ({n})', { n: s.open })], ['projects', t('Projects ({n})', { n: s.projects })], ['relations', t('Relations ({n})', { n: org.relations.length })],
  ]

  return (
    <div className="flex-1 overflow-auto p-4 space-y-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-medium text-gray-100 truncate">{org.name}</h2>
          <p className="text-xs text-gray-400">
            {org.description || (org.hasRecord ? t('No description.') : org.isDefault ? t('The default: agents and cards with no organization of their own are shown here.') : t('Named only by tags and cards: no record yet.'))}
            <span className="text-gray-600">{' '}{t('· org:{id}', { id: org.id })}</span>
            {org.isDefault && <span className="ml-1.5 text-[10px] text-sky-300 bg-sky-500/10 rounded px-1.5">{t('default')}</span>}
          </p>
        </div>
        <div className="ml-auto flex gap-1.5 flex-shrink-0">
          {onMakeDefault && !org.isDefault && (
            <button onClick={onMakeDefault} className="text-[11px] px-2 py-1 rounded bg-gray-800 text-gray-300 hover:bg-gray-700" title={t('Show agents and cards that have no organization of their own under this one')}>{t('Make default')}</button>
          )}
          {onEdit && (
            <button onClick={onEdit} className="flex items-center gap-1 text-[11px] px-2 py-1 rounded bg-gray-800 text-gray-300 hover:bg-gray-700">
              <Pencil className="w-3 h-3" /> {org.hasRecord ? t('Edit') : t('Name it')}
            </button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Stat label={t('People')} value={s.people} />
        <Stat label={t('Agents')} value={s.agents} />
        <Stat label={t('Open cards')} value={s.open} />
        <Stat label={t('Waiting')} value={s.waiting} tone={s.waiting ? 'text-amber-300' : undefined} />
        <Stat label={t('Waiting on you')} value={s.waitingOnOperator} tone={s.waitingOnOperator ? 'text-orange-300' : undefined} />
        <Stat label={t('Blocked')} value={s.blocked} tone={s.blocked ? 'text-red-300' : undefined} />
        <Stat label={t('Projects')} value={s.projects} />
      </div>

      <div className="flex gap-1 border-b border-gray-800">
        {tabs.map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-xs rounded-t ${tab === k ? 'bg-gray-800 text-gray-100' : 'text-gray-400 hover:text-gray-200'}`}>{label}</button>
        ))}
      </div>

      {tab === 'members' && (
        <div className="flex gap-1" role="group" aria-label={t('How to show the members')}>
          {([['list', t('List'), List], ['chart', t('Org chart'), Network]] as const).map(([k, label, Icon]) => (
            <button key={k} onClick={() => setLayout(k)} aria-pressed={layout === k}
              className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded ${layout === k ? 'bg-gray-700 text-gray-100' : 'bg-gray-900 text-gray-400 hover:text-gray-200'}`}>
              <Icon className="w-3 h-3" /> {label}
            </button>
          ))}
        </div>
      )}

      {tab === 'members' && layout === 'chart' && <OrgChart org={org} presenceOf={presenceOf} />}

      {tab === 'members' && layout === 'list' && (
        <div className="space-y-4">
          <section>
            <h3 className="text-[11px] uppercase tracking-wide text-gray-500 mb-1.5">{t('People')}</h3>
            {org.people.length > 0 ? (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {org.people.map(p => (
                  <div key={p.id} className="rounded-lg border border-violet-500/20 bg-gray-900/60 px-3 py-2">
                    <div className="flex items-center gap-2">
                      <UserRound className="w-3.5 h-3.5 flex-shrink-0 text-violet-300" />
                      <span className="text-sm text-gray-100 truncate">{p.display}</span>
                    </div>
                    <div className="text-[11px] text-gray-400 mt-0.5 truncate">
                      {[p.title, p.role].filter(Boolean).join(' · ') || t('no title')} · {p.hostName}
                    </div>
                    <div className="text-[11px] text-gray-500 mt-1">
                      {t(MEMBERSHIP_TEXT[p.membership])}{p.reports.length ? ` · ${t.n(p.reports.length, '{n} agent reports to them', '{n} agents report to them')}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500">{t('No people yet. Add people to this organization on the People page, or set who its agents report to.')}</p>
            )}
          </section>
          {byKind.map(([kind, list]) => (
            <section key={kind}>
              <h3 className="text-[11px] uppercase tracking-wide text-gray-500 mb-1.5">{kind}</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {list.map(a => {
                  const p = PRESENCE_STYLE[presenceOf(a.id)]
                  return (
                    <div key={a.id} className="rounded-lg border border-gray-800 bg-gray-900/60 px-3 py-2">
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${p.dot}`} title={t(p.title)} />
                        <span className="text-sm text-gray-100 truncate">{a.display}</span>
                        <span className={`ml-auto text-[10px] ${p.text}`}>{t(p.label)}</span>
                      </div>
                      <div className="text-[11px] text-gray-400 mt-0.5 truncate">
                        {a.role || t('no role')}{a.orgs.length > 1 ? ` · ${t('also {orgs}', { orgs: a.orgs.filter(o => o !== org.id).join(', ') })}` : ''} · {a.hostName}
                      </div>
                      <div className="text-[11px] text-gray-500 mt-1">
                        {t('{n} open', { n: a.open })}{a.waiting ? ` · ${t('{n} waiting', { n: a.waiting })}` : ''}{a.blocked ? ` · ${t('{n} blocked', { n: a.blocked })}` : ''}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
          {org.agents.length === 0 && <p className="text-sm text-gray-500">{t('No agents carry this organization.')}</p>}
        </div>
      )}

      {tab === 'work' && (
        <div className="space-y-4">
          {cardsByAgent.map(([agentId, cards]) => (
            <section key={agentId}>
              <h3 className="text-xs text-gray-300 mb-1">{nameOf(agentId)} <span className="text-gray-600">· {cards.length}</span></h3>
              <ul className="space-y-1">
                {cards.map(c => (
                  <li key={c.id} className="flex items-center gap-2 text-xs rounded border border-gray-800 bg-gray-900/40 px-2.5 py-1.5">
                    <span className="text-gray-200 truncate">{c.subject}</span>
                    {c.org && <span className="text-[10px] text-sky-300 bg-sky-500/10 rounded px-1.5" title={t('This card is labelled for this organization')}>{t('org:{org}', { org: c.org })}</span>}
                    {c.projectName && <span className="text-[10px] text-indigo-300 bg-indigo-500/10 rounded px-1.5">{c.projectName}</span>}
                    {c.status === 'waiting' && <Hourglass className="w-3 h-3 text-amber-400" />}
                    <span className="ml-auto text-[10px] text-gray-500">{t(STATUS_LABEL[c.status] || c.status)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {cardsByAgent.length === 0 && <p className="text-sm text-gray-500">{t('No open cards.')}</p>}
        </div>
      )}

      {tab === 'projects' && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {org.projects.map(p => (
            <div key={`${p.hostId}:${p.id}`} className="rounded-lg border border-gray-800 bg-gray-900/60 px-3 py-2">
              <div className="text-sm text-gray-100 truncate">{p.name}</div>
              <div className="text-[11px] text-gray-400">
                {p.ownerAgentId ? t('owner {nameOf}', { nameOf: nameOf(p.ownerAgentId) }) : t('no owner')} · {p.status}
              </div>
              <div className="text-[11px] text-gray-500 mt-1">{t('{open} open · {waiting} waiting · {total} in all', { open: p.counts.open, waiting: p.counts.waiting, total: p.counts.total })}</div>
            </div>
          ))}
          {org.projects.length === 0 && <p className="text-sm text-gray-500">{t('No projects.')}</p>}
        </div>
      )}

      {tab === 'relations' && (
        <ul className="space-y-1">
          {org.relations.map((r: OrgRelation) => (
            <li key={`${r.kind}|${r.from}|${r.to}`} className="flex items-center gap-2 text-xs rounded border border-gray-800 bg-gray-900/40 px-2.5 py-1.5">
              <Link2 className="w-3 h-3 text-gray-500" />
              <span className="text-gray-200">{nameOf(r.from)}</span>
              <span className="text-gray-500">{t(RELATION_TEXT[r.kind])}</span>
              <span className="text-gray-200">{nameOf(r.to)}</span>
              <span className="text-[10px] text-gray-500">× {r.count}</span>
              {r.crossOrg && <span className="ml-auto text-[10px] text-sky-300 bg-sky-500/10 rounded px-1.5">{t('crosses organizations')}</span>}
            </li>
          ))}
          {org.relations.length === 0 && <p className="text-sm text-gray-500">{t('No hand-offs, waits or blocks between agents.')}</p>}
        </ul>
      )}

      <p className="flex items-center gap-1.5 text-[11px] text-gray-600 pt-2">
        <Lock className="w-3 h-3" />
        {t('Built from each agent’s org:, kind: and role: tags (an agent with no org: tag is shown under the default) and from the People directory: a person is here when added to this organization or when one of its agents reports to them. An organization is shown, not enforced: it does not limit who can read what.')}
      </p>
    </div>
  )
}
