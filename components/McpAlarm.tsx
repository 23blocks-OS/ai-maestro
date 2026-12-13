import { Plug } from 'lucide-react'
import type { AgentMcpState } from '@/types/agent'
import { useT } from '@/lib/i18n'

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
