import { Radio } from 'lucide-react'
import type { AgentView } from '@/types/agent'
import { useT } from '@/lib/i18n'

/** F083: which of the agent's ADP devices is active, so a person can always see where the agent is present. */
export default function ActiveDeviceChip({ device, compact = false }: { device?: AgentView['activeDevice']; compact?: boolean }) {
  const t = useT()
  if (!device) return null
  const title = t('Active device: {name}', { name: device.name })
  return (
    <span title={title} aria-label={title} data-testid="active-device"
      className="flex items-center gap-1 min-w-0 flex-shrink text-[11px] leading-tight text-green-300">
      <Radio className="w-3 h-3 flex-shrink-0" />
      {!compact && <span className="truncate max-w-[10rem]">{device.name}</span>}
    </span>
  )
}
