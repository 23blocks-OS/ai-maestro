/**
 * F162: POST /api/agents/:id/parts. A remote agent's parts (the Jarvis cerebellum) run in its own machine
 * (agent-container/lib/parts-host.mjs); what they need of a host (the devices, the voice, a call, the agent's status and
 * chat) is a call here, with the agent's host bearer (the heartbeat's check), so every call acts as that agent: the
 * agent id comes from the path, never from the body. Each op runs this host's own lib/jarvis-deps.mjs function, the
 * same one a local agent's parts get. docs/design/remote-jarvis-agents.md
 */
import { getAgent } from '@/lib/agent-registry'
import { checkRemoteAgentBearer, isRemoteAgent } from '@/lib/remote-agent-client'
import { runFallback } from '@/lib/remote-parts.mjs'
import { invalidRequest, notFound, serviceError, type ServiceResult } from '@/services/service-errors'

type Deps = Record<string, any> & { device: Record<string, (...a: unknown[]) => unknown> }

const DEVICE_OPS = new Set(['look', 'show', 'showImage', 'express', 'health', 'listen'])
const PART_OPS = new Set(['say', 'prefetch', 'turnDone', 'partStatus', 'log'])
export const PARTS_OPS = ['agent', 'fallback', ...PART_OPS, ...DEVICE_OPS]

/** The host half of host.agentParts: buildJarvisDeps of server.mjs (it has the chat sockets for `log`) */
const hostDeps = (): Deps | undefined => (globalThis as { _agentPartsHost?: Deps })._agentPartsHost

export async function remotePartsCall(id: string, authorization: string | null | undefined, body: unknown, deps: Deps | undefined = hostDeps()): Promise<ServiceResult<{ value: unknown }>> {
  const agent = getAgent(id)
  if (!agent || agent.deletedAt) return notFound('Agent', id)
  if (!isRemoteAgent(agent)) return invalidRequest('Only a remote agent calls its parts on its host')
  const refused = await checkRemoteAgentBearer(agent, authorization)
  if (refused) return serviceError(refused.status === 401 ? 'unauthorized' : refused.status === 403 ? 'forbidden' : 'internal_error', refused.error, refused.status)

  const { op, args: rawArgs } = (body && typeof body === 'object' ? body : {}) as { op?: unknown; args?: unknown }
  const args = Array.isArray(rawArgs) ? rawArgs : []
  if (typeof op !== 'string' || !PARTS_OPS.includes(op)) return invalidRequest(`op must be one of: ${PARTS_OPS.join(', ')}`)

  if (op === 'agent') {
    const { typeConfigFor } = await import('@/lib/agent-types.mjs')
    return { data: { value: { agent, config: typeConfigFor(agent) ?? null } }, status: 200 }
  }
  if (op === 'fallback') return { data: { value: runFallback(agent.id, args[0]) }, status: 200 }

  if (!deps) return serviceError('internal_error', 'This host is still starting', 503)
  const fn = DEVICE_OPS.has(op) ? deps.device?.[op] : deps[op]
  if (typeof fn !== 'function') return serviceError('internal_error', `This host has no ${op}`, 501)
  try {
    // The first argument is the agent's id in every one of them: always this agent's
    const value = await fn(agent.id, ...args.slice(1))
    return { data: { value: value ?? null }, status: 200 }
  } catch (err) {
    return serviceError('internal_error', (err as Error).message || `${op} failed`, 502)
  }
}
