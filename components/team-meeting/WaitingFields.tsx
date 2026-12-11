'use client'

import type { Agent } from '@/types/agent'
import { useT } from '@/lib/i18n'

/** Who a card waits on: the operator, someone outside, on hold, or one of the agents. */
export default function WaitingFields({
  agents, on, note, onChange,
}: {
  agents: Agent[]
  on: string
  note: string
  onChange: (next: { on: string; note: string }) => void
}) {
  const t = useT()
  return (
    <div className="space-y-1.5" data-testid="waiting-fields">
      <select
        value={on}
        onChange={e => onChange({ on: e.target.value, note })}
        className="w-full text-[11px] bg-gray-800/50 text-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-gray-600"
        aria-label={t('Waiting on')}
      >
        <option value="operator">{t('Waiting on you')}</option>
        <option value="outside">{t('Waiting on someone outside')}</option>
        <option value="hold">{t('On hold')}</option>
        {agents.length > 0 && (
          <optgroup label={t('Waiting on an agent')}>
            {agents.map(a => (
              <option key={a.id} value={a.id}>{a.label || a.name || a.id.slice(0, 8)}</option>
            ))}
          </optgroup>
        )}
      </select>
      <input
        type="text"
        value={note}
        onChange={e => onChange({ on, note: e.target.value })}
        placeholder={t('What exactly? (optional)')}
        maxLength={200}
        className="w-full text-[11px] bg-gray-800/50 text-gray-300 placeholder-gray-600 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-gray-600"
      />
    </div>
  )
}
