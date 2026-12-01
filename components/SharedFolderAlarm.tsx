import { CopyX } from 'lucide-react'
import type { AgentView as Agent } from '@/types/agent'

/** Amber on an agent card when more than one Claude program runs in its folder: each reads the agent's mail. */
export default function SharedFolderAlarm({ shared }: { shared?: Agent['sharedFolder'] }) {
  if (!shared || shared.length < 2) return null
  const detail = `${shared.length} Claude programs run in this agent's folder and share its mailbox: ${shared.map(s => `pid ${s.pid} (${s.where})`).join(', ')}. Close the one that is not the agent.`
  return (
    <span role="img" aria-label={`${shared.length} Claude programs in this agent's folder`} title={detail} data-testid="shared-folder-alarm"
      className="flex items-center justify-center w-5 h-5 rounded-full flex-shrink-0 bg-amber-500/20 text-amber-300">
      <CopyX className="w-3 h-3" />
    </span>
  )
}
