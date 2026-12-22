'use client'

/** Settings > Deleted agents: what can still be restored, on every host of the mesh (30 days, AMP 22.5.5). */
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, RotateCcw } from 'lucide-react'
import { useHosts } from '@/hooks/useHosts'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface DeletedAgent { id: string; name: string; label?: string; deletedAt: string; restorableUntil: string; mail: boolean; hostName: string; baseUrl: string }

export default function DeletedAgentsSection() {
  const t = useT()
  const { hosts } = useHosts()
  const [agents, setAgents] = useState<DeletedAgent[] | null>(null)
  const [unread, setUnread] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null)
  // useHosts gives a new array on every refresh; load again only when the hosts themselves change
  const key = JSON.stringify(hosts.map(h => [h.name || h.id, h.isSelf ? '' : h.url]))

  const load = useCallback(async () => {
    const list = JSON.parse(key) as [string, string][]
    if (list.length === 0) return
    const missing: string[] = []
    const all = await Promise.all(list.map(async ([hostName, baseUrl]) => {
      try {
        const res = await fetch(`${baseUrl}/api/agents/deleted`, { signal: AbortSignal.timeout(10_000) })
        if (!res.ok) throw new Error(String(res.status))
        return ((await res.json()).agents as DeletedAgent[]).map(a => ({ ...a, hostName, baseUrl }))
      } catch {
        missing.push(hostName)
        return []
      }
    }))
    setAgents(all.flat().sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)))
    setUnread(missing)
  }, [key])
  useEffect(() => { void load() }, [load])

  const restore = async (a: DeletedAgent) => {
    setBusy(a.id)
    setNote(null)
    try {
      const res = await fetch(`${a.baseUrl}/api/agents/${encodeURIComponent(a.id)}/restore`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      setNote(res.ok
        ? { error: false, text: t('{name} is back. Wake it to use it.', { name: a.label || a.name }) }
        : { error: true, text: serverText(body.message || body.error || t('HTTP {status}', { status: res.status })) })
      await load()
    } catch (e) {
      setNote({ error: true, text: (e as Error).message })
    } finally {
      setBusy(null)
    }
  }

  const day = (iso: string) => new Date(iso).toLocaleDateString()
  return (
    <div className="p-8 max-w-4xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-white mb-1">{t('Deleted agents')}</h1>
          <p className="text-gray-400">{t('A deleted agent can be restored for 30 days, with its messages and its identity.')}</p>
        </div>
        <button onClick={() => void load()} className="flex items-center gap-2 px-3 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg transition-all">
          <RefreshCw className="w-4 h-4" />
          {t('Refresh')}
        </button>
      </div>
      {note && <p role={note.error ? 'alert' : 'status'} className={`mb-4 text-sm ${note.error ? 'text-red-300' : 'text-green-300'}`}>{note.text}</p>}
      {unread.length > 0 && <p className="mb-4 text-sm text-amber-300">{t('Could not read: {hosts}', { hosts: unread.join(', ') })}</p>}
      {agents?.length === 0 && <p className="text-gray-500">{t('No deleted agents.')}</p>}
      <ul className="space-y-2">
        {agents?.map(a => (
          <li key={`${a.baseUrl}:${a.id}`} className="flex items-center justify-between gap-4 p-4 bg-gray-800/50 border border-gray-700 rounded-lg">
            <div>
              <div className="font-medium text-white">{a.label || a.name}</div>
              <div className="text-sm text-gray-400">
                {t('{host} · deleted {date} · can be restored until {until}', { host: a.hostName, date: day(a.deletedAt), until: day(a.restorableUntil) })}
              </div>
              {!a.mail && <div className="text-sm text-amber-300">{t('Its messages were not kept.')}</div>}
            </div>
            <button
              onClick={() => void restore(a)}
              disabled={busy !== null}
              className="flex items-center gap-2 px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm rounded-lg transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              {t('Restore')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
