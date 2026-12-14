'use client'

/**
 * Settings > Registrations: with approval required, POST /api/v1/register lands an agent or gateway as pending
 * (its key cannot send or receive). The owner approves (the same key goes live) or rejects (key revoked, member deleted).
 * Reads and writes this host only, through /api/registrations.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, RefreshCw, UserCheck, X } from 'lucide-react'
import { useT, getT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'
import type { PendingRegistration } from '@/services/amp-registrations-service'

export interface RegistrationsState {
  approvalRequired: boolean
  pending: PendingRegistration[]
  confirming: string | null
  error: string | null
}

type Fetch = (url: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>

const apiError = (body: { message?: string; error?: string }, status: number) =>
  body.message || body.error || getT()('HTTP {status}', { status })

/** Approve at once; reject only on the second click for the same row (the inline confirm). */
export async function decideRegistration(
  state: RegistrationsState, id: string, action: 'approve' | 'reject', fetchFn: Fetch = fetch,
): Promise<RegistrationsState> {
  if (action === 'reject' && state.confirming !== id) return { ...state, confirming: id, error: null }
  try {
    const res = await fetchFn(`/api/registrations/${encodeURIComponent(id)}/${action}`, { method: 'POST' })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { ...state, confirming: null, error: apiError(body, res.status) }
    return { ...state, confirming: null, error: null, pending: state.pending.filter(p => p.id !== id) }
  } catch (e) {
    return { ...state, confirming: null, error: (e as Error).message }
  }
}

const shortFingerprint = (fp: string) => (fp.length > 20 ? `${fp.slice(0, 20)}…` : fp)

interface ViewProps {
  state: RegistrationsState
  loading: boolean
  busy: string | null
  onRefresh: () => void
  onToggle: (value: boolean) => void
  onDecide: (id: string, action: 'approve' | 'reject') => void
  onCancel: () => void
  onDismiss: () => void
}

export function RegistrationsView({ state, loading, busy, onRefresh, onToggle, onDecide, onCancel, onDismiss }: ViewProps) {
  const t = useT()
  return (
    <div className="p-8 max-w-4xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">{t('Pending registrations')}</h1>
          <p className="text-gray-400">
            {t('Agents and gateways that registered on this host and wait for your approval. Until you approve one, its key cannot send or receive messages.')}
          </p>
        </div>
        <button
          onClick={onRefresh}
          disabled={loading}
          className="flex items-center gap-2 px-3 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg transition-all disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          {t('Refresh')}
        </button>
      </div>

      <label className="flex items-center gap-2 mb-6 text-sm text-gray-300">
        <input type="checkbox" checked={state.approvalRequired} disabled={busy === 'setting'} onChange={e => onToggle(e.target.checked)} />
        {t('Require my approval for new registrations')}
      </label>

      {state.error && (
        <div role="alert" className="flex items-center gap-2 p-4 mb-6 bg-red-500/10 border border-red-500/30 rounded-lg text-red-300">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{serverText(state.error)}</span>
          <button onClick={onDismiss} className="ml-auto hover:text-red-200" aria-label={t('Dismiss')}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {state.pending.length === 0 ? (
        <div className="text-center p-12 bg-gray-800/50 rounded-xl border border-gray-700">
          <div className="w-16 h-16 rounded-full bg-blue-500/10 flex items-center justify-center mx-auto mb-4">
            <UserCheck className="w-8 h-8 text-blue-400" />
          </div>
          <h3 className="text-lg font-semibold text-gray-200 mb-2">{loading ? t('Loading…') : t('No registration waits for approval')}</h3>
          {!loading && <p className="text-gray-400 max-w-md mx-auto">
            {state.approvalRequired
              ? t('A new registration shows here until you approve or reject it.')
              : t('Approval is off: new registrations are active at once.')}
          </p>}
        </div>
      ) : (
        <ul className="space-y-4">
          {state.pending.map(r => (
            <li key={r.id} className="bg-gray-800/50 rounded-xl border border-gray-700 p-5">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span className="font-medium text-gray-100">{r.label || r.name}</span>
                <span className="px-2 py-0.5 text-xs rounded bg-gray-700 text-gray-300">{r.kind === 'assistant' ? t('gateway') : t('agent')}</span>
                {r.platform && <span className="text-xs text-gray-400">{r.platform}</span>}
                {r.registeredAt && <span className="ml-auto text-xs text-gray-500">{new Date(r.registeredAt).toLocaleString()}</span>}
              </div>
              {r.address && <p className="text-sm text-gray-300 mb-1 break-all">{r.address}</p>}
              {r.fingerprint && (
                <p className="text-xs text-gray-500 mb-3 font-mono" title={r.fingerprint}>
                  {t('Key fingerprint {fingerprint}', { fingerprint: shortFingerprint(r.fingerprint) })}
                </p>
              )}
              {state.confirming === r.id ? (
                <div role="group" aria-labelledby={`reject-${r.id}`} className="flex flex-wrap items-center gap-2" onKeyDown={e => { if (e.key === 'Escape') onCancel() }}>
                  <span id={`reject-${r.id}`} className="text-sm text-red-300">{t('Reject {name}? Its key is revoked and the registration is deleted.', { name: r.label || r.name })}</span>
                  <button
                    onClick={() => onDecide(r.id, 'reject')}
                    disabled={busy !== null}
                    className="px-3 py-1.5 text-sm bg-red-600 hover:bg-red-500 text-white rounded-lg transition-all disabled:opacity-50"
                  >
                    {t('Yes, reject')}
                  </button>
                  <button
                    autoFocus
                    onClick={onCancel}
                    disabled={busy !== null}
                    className="px-3 py-1.5 text-sm bg-gray-700 hover:bg-gray-600 text-gray-200 rounded-lg transition-all disabled:opacity-50"
                  >
                    {t('Cancel')}
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => onDecide(r.id, 'approve')}
                    disabled={busy !== null}
                    className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-all disabled:opacity-50"
                  >
                    {t('Approve')}
                  </button>
                  <button
                    onClick={() => onDecide(r.id, 'reject')}
                    disabled={busy !== null}
                    className="px-3 py-1.5 text-sm bg-gray-700 hover:bg-gray-600 text-gray-200 rounded-lg transition-all disabled:opacity-50"
                  >
                    {t('Reject')}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default function RegistrationsSection() {
  const [state, setState] = useState<RegistrationsState>({ approvalRequired: false, pending: [], confirming: null, error: null })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  // A GET that started before a decision or a newer GET is stale: drop its answer
  const seq = useRef(0)
  const loadFailed = useRef(false)

  const load = useCallback(async () => {
    const mine = ++seq.current
    setLoading(true)
    try {
      const res = await fetch('/api/registrations')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(apiError(data, res.status))
      if (mine !== seq.current) return
      const clear = loadFailed.current
      loadFailed.current = false
      setState(s => ({ ...s, approvalRequired: data.approvalRequired === true, pending: data.pending || [], error: clear ? null : s.error }))
    } catch (e) {
      if (mine !== seq.current) return
      loadFailed.current = true
      setState(s => ({ ...s, error: (e as Error).message }))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    const timer = setInterval(load, 15_000)
    return () => clearInterval(timer)
  }, [load])

  const onDecide = async (id: string, action: 'approve' | 'reject') => {
    setBusy(id)
    seq.current++
    const next = await decideRegistration(state, id, action)
    const removed = !next.pending.some(p => p.id === id)
    // Merge into the current state: a poll may have changed the list while the POST ran
    setState(s => ({ ...s, confirming: next.confirming, error: next.error, pending: removed ? s.pending.filter(p => p.id !== id) : s.pending }))
    setBusy(null)
    if (removed) load()
  }

  const onToggle = async (approvalRequired: boolean) => {
    setBusy('setting')
    seq.current++
    try {
      const res = await fetch('/api/registrations', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalRequired }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) setState(s => ({ ...s, error: apiError(data, res.status) }))
      else setState(s => ({ ...s, approvalRequired: data.approvalRequired === true, error: null }))
    } catch (e) {
      setState(s => ({ ...s, error: (e as Error).message }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <RegistrationsView
      state={state}
      loading={loading}
      busy={busy}
      onRefresh={load}
      onToggle={onToggle}
      onDecide={onDecide}
      onCancel={() => setState(s => ({ ...s, confirming: null }))}
      onDismiss={() => setState(s => ({ ...s, error: null }))}
    />
  )
}
