'use client'

import { Check, X } from 'lucide-react'
import type { HostCapabilities } from '@/lib/host-capabilities'
import { useT, msg } from '@/lib/i18n'

/** Short names for the chips; the full meaning and the reason are in each chip's tooltip */
const SHORT: Record<string, string> = {
  meetings: msg('Meetings'), publicMeetings: msg('Public meeting page'), lipSyncFace: msg('Lip-synced face'), agentVoice: msg('Agent voice'),
  localVoice: msg('Local voice'), speakingSide: msg('Speaking side'), heavyWork: msg('Heavy work'),
}
const FULL: Record<string, string> = {
  meetings: msg('Host meetings (room, transcription, agents in the room)'), publicMeetings: msg('Public meeting page for guests'),
  lipSyncFace: msg("An agent's lip-synced face in meetings"), agentVoice: msg('Agent voice (speech and hearing)'),
  localVoice: msg('Local voice models (no cloud)'), speakingSide: msg("Jarvis agents' fast voice (Claude Code and the Jarvis module installed)"),
  heavyWork: msg('Heavy work (indexing, many agents)'),
}

/** What a host can and cannot run (F109), each with its reason */
export default function HostCapabilitiesRow({ caps }: { caps: HostCapabilities | undefined }) {
  const t = useT()
  if (!caps) return null
  const f = caps.facts
  return (
    <div className="mt-3">
      <div className="text-xs text-gray-500 mb-1.5">
        {t('{memoryGB} GB memory', { memoryGB: f.memoryGB })} · {f.cpus} CPUs{f.diskFreeGB !== null ? ` · ${t('{diskFreeGB} GB free on disk', { diskFreeGB: f.diskFreeGB })}` : ''} · {f.platform}/{f.arch}
      </div>
      <ul className="flex flex-wrap gap-1.5" aria-label={t('What this host can run')}>
        {Object.entries(caps.capabilities).map(([name, c]) => (
          <li
            key={name}
            title={`${t(FULL[name] || name)}: ${c.can ? t('yes') : t('no')}, ${c.why}${c.byOperator ? ` ${t('(set by the operator)')}` : ''}`}
            className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded border ${c.can ? 'bg-green-500/10 border-green-500/30 text-green-400' : 'bg-gray-500/10 border-gray-600/40 text-gray-500'}`}
          >
            {c.can ? <Check className="w-3 h-3" aria-hidden /> : <X className="w-3 h-3" aria-hidden />}
            <span>{t(SHORT[name] || name)}</span>
            <span className="sr-only">{c.can ? t('can run') : t('cannot run')}: {c.why}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
