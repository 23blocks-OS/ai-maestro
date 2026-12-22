/**
 * The canvas of a remote agent (deployment provider 'remote'). Its pages are on its own machine, so the agent server
 * there is asked (lib/remote-agent-client.ts: the agent's bearer, timeouts, response caps) and clicks are saved there.
 * A machine that does not answer, or an agent server without the routes, is said so: never an empty canvas.
 */
import { isRemoteAgent, remoteClientFor, RemoteAgentError, type RemoteAgentClient } from '@/lib/remote-agent-client'
import { normalizeTags } from '@/lib/canvas-tags'
import { serviceError, invalidRequest, notFound, type ServiceResult } from '@/services/service-errors'
import type { Agent } from '@/types/agent'
import type { CanvasFile, CanvasInteraction } from '@/services/agents-canvas-service'

export { isRemoteAgent }

/** Runs one call on the agent server and words its failure for the Canvas tab */
export async function onRemoteCanvas<T>(
  agent: Agent,
  run: (client: RemoteAgentClient) => Promise<T>,
  file?: string,
): Promise<{ value: T } | ServiceResult<never>> {
  const name = agent.name || agent.id
  if (agent.deployment?.cloud?.status === 'stopped') return serviceError('operation_failed', `${name} is stopped. Wake it to see its canvas.`, 409)
  let client: RemoteAgentClient | undefined
  try {
    client = remoteClientFor(agent)
    return { value: await run(client) }
  } catch (err) {
    const status = err instanceof RemoteAgentError ? err.status : undefined
    if (status === 404) {
      // Either the page is gone, or the agent server is from before the canvas routes
      const features = await client!.status().then(s => s.features, () => undefined)
      if (!features?.includes('canvas')) return serviceError('operation_failed', `${name} runs an older agent server that cannot show its canvas. Update the agent's machine.`, 501)
      if (file) return notFound('Canvas file', file)
    }
    if (status === 400 || status === 403) return invalidRequest(`${name} refused this canvas request`)
    if (status === 413) return serviceError('operation_failed', 'This is too large for the canvas', 413)
    console.warn(`[Remote canvas] ${name}: ${(err as Error).message}`)
    return serviceError('operation_failed', `${name} did not answer, so its canvas cannot be shown`, 502)
  }
}

/** The agent server's listing, checked field by field: its machine runs programs we do not control */
export function remoteCanvasFiles(listed: { files?: unknown[] } | null | undefined): CanvasFile[] {
  const out: CanvasFile[] = []
  for (const raw of Array.isArray(listed?.files) ? listed!.files!.slice(0, 500) : []) {
    const f = raw as Partial<CanvasFile> | null
    if (!f || typeof f.name !== 'string' || typeof f.path !== 'string' || f.path.includes('..') || f.path.startsWith('/')) continue
    if (typeof f.size !== 'number' || typeof f.modifiedAt !== 'string') continue
    out.push({ name: f.name, path: f.path, size: f.size, modifiedAt: f.modifiedAt, tags: normalizeTags(f.tags) })
  }
  return out
}

export const remoteCanvasRecords = (listed: { interactions?: unknown[] } | null | undefined): CanvasInteraction[] =>
  (Array.isArray(listed?.interactions) ? listed!.interactions! : []).filter((r): r is CanvasInteraction => !!r && typeof r === 'object').slice(0, 200)
