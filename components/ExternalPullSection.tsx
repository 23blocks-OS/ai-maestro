'use client'

/**
 * F169: the per-agent switch for the host's pull of outside AMP mail, and one line per outside registration
 * (address, last pull, last result). The status comes from GET /api/agents/:id/amp/fetch (proxied to the agent's
 * host), which never carries a key.
 */
import { useEffect, useState } from 'react'
import { useT } from '@/lib/i18n'
import type { Agent } from '@/types/agent'

interface ProviderLine { provider: string; address: string; result?: string; lastPullAt?: string; until?: string; detail?: string }
interface PullStatus { mode: 'on' | 'shadow' | 'off'; enabled: boolean; paused: boolean; providers: ProviderLine[] }

export default function ExternalPullSection({ agent, onToggle }: { agent: Agent; onToggle: (on: boolean) => void }) {
  const t = useT()
  const [status, setStatus] = useState<PullStatus | null>(null)

  useEffect(() => {
    let live = true
    const load = () => fetch(`/api/agents/${encodeURIComponent(agent.id)}/amp/fetch`)
      .then(r => (r.ok ? r.json() : null)).then(d => { if (live) setStatus(d) }).catch(() => {})
    load()
    const timer = setInterval(load, 30_000)
    return () => { live = false; clearInterval(timer) }
  }, [agent.id])

  const when = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString() : '')
  const resultText = (p: ProviderLine) => {
    switch (p.result) {
      case 'ok': return t('ok')
      case 'backoff': return t('backing off until {time}', { time: when(p.until) })
      case 'key_refused': return t('key refused: re-register with amp-register --force')
      case 'error': return t('error ({detail}), retrying at {time}', { detail: p.detail || '', time: when(p.until) })
      case 'shadow': return t('shadow mode: not pulled')
      case 'skipped': return t('not pulled: {why}', { why: p.detail || '' })
      default: return t('not pulled yet')
    }
  }

  return (
    <div className="text-xs text-gray-300" data-testid="external-pull">
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={agent.preferences?.externalPull !== false}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span>
          {t('Fetch mail from outside providers')}
          <span className="block text-gray-500">{t('The host pulls mail for this agent\'s outside AMP addresses every minute and right after a wake, and delivers it through the same checks and notifications as other messages.')}</span>
        </span>
      </label>
      {status && status.providers.length > 0 && (
        <ul className="mt-1 ml-6 space-y-0.5 text-gray-500">
          {status.mode === 'off' && <li>{t('Turned off on this host (AIM_EXTERNAL_PULL=off).')}</li>}
          {status.mode === 'shadow' && <li>{t('Trial mode on this host: nothing is fetched yet (AIM_EXTERNAL_PULL=shadow).')}</li>}
          {status.paused && <li>{t('Paused while the agent is transferred.')}</li>}
          {status.providers.map(p => (
            <li key={p.provider}>
              <span className="text-gray-400">{p.address || p.provider}</span>
              {' · '}{resultText(p)}
              {p.lastPullAt && <>{' · '}{t('last pull {time}', { time: when(p.lastPullAt) })}</>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
