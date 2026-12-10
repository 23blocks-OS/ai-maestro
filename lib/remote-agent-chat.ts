/**
 * Chat with a remote agent (another machine): the dashboard chat (server.mjs chat:send) and the REST chat send
 * (services/agents-chat-service.ts) both type through the agent's API with the same guard and proof as a local
 * pane: chatPreflight (a bare shell would run the text; a live permission menu would take Enter as an answer),
 * then deliverAndVerify.
 */
import { chatPreflight, deliverAndVerify, NOT_SUBMITTED_MESSAGE, withPaneLock } from '@/lib/chat-verify.mjs'
import { remoteClientFor, remoteSessionExists, type RemoteAgentClient } from '@/lib/remote-agent-client'
import type { Agent } from '@/types/agent'

export type RemoteChatResult = { ok: true } | { ok: false; error: string; unreachable?: boolean }

export async function sendRemoteChat(
  agent: Pick<Agent, 'id' | 'name' | 'deployment' | 'program'>,
  message: string,
  client?: RemoteAgentClient,
  answering = false
): Promise<RemoteChatResult> {
  try {
    const remote = client ?? remoteClientFor(agent)
    const state = await remote.status()
    if (!remoteSessionExists(state)) return { ok: false, error: 'Agent session is not online' }
    // No program running in the session means its pane is a shell, which would run the text as a command
    const refusal = chatPreflight({ atShell: !state.running, paneText: await remote.capture(200), program: agent.program, answering })
    if (refusal) return { ok: false, error: refusal }
    const { submitted } = await withPaneLock(`remote:${agent.id}`, () => deliverAndVerify(message, {
      capture: () => remote.capture(200),
      deliver: () => remote.input(message, { literal: true, enter: true }),
      clear: (count: number) => remote.input('BSpace', { literal: false, enter: false, repeat: count }),
    }))
    return submitted ? { ok: true } : { ok: false, error: NOT_SUBMITTED_MESSAGE }
  } catch (err) {
    return { ok: false, unreachable: true, error: `The remote agent could not be reached: ${(err as Error).message}` }
  }
}
