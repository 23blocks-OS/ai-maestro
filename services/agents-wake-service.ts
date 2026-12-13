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
import { findHostByAnyIdentifier, isSelf } from '@/lib/hosts-config'
import type { ServiceResult } from '@/services/service-errors'
import { agentParty, governanceCheck } from '@/lib/policy-check'
import { policyDeniedResult, type PolicyParty } from '@/lib/policy'
import { raisesMode } from '@/lib/freedom'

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
  const isLocalAgent = !agent?.hostId || isSelf(agent.hostId) || (agent?.hostUrl ? isSelf(agent.hostUrl) : false)
  if (!isLocalAgent) return agent?.hostUrl
  if (typeof bodyHostUrl !== 'string' || isSelf(bodyHostUrl)) return undefined
  const known = findHostByAnyIdentifier(bodyHostUrl)
  return known && !isSelf(known.id) ? known.url : undefined
}

async function proxyPost(remoteHostUrl: string, agentId: string, action: 'wake' | 'hibernate' | 'runtime-mode' | 'restart', payload: unknown, label: string): Promise<ServiceResult<any>> {
  console.log(`[${label}] Agent ${agentId} is on remote host (${remoteHostUrl}), proxying...`)
  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS)
    const response = await fetch(`${remoteHostUrl.replace(/\/+$/, '')}/api/agents/${encodeURIComponent(agentId)}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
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
  return wakeAgent(agentId, {
    startProgram, sessionIndex, program, projectDirectory,
    permissionMode: permissionMode as WakeAgentParams['permissionMode'],
    allowHostFallback,
    remember,
    launchOptions,
  })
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
