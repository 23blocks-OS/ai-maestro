'use client'

/** Settings > Desktop: turn back on the sidebar widgets closed with their X. Per browser (hooks/useDesktopWidgets.ts). */
import { Monitor, ToggleLeft, ToggleRight } from 'lucide-react'
import { useT } from '@/lib/i18n'
import { useDesktopWidgets, type DesktopWidget } from '@/hooks/useDesktopWidgets'

export default function DesktopSection() {
  const t = useT()
  const { widgets, setShown } = useDesktopWidgets()
  const rows: { id: DesktopWidget; label: string; description: string }[] = [
    { id: 'hosts', label: t('Hosts list'), description: t('The hosts in the sidebar, to filter agents by host.') },
    { id: 'activity', label: t('Activity monitor'), description: t('The agent signals board at the top of the sidebar.') },
    { id: 'appBanner', label: t('Get-the-app banner'), description: t('The line in the sidebar that opens the code to connect the phone app.') },
  ]

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white mb-2 flex items-center gap-2">
          <Monitor className="w-6 h-6" />{' '}{t('Desktop')}
        </h1>
        <p className="text-gray-400 text-sm">{t('What the sidebar shows in this browser.')}</p>
      </div>
      <div className="space-y-3">
        {rows.map(({ id, label, description }) => (
          <div key={id} className="bg-gray-900/50 border border-gray-800 rounded-lg p-4 flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-gray-100">{label}</div>
              <div className="text-xs text-gray-400 mt-0.5">{description}</div>
            </div>
            <button type="button" role="switch" aria-checked={widgets[id]} aria-label={label} onClick={() => setShown(id, !widgets[id])} className={widgets[id] ? 'text-emerald-400' : 'text-gray-500'} title={widgets[id] ? t('On') : t('Off')}>
              {widgets[id] ? <ToggleRight className="w-8 h-8" /> : <ToggleLeft className="w-8 h-8" />}
            </button>
          </div>
        ))}
      </div>
    </div>
  )
}
