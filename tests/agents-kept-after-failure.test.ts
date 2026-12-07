/**
 * A refresh of the agent list that fails keeps the host's last list (hooks/useAgents.ts keptAfterFailure). This
 * page's own host that only answered late is up: its agents keep their live status instead of Unknown (2026-12-07,
 * the sidebar signals board said "nothing working" with the hosts-down lines while the terminal said Working).
 */
import { describe, it, expect } from 'vitest'
import { keptAfterFailure } from '@/hooks/useAgents'
import { presenceFromActivity } from '@/lib/agent-presence'

const result = (isSelf: boolean): any => ({
  hostId: isSelf ? 'here' : 'peer', success: true,
  response: { agents: [{ id: 'a1', name: 'acme', lifecycle: 'running', hostId: isSelf ? 'here' : 'peer' }], stats: {}, hostInfo: { id: 'x', isSelf } },
})
const abort = Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' })
const activity = { acme: { lastActivity: '', status: 'active' as const } }
const presence = (r: any) => presenceFromActivity(activity, r.response.agents[0])

describe('keptAfterFailure', () => {
  it('this host answering late keeps its agents live', () => {
    expect(presence(keptAfterFailure(result(true), abort))).toBe('working')
  })
  it('this host not answering at all (down) shows its agents as Unknown', () => {
    expect(presence(keptAfterFailure(result(true), new TypeError('Failed to fetch')))).toBe('unknown')
  })
  it('a peer that fails shows its agents as Unknown, late or not', () => {
    expect(presence(keptAfterFailure(result(false), abort))).toBe('unknown')
    expect(presence(keptAfterFailure(result(false), new Error('peer is not reachable from this host')))).toBe('unknown')
  })
})
