'use client'

import { useState, useEffect, useMemo } from 'react'
import { X, Trash2, Archive, Circle, PlayCircle, Eye, CheckCircle2, Hourglass, Lock, Send, RotateCw } from 'lucide-react'
import type { Agent } from '@/types/agent'
import { QUADRANTS, normalWaitingOn, quadrantOf, type Quadrant, type TaskWithDeps, type TaskStatus } from '@/types/task'
import DependencyPicker from './DependencyPicker'
import WaitingFields from './WaitingFields'
import { waitingLabel } from './KanbanCard'
import { DueBadge } from './DueAndOwners'
import TaskOriginBlock, { kindLabel } from './TaskOriginBlock'
import { useT, getT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface TaskDetailViewProps {
  task: TaskWithDeps
  agents: Agent[]
  allTasks: TaskWithDeps[]
  onUpdate: (taskId: string, updates: { subject?: string; description?: string; status?: TaskStatus; assigneeAgentId?: string | null; blockedBy?: string[]; waitingOn?: string; waitingNote?: string; urgent?: boolean | null; important?: boolean | null; org?: string | null; due?: string | null; owners?: string[] | null; result?: string | null }) => Promise<void>
  onDelete: (taskId: string) => Promise<void>
  onClose: () => void
  /** When given, the card shows a comment box. deliver=true sends the text to the assignee's session. */
  onAddComment?: (task: TaskWithDeps, text: string, deliver: boolean) => Promise<{ delivered?: boolean; reason?: string }>
  onRetryComment?: (task: TaskWithDeps, commentId: string) => Promise<{ delivered?: boolean; reason?: string }>
  /** Start with the waiting picker open (a card was dropped on the Waiting column) */
  startWaiting?: boolean
}

export default function TaskDetailView({ task, agents, allTasks, onUpdate, onDelete, onClose, onAddComment, onRetryComment, startWaiting }: TaskDetailViewProps) {
  const t = useT()
  const [subject, setSubject] = useState(task.subject)
  const [description, setDescription] = useState(task.description || '')
  const [assigneeAgentId, setAssigneeAgentId] = useState(task.assigneeAgentId || '')
  const [blockedBy, setBlockedBy] = useState<string[]>(task.blockedBy)
  const [org, setOrg] = useState(task.org || '')
  const [result, setResult] = useState(task.result || '')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [waitingDraft, setWaitingDraft] = useState<{ on: string; note: string } | null>(
    startWaiting ? { on: normalWaitingOn(task.waitingOn) || 'operator', note: task.waitingNote || '' } : null
  )
  const [commentText, setCommentText] = useState('')
  const [commentBusy, setCommentBusy] = useState(false)
  const [commentNote, setCommentNote] = useState<string | null>(null)

  // Sync when task changes externally
  useEffect(() => {
    setSubject(task.subject)
    setDescription(task.description || '')
    setAssigneeAgentId(task.assigneeAgentId || '')
    setBlockedBy(task.blockedBy)
    setOrg(task.org || '')
    setResult(task.result || '')
  }, [task.id, task.subject, task.description, task.assigneeAgentId, task.blockedBy, task.org, task.result])

  // What was done (F077): written once the card is in review or completed
  const resultEditable = task.status === 'review' || task.status === 'completed'

  // Organizations a card can be labelled for: those named by any agent's org: tag, on every host
  const orgChoices = useMemo(() => {
    const found = new Set<string>()
    for (const a of agents) for (const t of a.tags || []) if (t.toLowerCase().startsWith('org:')) found.add(t.slice(4).trim().toLowerCase())
    if (org) found.add(org)
    return [...found].filter(Boolean).sort()
  }, [agents, org])

  const handleSave = async () => {
    setSaving(true)
    try {
      await onUpdate(task.id, {
        subject: subject.trim(),
        description: description.trim() || undefined,
        assigneeAgentId: assigneeAgentId || null,
        blockedBy,
        // Only sent when changed, and never for a team card (team boards do not keep a company label)
        ...(task.scope !== 'team' && org !== (task.org || '') ? { org: org || null } : {}),
        ...(result !== (task.result || '') ? { result: result.trim() || null } : {}),
      })
      // Saved as trimmed text: match it, or a whitespace-only box would keep "Save" showing
      setResult(r => r.trim())
    } finally {
      setSaving(false)
    }
  }

  const handleStatusChange = async (status: TaskStatus) => {
    if (task.isBlocked && status !== 'pending' && status !== 'backlog') return
    if (status === 'waiting') {
      // Waiting needs a "waiting on": ask first
      setWaitingDraft({ on: normalWaitingOn(task.waitingOn) || 'operator', note: task.waitingNote || '' })
      return
    }
    setWaitingDraft(null)
    await onUpdate(task.id, { status })
  }

  const applyWaiting = async () => {
    if (!waitingDraft) return
    await onUpdate(task.id, { status: 'waiting', waitingOn: waitingDraft.on, waitingNote: waitingDraft.note.trim() || undefined })
    setWaitingDraft(null)
  }

  const agentName = (id: string) => {
    const a = agents.find(x => x.id === id)
    return a ? (a.label || a.name || id.slice(0, 8)) : undefined
  }

  const sendComment = async (deliver: boolean) => {
    if (!onAddComment || !commentText.trim()) return
    setCommentBusy(true)
    setCommentNote(null)
    try {
      const r = await onAddComment(task, commentText.trim(), deliver)
      setCommentText('')
      if (deliver && r.delivered === false) setCommentNote(t('Saved, but not sent to the agent: {reason}. Use Retry when it can.', { reason: serverText(r.reason) || t('it could not take it') }))
    } catch (err) {
      setCommentNote(err instanceof Error ? err.message : t('Could not save the comment'))
    } finally {
      setCommentBusy(false)
    }
  }

  const retry = async (commentId: string) => {
    if (!onRetryComment) return
    setCommentBusy(true)
    setCommentNote(null)
    try {
      const r = await onRetryComment(task, commentId)
      if (r.delivered === false) setCommentNote(t('Still not sent: {reason}', { reason: serverText(r.reason) || t('the agent could not take it') }))
    } finally {
      setCommentBusy(false)
    }
  }

  const handleDelete = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true)
      return
    }
    await onDelete(task.id)
    onClose()
  }

  const hasChanges = subject !== task.subject
    || description !== (task.description || '')
    || assigneeAgentId !== (task.assigneeAgentId || '')
    || JSON.stringify(blockedBy) !== JSON.stringify(task.blockedBy)
    || (task.scope !== 'team' && org !== (task.org || ''))
    || result !== (task.result || '')

  return (
    <div className="flex flex-col h-full flex-1 min-h-0">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-gray-800">
        <span className="text-xs text-gray-400 font-medium">{t('Task Detail')}</span>
        <button onClick={onClose} className="p-0.5 hover:bg-gray-800 rounded transition-colors">
          <X className="w-3.5 h-3.5 text-gray-500" />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
        {/* Status buttons */}
        <div className="flex flex-wrap gap-1">
          {([
            { status: 'backlog' as TaskStatus, icon: Archive, label: t('Backlog'), activeClass: 'bg-gray-700 text-gray-200' },
            { status: 'pending' as TaskStatus, icon: Circle, label: t('To Do'), activeClass: 'bg-gray-700 text-gray-200' },
            { status: 'in_progress' as TaskStatus, icon: PlayCircle, label: t('In Progress'), activeClass: 'bg-blue-600/30 text-blue-300' },
            { status: 'review' as TaskStatus, icon: Eye, label: t('Review'), activeClass: 'bg-amber-600/30 text-amber-300' },
            { status: 'waiting' as TaskStatus, icon: Hourglass, label: t('Waiting'), activeClass: 'bg-orange-600/30 text-orange-300' },
            { status: 'completed' as TaskStatus, icon: CheckCircle2, label: t('Done'), activeClass: 'bg-emerald-600/30 text-emerald-300' },
          ]).map(({ status: s, icon: Icon, label, activeClass }) => {
            const isActive = task.status === s
            const disabled = task.isBlocked && s !== 'pending' && s !== 'backlog'

            return (
              <button
                key={s}
                onClick={() => handleStatusChange(s)}
                disabled={disabled}
                className={`flex items-center gap-1 text-[11px] px-2 py-1 rounded transition-colors ${isActive ? activeClass : 'text-gray-500 hover:bg-gray-800'} ${disabled ? 'opacity-40 cursor-not-allowed' : ''}`}
              >
                {disabled ? <Lock className="w-3 h-3" /> : <Icon className="w-3 h-3" />}
                {label}
              </button>
            )
          })}
        </div>

        {task.isBlocked && (
          <p className="text-[10px] text-amber-500/80">{t('Blocked by incomplete dependencies')}</p>
        )}

        {/* Eisenhower matrix: where this card sits (the same two answers the Matrix view drags between) */}
        <div data-testid="matrix-picker">
          <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Matrix')}</label>
          <div className="flex flex-wrap gap-1 mt-1">
            {([null, 'q1', 'q2', 'q3', 'q4'] as Array<Quadrant | null>).map(q => {
              const active = quadrantOf(task) === q
              return (
                <button
                  key={q || 'none'}
                  onClick={() => onUpdate(task.id, q ? { urgent: QUADRANTS[q].urgent, important: QUADRANTS[q].important } : { urgent: null, important: null })}
                  className={`text-[11px] px-2 py-1 rounded transition-colors ${active ? 'bg-blue-600/30 text-blue-300' : 'text-gray-500 hover:bg-gray-800'}`}
                  title={q ? `${QUADRANTS[q].urgent ? t('Urgent') : t('Not urgent')}, ${QUADRANTS[q].important ? t('important') : t('not important')}` : t('Not on the matrix yet')}
                  data-testid={`place-${q || 'none'}`}
                >
                  {q ? t(QUADRANTS[q].label) : t('Not placed')}
                </button>
              )
            })}
          </div>
        </div>

        {/* Due date: a calendar day, applied as soon as it is chosen, like the matrix placement above */}
        <div data-testid="due-picker">
          <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Due')}</label>
          <div className="flex items-center gap-2 mt-1">
            <input
              type="date"
              value={task.due || ''}
              onChange={e => { void onUpdate(task.id, { due: e.target.value || null }) }}
              className="text-[11px] bg-gray-800/50 text-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-gray-600 [color-scheme:dark]"
              data-testid="due-input"
            />
            <DueBadge due={task.due} />
            {task.due && (
              <button onClick={() => { void onUpdate(task.id, { due: null }) }} className="text-[11px] text-gray-500 hover:text-gray-300" data-testid="due-clear">{t('Clear')}</button>
            )}
          </div>
        </div>

        {task.status === 'waiting' && !waitingDraft && (
          <p className="text-[11px] text-orange-300/90">
            {waitingLabel(task, agentName)}{task.waitingNote ? `: ${task.waitingNote}` : ''}
            <button onClick={() => setWaitingDraft({ on: normalWaitingOn(task.waitingOn) || 'operator', note: task.waitingNote || '' })} className="ml-2 text-blue-400 hover:text-blue-300">{t('Change')}</button>
          </p>
        )}
        {waitingDraft && (
          <div className="space-y-1.5">
            <WaitingFields agents={agents} on={waitingDraft.on} note={waitingDraft.note} onChange={setWaitingDraft} />
            <div className="flex gap-2">
              <button onClick={applyWaiting} className="text-[11px] px-2.5 py-1 bg-orange-600/80 hover:bg-orange-500 text-white rounded">{t('Set waiting')}</button>
              <button onClick={() => setWaitingDraft(null)} className="text-[11px] px-2 py-1 text-gray-400 hover:text-gray-200">{t('Cancel')}</button>
            </div>
          </div>
        )}

        {kindLabel(task.kind) && (
          <p className="text-[10px] uppercase tracking-wider text-violet-300/90" data-testid="task-kind">{kindLabel(task.kind)}</p>
        )}
        <TaskOriginBlock origin={task.origin} agents={agents} />

        {/* Subject */}
        <div>
          <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Subject')}</label>
          <input
            type="text"
            value={subject}
            onChange={e => setSubject(e.target.value)}
            className="w-full text-xs bg-gray-800/50 text-gray-200 rounded px-2 py-1.5 mt-1 focus:outline-none focus:ring-1 focus:ring-gray-600"
          />
        </div>

        {/* Description */}
        <div>
          <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Description')}</label>
          <textarea
            value={description}
            onChange={e => setDescription(e.target.value)}
            placeholder={t('Add description...')}
            rows={3}
            className="w-full text-[11px] bg-gray-800/50 text-gray-300 placeholder-gray-600 rounded px-2 py-1.5 mt-1 resize-none focus:outline-none focus:ring-1 focus:ring-gray-600"
          />
        </div>

        {/* Result: what was actually done (F077) */}
        {(resultEditable || task.result) && (
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Result')}</label>
            {resultEditable ? (
              <textarea
                value={result}
                onChange={e => setResult(e.target.value)}
                placeholder={t('What was actually done...')}
                rows={3}
                className="w-full text-[11px] bg-gray-800/50 text-gray-300 placeholder-gray-600 rounded px-2 py-1.5 mt-1 resize-y focus:outline-none focus:ring-1 focus:ring-gray-600"
                data-testid="task-result"
              />
            ) : (
              <p className="text-[11px] text-gray-300 whitespace-pre-wrap mt-1">{task.result}</p>
            )}
          </div>
        )}

        {/* Assignee */}
        <div>
          <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Assignee')}</label>
          <select
            value={assigneeAgentId}
            onChange={e => setAssigneeAgentId(e.target.value)}
            disabled={task.scope === 'agent'}
            title={task.scope === 'agent' ? t("A card on an agent's own board stays that agent's. Use a team to share work.") : undefined}
            className="w-full text-[11px] bg-gray-800/50 text-gray-300 rounded px-2 py-1 mt-1 focus:outline-none focus:ring-1 focus:ring-gray-600 disabled:opacity-60"
          >
            <option value="">{t('Unassigned')}</option>
            {/* A project card can be for an agent this dashboard does not list (another host): show who it is for */}
            {assigneeAgentId && !agents.some(a => a.id === assigneeAgentId) && (
              <option value={assigneeAgentId}>{task.assigneeName || assigneeAgentId}</option>
            )}
            {agents.map(a => (
              <option key={a.id} value={a.id}>
                {a.label || a.name || a.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </div>

        {/* Also owned by: agents that share this card. It shows on their board too; they are not notified. */}
        <div data-testid="owners-picker">
          <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Also owned by')}</label>
          <div className="flex flex-wrap items-center gap-1 mt-1">
            {(task.owners || []).map((o, i) => (
              <span key={o} className="inline-flex items-center gap-1 text-[11px] bg-gray-800/70 text-gray-300 rounded px-1.5 py-0.5" data-testid="owner-chip">
                {task.ownerNames?.[i] || agentName(o) || o}
                <button
                  onClick={() => { const next = (task.owners || []).filter(x => x !== o); void onUpdate(task.id, { owners: next.length > 0 ? next : null }) }}
                  className="text-gray-500 hover:text-gray-200"
                  aria-label={t('Remove {o}', { o })}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
            <select
              value=""
              onChange={e => { if (e.target.value) void onUpdate(task.id, { owners: [...(task.owners || []), e.target.value] }) }}
              className="text-[11px] bg-gray-800/50 text-gray-400 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-gray-600"
              data-testid="owner-add"
              aria-label={t('Add an owner')}
            >
              <option value="">{t('+ Add an owner')}</option>
              {agents
                .filter(a => a.id !== (task.assigneeAgentId || task.ownerAgentId) && !(task.owners || []).some(o => o.toLowerCase() === a.id.toLowerCase() || o.toLowerCase() === (a.name || '').toLowerCase()))
                .map(a => <option key={a.id} value={a.id}>{a.label || a.name || a.id.slice(0, 8)}</option>)}
            </select>
          </div>
          <p className="text-[10px] text-gray-600 mt-1">{t('The card also shows on their board. They are not sent a message.')}</p>
        </div>

        {/* Organization: which company this card is for (otherwise its assignee's) */}
        {task.scope !== 'team' && (
          <div>
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Organization')}</label>
            <select
              value={org}
              onChange={e => setOrg(e.target.value)}
              className="w-full text-[11px] bg-gray-800/50 text-gray-300 rounded px-2 py-1 mt-1 focus:outline-none focus:ring-1 focus:ring-gray-600"
            >
              <option value="">{t("The assignee's organization")}</option>
              {orgChoices.map(o => <option key={o} value={o}>{o}</option>)}
            </select>
          </div>
        )}

        {/* Dependencies */}
        <DependencyPicker
          tasks={allTasks}
          selectedIds={blockedBy}
          onChange={setBlockedBy}
          excludeTaskId={task.id}
        />

        {/* Comments: instructions for the assignee */}
        {onAddComment && (
          <div className="pt-2 border-t border-gray-800/50 space-y-2" data-testid="task-comments">
            <label className="text-[10px] text-gray-500 uppercase tracking-wider">{t('Comments')}</label>
            {(task.comments || []).map(c => (
              <div key={c.id} className="text-[11px] bg-gray-800/40 rounded px-2 py-1.5">
                <div className="flex items-center gap-2 text-[10px] text-gray-500">
                  <span>{c.author.kind === 'operator' ? t('You') : (c.author.id ? agentName(c.author.id) || t('Agent') : t('Agent'))}</span>
                  <span>{new Date(c.createdAt).toLocaleString(getT().locale())}</span>
                  {c.author.kind === 'operator' && (
                    c.deliveredAt
                      ? <span className="text-emerald-400/80">{t('sent to the agent')}</span>
                      : <span className="flex items-center gap-1 text-red-400">
                          {t('not sent')}
                          {onRetryComment && (
                            <button onClick={() => retry(c.id)} disabled={commentBusy} className="flex items-center gap-0.5 text-blue-400 hover:text-blue-300 disabled:opacity-50">
                              <RotateCw className="w-2.5 h-2.5" />{t('Retry')}
                            </button>
                          )}
                        </span>
                  )}
                </div>
                <p className="text-gray-300 whitespace-pre-wrap break-words mt-0.5">{c.text}</p>
              </div>
            ))}
            <textarea
              value={commentText}
              onChange={e => setCommentText(e.target.value)}
              placeholder={task.assigneeAgentId ? t('Write an instruction for the agent...') : t('Assign someone first to send them an instruction')}
              rows={2}
              className="w-full text-[11px] bg-gray-800/50 text-gray-300 placeholder-gray-600 rounded px-2 py-1.5 resize-none focus:outline-none focus:ring-1 focus:ring-gray-600"
            />
            <div className="flex items-center gap-2">
              <button
                onClick={() => sendComment(true)}
                disabled={commentBusy || !commentText.trim() || !task.assigneeAgentId}
                className="flex items-center gap-1 text-[11px] px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded disabled:opacity-40"
              >
                <Send className="w-3 h-3" />{t('Send to agent')}
              </button>
              <button
                onClick={() => sendComment(false)}
                disabled={commentBusy || !commentText.trim()}
                className="text-[11px] px-2 py-1 text-gray-400 hover:text-gray-200 disabled:opacity-40"
                title={t('Keep it on the card; the agent is not told')}
              >
                {t('Save as note')}
              </button>
            </div>
            {commentNote && <p className="text-[10px] text-amber-400">{serverText(commentNote)}</p>}
            <p className="text-[10px] text-gray-600">{t('An operator comment is a convention on a trusted network, not proof of who wrote it.')}</p>
          </div>
        )}

        {/* Timestamps */}
        <div className="text-[10px] text-gray-600 space-y-0.5 pt-2 border-t border-gray-800/50">
          <p>{t('Created: {x}', { x: new Date(task.createdAt).toLocaleString(getT().locale()) })}</p>
          {task.startedAt && <p>{t('Started: {x}', { x: new Date(task.startedAt).toLocaleString(getT().locale()) })}</p>}
          {task.completedAt && <p>{t('Completed: {x}', { x: new Date(task.completedAt).toLocaleString(getT().locale()) })}</p>}
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between px-3 py-2 border-t border-gray-800">
        {confirmDelete ? (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-red-400">{t('Delete?')}</span>
            <button
              onClick={handleDelete}
              className="text-[11px] px-2 py-0.5 bg-red-600 hover:bg-red-500 text-white rounded transition-colors"
            >
              {t('Yes')}
            </button>
            <button
              onClick={() => setConfirmDelete(false)}
              className="text-[11px] px-2 py-0.5 bg-gray-700 hover:bg-gray-600 text-gray-300 rounded transition-colors"
            >
              {t('No')}
            </button>
          </div>
        ) : (
          <button
            onClick={handleDelete}
            className="flex items-center gap-1 text-[11px] text-red-400/70 hover:text-red-400 transition-colors"
          >
            <Trash2 className="w-3 h-3" />
            {t('Delete')}
          </button>
        )}
        {hasChanges && (
          <button
            onClick={handleSave}
            disabled={saving || !subject.trim()}
            className="text-[11px] px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded transition-colors disabled:opacity-50"
          >
            {saving ? t('Saving...') : t('Save')}
          </button>
        )}
      </div>
    </div>
  )
}
