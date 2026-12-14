/**
 * Wake / hibernate at the request level.
 *
 * POST /api/agents/[id]/wake and /hibernate take a loosely typed body, lowercase
 * the program, decide whether the agent lives on another host and proxy there.
 * That logic used to sit inline in the Next.js routes, so the headless router
 * (which called wakeAgent with the raw body and always acted locally) drifted
 * from it (B012). Both now call these two functions.
 */

import { wakeAgent, hibernateAgent, switchRuntimeMode, restartAgentResuming, type WakeAgentParams } from '@/services/agents-core-service'
import { personRestartBlocker } from '@/services/mcp-restart-service'
import { getAgent } from '@/lib/agent-registry'
import { findHostByAnyIdentifier, isLocalAgent, isSelf } from '@/lib/hosts-config'
import type { ServiceResult } from '@/services/service-errors'
import { agentParty, governanceCheck } from '@/lib/policy-check'
import { policyDeniedResult, type PolicyParty } from '@/lib/policy'
import { raisesMode } from '@/lib/freedom'
import { externalPullStatus, readRegistrations, schedulePullSoon, WAKE_PULL_DELAY_MS } from '@/lib/external-pull'
import { isRemoteAgent } from '@/lib/remote-agent-client'
import { invalidRequest, notFound } from '@/services/service-errors'

const PROXY_TIMEOUT_MS = 15000

function asObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
}

/**
 * The host to proxy to, or undefined for this one. The address in the body is the caller's word, so it only
 * picks one of the configured hosts and never is the address called; any other is ignored (the agent is ours, or a 404).
 * Both hostId AND hostUrl are checked: hostId can be stale after a hostname change while hostUrl still points at
 * this machine; without that the agent looks remote and we would proxy to ourselves in a loop.
 */
function remoteUrlOf(agentId: string, bodyHostUrl: unknown): string | undefined {
  const agent = getAgent(agentId)
  if (!isLocalAgent(agent)) return agent?.hostUrl
  if (typeof bodyHostUrl !== 'string' || isSelf(bodyHostUrl)) return undefined
  const known = findHostByAnyIdentifier(bodyHostUrl)
  return known && !isSelf(known.id) ? known.url : undefined
}

async function proxyPost(remoteHostUrl: string, agentId: string, action: 'wake' | 'hibernate' | 'runtime-mode' | 'restart' | 'amp/fetch', payload: unknown, label: string, method: 'POST' | 'GET' = 'POST'): Promise<ServiceResult<any>> {
  console.log(`[${label}] Agent ${agentId} is on remote host (${remoteHostUrl}), proxying...`)
  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS)
    const response = await fetch(`${remoteHostUrl.replace(/\/+$/, '')}/api/agents/${encodeURIComponent(agentId)}/${action}`, {
      method,
      ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
      signal: controller.signal,
    })
    clearTimeout(timeoutId)
    const data = await response.json()
    return { data, status: response.status }
  } catch (error) {
    console.error(`[${label}] Failed to proxy to remote host ${remoteHostUrl}:`, error)
    return { data: { error: `Remote host is unreachable (${remoteHostUrl})` } as any, status: 502 }
  }
}

/**
 * Wake an agent from a raw request body (anything JSON-parsed, or {} when the
 * body was missing or invalid). Remote agents are proxied to their host.
 */
export async function wakeAgentRequest(agentId: string, rawBody: unknown): Promise<ServiceResult<any>> {
  const body = asObject(rawBody)
  const startProgram = body.startProgram === false ? false : true
  const sessionIndex = typeof body.sessionIndex === 'number' ? body.sessionIndex : 0
  const program = typeof body.program === 'string' ? body.program.toLowerCase() : undefined
  const projectDirectory = typeof body.projectDirectory === 'string' ? body.projectDirectory : undefined
  const permissionMode = typeof body.permissionMode === 'string' ? body.permissionMode : undefined
  const allowHostFallback = body.allowHostFallback === true
  const remember = body.remember === true
  const launchOptions = body.launchOptions && typeof body.launchOptions === 'object' && !Array.isArray(body.launchOptions)
    ? (body.launchOptions as Record<string, string | boolean>)
    : undefined

  const agent = getAgent(agentId)
  const remoteHostUrl = remoteUrlOf(agentId, body.hostUrl)

  if (remoteHostUrl) {
    return proxyPost(remoteHostUrl, agentId, 'wake',
      { startProgram, sessionIndex, program, projectDirectory, permissionMode, allowHostFallback, remember, launchOptions }, 'Wake')
  }

  // A wake that runs the agent with more freedom than its setting is `agent.mode`, checked on the agent's host
  if (agent && raisesMode(agent.permissionMode, permissionMode as WakeAgentParams['permissionMode'])) {
    const refused = governanceCheck('agent.mode', agentParty(agent))
    if (refused) return policyDeniedResult(refused)
  }
  const woke = await wakeAgent(agentId, {
    startProgram, sessionIndex, program, projectDirectory,
    permissionMode: permissionMode as WakeAgentParams['permissionMode'],
    allowHostFallback,
    remember,
    launchOptions,
  })
  // F169: the agent's outside mail now, not at the next minute; 5 s so the program is up before a wake types into it
  if (woke.status >= 200 && woke.status < 300) schedulePullSoon(agent?.id || agentId, WAKE_PULL_DELAY_MS)
  return woke
}

/** Hibernate an agent from a raw request body; remote agents are proxied. */
export async function hibernateAgentRequest(agentId: string, rawBody: unknown): Promise<ServiceResult<any>> {
  const body = asObject(rawBody)
  const sessionIndex = typeof body.sessionIndex === 'number' ? body.sessionIndex : 0

  const remoteHostUrl = remoteUrlOf(agentId, body.hostUrl)

  if (remoteHostUrl) {
    return proxyPost(remoteHostUrl, agentId, 'hibernate', { sessionIndex }, 'Hibernate')
  }

  return hibernateAgent(agentId, { sessionIndex })
}

/** Switch an agent between terminal and streaming ({ mode }); remote agents are switched on their host. */
export async function runtimeModeRequest(agentId: string, rawBody: unknown): Promise<ServiceResult<any>> {
  const body = asObject(rawBody)
  const remoteHostUrl = remoteUrlOf(agentId, body.hostUrl)
  if (remoteHostUrl) return proxyPost(remoteHostUrl, agentId, 'runtime-mode', { mode: body.mode }, 'Mode')
  return switchRuntimeMode(agentId, body.mode)
}

/**
 * A person's "Restart now" (the profile, when changed MCP servers wait for a restart): stop the program and start it
 * again in the same conversation, on the agent's host. Never over an open question or approval, a running turn or
 * unsent text (personRestartBlocker, asked under the pane lock right before the stop): then 409 and nothing stops.
 */
export async function restartAgentRequest(agentId: string, rawBody: unknown): Promise<ServiceResult<any>> {
  const remoteHostUrl = remoteUrlOf(agentId, asObject(rawBody).hostUrl)
  if (remoteHostUrl) return proxyPost(remoteHostUrl, agentId, 'restart', {}, 'Restart')
  const r = await restartAgentResuming(agentId, { gate: async () => {
    const agent = getAgent(agentId)
    return agent ? personRestartBlocker(agent) : 'the agent is gone'
  } })
  const held = (r.data as { held?: string } | undefined)?.held
  if (held) return { data: { error: `Not restarted now: ${held}`, held }, status: 409 }
  return r
}

/**
 * POST /api/agents/:id/amp/fetch (F169): pull the agent's outside mail now. Answers 202 at once and pulls in the
 * background; it can only make a pull happen sooner (calls join the pull in flight, a new one starts at most every
 * 15 s). Body: optional { provider }. On a host that is not the agent's, proxied there, as wake is.
 */
export async function fetchExternalMailRequest(agentId: string, rawBody: unknown): Promise<ServiceResult<any>> {
  const body = asObject(rawBody)
  const remoteHostUrl = remoteUrlOf(agentId, body.hostUrl)
  if (remoteHostUrl) return proxyPost(remoteHostUrl, agentId, 'amp/fetch', typeof body.provider === 'string' ? { provider: body.provider } : {}, 'Fetch')
  const agent = getAgent(agentId)
  if (!agent) return notFound('Agent', agentId)
  if (isRemoteAgent(agent)) return invalidRequest('A remote agent pulls its own mail on its machine')
  let provider: string | null = null
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !readRegistrations(agent.id).usable.some(r => r.provider === body.provider)) {
      return notFound('Outside registration', String(body.provider))
    }
    provider = body.provider
  }
  return { data: { scheduled: schedulePullSoon(agent.id, 0, provider) }, status: 202 }
}

/** GET /api/agents/:id/amp/fetch (F169): per outside registration, the address, last pull and last result; never the key */
export async function externalMailStatusRequest(agentId: string): Promise<ServiceResult<any>> {
  const remoteHostUrl = remoteUrlOf(agentId, undefined)
  if (remoteHostUrl) return proxyPost(remoteHostUrl, agentId, 'amp/fetch', undefined, 'Fetch status', 'GET')
  const agent = getAgent(agentId)
  if (!agent) return notFound('Agent', agentId)
  return { data: externalPullStatus(agent.id), status: 200 }
}
