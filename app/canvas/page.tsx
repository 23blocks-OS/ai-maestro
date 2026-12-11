'use client'

import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import CanvasPanel from '@/components/CanvasPanel'
import { useHosts } from '@/hooks/useHosts'
import { getAgentBaseUrl } from '@/lib/agent-utils'
import { canvasHost } from '@/lib/canvas-page'
import { isSafeAgentId } from '@/lib/safe-ids'
import { useT } from '@/lib/i18n'

/** One canvas page alone: /canvas?agent=<id>&host=<host id>&file=<path>. The host is looked up, never used as a URL. */
function CanvasPage() {
  const t = useT()
  const params = useSearchParams()
  const agent = params.get('agent')
  const hostId = params.get('host')
  const file = params.get('file')
  const { hosts, error } = useHosts()
  const host = hostId ? canvasHost(hosts, hostId) : undefined

  if (!file || !isSafeAgentId(agent)) return <Message text={t('This link does not name an agent and a page.')} />
  if (hostId && !host) {
    if (hosts.length) return <Message text={t('This dashboard does not know the host "{hostId}".', { hostId })} />
    return <Message text={error ? t('The list of hosts could not be loaded. Trying again...') : t('Loading...')} />
  }
  return (
    <div className="h-dvh w-full flex">
      <CanvasPanel agentId={agent} hostId={host?.id} hostUrl={getAgentBaseUrl(host && { hostUrl: host.url, isSelf: host.isSelf })} isActive onlyFile={file} />
    </div>
  )
}

function Message({ text }: { text: string }) {
  return <div role="status" className="h-dvh flex items-center justify-center p-6 text-center text-gray-400">{text}</div>
}

export default function Page() {
  const t = useT()
  return <Suspense fallback={<Message text={t('Loading...')} />}><CanvasPage /></Suspense>
}
