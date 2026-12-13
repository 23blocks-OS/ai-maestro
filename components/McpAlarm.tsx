'use client'

import { useState } from 'react'
import { Plug, RefreshCw } from 'lucide-react'
import type { AgentMcpState } from '@/types/agent'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

/**
 * The agent's own MCP servers on its card (per-agent MCP config): what its running program could not load, and a
 * restart waiting for an idle moment. Only what the server reports (listAgents `mcpState`); nothing is worked out here.
 */
export default function McpAlarm({ state }: { state?: AgentMcpState }) {
  const t = useT()
  if (!state) return null
  const names = (reason: string) => (state.omitted || []).filter(o => o.reason === reason).map(o => o.name).join(', ')
  const lines = [
    names('token') && t('MCP token missing: {names}', { names: names('token') }),
    names('url') && t('MCP token is for another URL: {names}', { names: names('url') }),
    names('invalid') && t('MCP server left out (invalid entry): {names}', { names: names('invalid') }),
    state.tooOld && t('MCP servers not loaded: the agent server is too old'),
    state.unsupported && t('MCP servers not loaded: this program cannot take per-agent servers'),
    state.pending && t('MCP servers changed: restarts when idle'),
    state.manual && t('MCP servers changed: restart the agent to apply'),
    state.restartFailed && t('MCP restart failed: the agent stopped and did not start again. Wake it.'),
  ].filter(Boolean) as string[]
  if (!lines.length) return null
  const onlyPending = lines.length === 1 && state.pending
  return (
    <span role="img" aria-label={lines.join('. ')} title={lines.join('\n')} data-testid="mcp-alarm"
      className={`flex items-center justify-center w-5 h-5 rounded-full flex-shrink-0 ${state.restartFailed ? 'bg-red-500/90 text-white' : onlyPending ? 'bg-sky-500/20 text-sky-300' : 'bg-amber-500/20 text-amber-300'}`}>
      <Plug className="w-3 h-3" />
    </span>
  )
}

/**
 * The profile's "Restart now", shown only while the server says changed MCP servers wait for a restart (`pending` for
 * Claude Code, `manual` for other programs). The server refuses, and stops nothing, over an open question, approval,
 * running turn or unsent text (POST /api/agents/[id]/restart).
 */
export function McpRestartNow({ agentId, baseUrl = '', state }: { agentId: string; baseUrl?: string; state?: AgentMcpState }) {
  const t = useT()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  if (!state?.pending && !state?.manual) return null
  const restart = async () => {
    setBusy(true)
    setResult(null)
    try {
      const res = await fetch(`${baseUrl}/api/agents/${encodeURIComponent(agentId)}/restart`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      setResult(res.ok ? { ok: true, text: t('Restarted with its new MCP servers') } : { ok: false, text: serverText(data.error || `HTTP ${res.status}`) })
    } catch (e) {
      setResult({ ok: false, text: serverText((e as Error).message) })
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }
  if (result?.ok) return <p className="text-xs text-green-400" role="status" data-testid="mcp-restart-now">{result.text}</p>
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200" data-testid="mcp-restart-now">
      <Plug className="w-3.5 h-3.5 flex-shrink-0" />
      <span className="flex-1 min-w-[12rem]">{state.manual ? t('MCP servers changed: restart the agent to apply') : t('MCP servers changed: restarts when idle')}</span>
      {confirming ? (
        <>
          <span className="w-full text-gray-300">{t('It stops and starts again in the same conversation. Not done while it works, asks something or has unsent text.')}</span>
          <button type="button" onClick={restart} disabled={busy} className="flex items-center gap-1 px-2 py-1 rounded bg-amber-600 text-white disabled:opacity-50">
            <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />{' '}{t('Restart')}
          </button>
          <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="px-2 py-1 rounded border border-gray-700 text-gray-300">{t('Keep')}</button>
        </>
      ) : (
        <button type="button" onClick={() => { setResult(null); setConfirming(true) }} className="flex items-center gap-1 px-2 py-1 rounded border border-amber-500/50 hover:bg-amber-500/20">
          <RefreshCw className="w-3 h-3" />{' '}{t('Restart now')}
        </button>
      )}
      {result && <span className="w-full text-red-400" role="status">{result.text}</span>}
    </div>
  )
}
