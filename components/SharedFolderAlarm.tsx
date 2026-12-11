import { CopyX } from 'lucide-react'
import type { AgentView as Agent } from '@/types/agent'
import { useT } from '@/lib/i18n'

/** Amber on an agent card when more than one Claude program runs in its folder: each reads the agent's mail. */
export default function SharedFolderAlarm({ shared }: { shared?: Agent['sharedFolder'] }) {
  const t = useT()
  if (!shared || shared.length < 2) return null
  const detail = t("{n} Claude programs run in this agent's folder and share its mailbox: {map}. Close the one that is not the agent.", { n: shared.length, map: shared.map(s => t('pid {pid} ({where})', { pid: s.pid, where: s.where })).join(', ') })
  return (
    <span role="img" aria-label={t("{n} Claude programs in this agent's folder", { n: shared.length })} title={detail} data-testid="shared-folder-alarm"
      className="flex items-center justify-center w-5 h-5 rounded-full flex-shrink-0 bg-amber-500/20 text-amber-300">
      <CopyX className="w-3 h-3" />
    </span>
  )
}
