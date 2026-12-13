/**
 * Secret requests at the request level (F033).
 *
 *   POST /api/agents/[id]/secret-requests        an agent (aim-secret request NAME) asks for a credential
 *   GET  /api/agents/[id]/secret-requests        the chat polls the pending requests (names only)
 *   POST /api/agents/[id]/secret-requests/[rid]  the person answers: { value, name? } or { decline: true }
 *
 * The value is the one thing this file must never leak. It arrives in a request body, goes to
 * the vault (lib/secret-vault.mjs, which hands it to the OS keychain on stdin) and is dropped.
 * It is never logged, never put in an error message or a response, never stored in a request
 * record, and never sent to the agent: the agent is only told the NAME was stored.
 * A request for an agent on a peer host is forwarded to that host, which owns the vault.
 *
 * An agent on a machine of its own (provider 'remote', lib/remote-agent-client.ts) asks through its agent server,
 * which adds the agent's host token: this host knows the agent by that token, never by a name in the body. Its vault
 * is on its machine, so the person's answer goes to its agent server (answerSecret), which stores the value there.
 */
import { getAgent } from '@/lib/agent-registry'
import { isRemoteAgent, checkRemoteAgentBearer, remoteClientFor, RemoteAgentError } from '@/lib/remote-agent-client'
import type { Agent } from '@/types/agent'
import { isSelf } from '@/lib/hosts-config'
import { findPeerHostUrl } from '@/lib/owning-host'
import { isSafeAgentId } from '@/lib/safe-ids'
import { createRequest, listRequests, getRequest, removeRequest } from '@/lib/secret-requests'
import { assertSecretName, hasSecret, setSecret, redactSecrets } from '@/lib/secret-vault.mjs'
import { agentNotFound, invalidField, invalidRequest, missingField, serviceError, type ServiceResult } from '@/services/service-errors'

const PROXY_TIMEOUT_MS = 15000
const MAX_VALUE = 64 * 1024

function asObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
}

/** Where the agent lives: undefined when it is on this host, otherwise its host URL. An agent this host does not know may live on a peer. */
async function remoteHostOf(agentId: string): Promise<{ known: boolean; remoteUrl?: string }> {
  const agent = getAgent(agentId)
  if (!agent) {
    const peer = await findPeerHostUrl(agentId)
    return peer ? { known: true, remoteUrl: peer } : { known: false }
  }
  const isLocal = !agent.hostId || isSelf(agent.hostId) || (agent.hostUrl ? isSelf(agent.hostUrl) : false)
  return { known: true, remoteUrl: isLocal ? undefined : agent.hostUrl }
}

/** Forwards to the host that owns the agent. Logs the path only, never a body. */
async function proxy(remoteUrl: string, method: 'GET' | 'POST', path: string, payload?: unknown): Promise<ServiceResult<any>> {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS)
    const response = await fetch(`${remoteUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(payload ?? {}) : undefined,
      signal: controller.signal,
    })
    clearTimeout(timer)
    return { data: await response.json(), status: response.status }
  } catch {
    return { data: { error: `Remote host is unreachable (${remoteUrl})` } as any, status: 502 }
  }
}

async function checkAgent(agentId: string): Promise<ServiceResult<never> | { remoteUrl?: string; machine?: Agent }> {
  if (!isSafeAgentId(agentId)) return agentNotFound(agentId)
  // An agent on a machine of its own: by id only, never by name
  const agent = getAgent(agentId)
  // (only one this host manages: a copy of another host's agent goes through the owner, as before)
  if (agent && isRemoteAgent(agent) && (!agent.hostId || isSelf(agent.hostId))) return { machine: agent }
  const where = await remoteHostOf(agentId)
  if (!where.known) return agentNotFound(agentId)
  return { remoteUrl: where.remoteUrl }
}

function validName(raw: unknown): { name: string } | ServiceResult<never> {
  if (typeof raw !== 'string' || raw === '') return missingField('name')
  try {
    return { name: assertSecretName(raw) }
  } catch {
    return invalidField('name', 'name must be upper case letters, digits and underscores, starting with a letter (for example OPENAI_API_KEY)')
  }
}

/** Tell the agent what happened. The line carries the NAME only. */
async function notifyAgent(agentId: string, requestId: string, text: string, subject: string): Promise<boolean> {
  try {
    const { runWakeChain } = await import('@/lib/wake-chain')
    const agent = getAgent(agentId)
    const wake = await runWakeChain({
      agentId,
      agentName: agent?.name || agentId,
      injectText: `[SECRET] ${text}`,
      injectBody: text,
      senderName: 'AI Maestro',
      subject,
      messageId: `secret-${requestId}`,
      messageType: 'notification',
    })
    return wake.confirmed || wake.notified || wake.deferred
  } catch {
    return false
  }
}

/**
 * @param authorization the request's Authorization header. An agent on a machine of its own must present its host
 *   token (its agent server adds it); every other agent is unchanged.
 */
export async function createSecretRequest(agentId: string, rawBody: unknown, authorization?: string | null): Promise<ServiceResult<any>> {
  const where = await checkAgent(agentId)
  if ('status' in where) return where
  if (where.machine) {
    const refused = await checkRemoteAgentBearer(where.machine, authorization)
    if (refused) return serviceError(refused.status === 401 ? 'unauthorized' : refused.status === 403 ? 'forbidden' : 'internal_error', refused.error, refused.status)
  }
  const body = asObject(rawBody)
  const named = validName(body.name)
  if ('status' in named) return named

  // Its vault is on its machine (aim-secret looked there before asking); this host's vault says nothing about it
  if (where.machine) {
    const req = createRequest(where.machine.id, named.name, body.note)
    return { data: { requestId: req.id, name: req.name, alreadyStored: false }, status: 201 }
  }

  if (where.remoteUrl) {
    return proxy(where.remoteUrl, 'POST', `/api/agents/${agentId}/secret-requests`, { name: named.name, note: body.note })
  }
  if (await hasSecret(named.name)) {
    return { data: { alreadyStored: true, name: named.name }, status: 200 }
  }
  const req = createRequest(agentId, named.name, body.note)
  return { data: { requestId: req.id, name: req.name, alreadyStored: false }, status: 201 }
}

export async function listSecretRequests(agentId: string): Promise<ServiceResult<any>> {
  const where = await checkAgent(agentId)
  if ('status' in where) return where
  if (where.remoteUrl) return proxy(where.remoteUrl, 'GET', `/api/agents/${agentId}/secret-requests`)
  return {
    data: { requests: listRequests(agentId).map((r) => ({ id: r.id, name: r.name, note: r.note ?? null, createdAt: r.createdAt })) },
    status: 200,
  }
}

export async function answerSecretRequest(agentId: string, requestId: string, rawBody: unknown): Promise<ServiceResult<any>> {
  const where = await checkAgent(agentId)
  if ('status' in where) return where
  if (!/^[A-Za-z0-9-]{8,64}$/.test(requestId)) return invalidField('requestId', 'invalid request id')
  const body = asObject(rawBody)

  if (where.remoteUrl) {
    return proxy(where.remoteUrl, 'POST', `/api/agents/${agentId}/secret-requests/${requestId}`, body)
  }

  const req = getRequest(requestId)
  if (!req || req.agentId !== agentId) return serviceError('not_found', 'No such request (it may have expired).', 404)
  if (where.machine) return answerOnMachine(where.machine, requestId, req.name, body)

  if (body.decline === true) {
    removeRequest(requestId)
    const notified = await notifyAgent(agentId, requestId,
      `The user declined to store ${req.name}. Continue without it, and do not ask again unless you cannot go on.`,
      `Secret declined: ${req.name}`)
    return { data: { declined: true, name: req.name, notified }, status: 200 }
  }

  const named = validName(body.name ?? req.name)
  if ('status' in named) return named
  const value = body.value
  if (typeof value !== 'string' || value.length === 0) return missingField('value')
  if (value.length > MAX_VALUE) return invalidField('value', 'value is too long')
  // This route has no caller identity: it may add a secret, never replace one (a rename to a stored name would overwrite it)
  if (await hasSecret(named.name)) {
    return serviceError('already_exists', `${named.name} is already stored. Choose another name, or replace it at the machine with aim-secret set.`, 409)
  }

  try {
    await setSecret(named.name, value)
  } catch (e) {
    // The message of a VaultError never contains the value (it names the problem and the way out).
    const message = e instanceof Error ? e.message : 'the vault could not store it'
    return invalidRequest(redactSecrets(`Could not store ${named.name}: ${message}`).slice(0, 700))
  }
  removeRequest(requestId)

  const renamed = named.name !== req.name ? ` (the agent asked for ${req.name}; the user chose ${named.name}, so use ${named.name})` : ''
  const notified = await notifyAgent(agentId, requestId,
    `The user stored ${named.name} in the vault${renamed}. Continue your task. Use it with: aim-secret exec --use ${named.name} -- <command>. Never print or ask for its value.`,
    `Secret stored: ${named.name}`)
  return { data: { stored: true, name: named.name, notified }, status: 200 }
}

/** The answer for an agent on a machine of its own: its agent server stores the value there and tells the program the name. */
async function answerOnMachine(agent: Agent, requestId: string, asked: string, body: Record<string, unknown>): Promise<ServiceResult<any>> {
  const label = agent.name || agent.id
  if (body.decline === true) {
    try {
      const r = await remoteClientFor(agent).answerSecret({ name: asked, asked, decline: true })
      // Removed only once its machine has it: otherwise the card would go and the agent would wait for nothing
      removeRequest(requestId)
      return { data: { declined: true, name: asked, notified: r?.notified === true }, status: 200 }
    } catch (e) {
      return serviceError('operation_failed', `Could not reach ${label}'s machine: ${e instanceof Error ? e.message : 'no answer'}`, 502)
    }
  }
  const named = validName(body.name ?? asked)
  if ('status' in named) return named
  const value = body.value
  if (typeof value !== 'string' || value.length === 0) return missingField('value')
  if (value.length > MAX_VALUE) return invalidField('value', 'value is too long')
  try {
    const r = await remoteClientFor(agent).answerSecret({ name: named.name, asked, value })
    removeRequest(requestId)
    return { data: { stored: true, name: named.name, notified: r?.notified === true }, status: 200 }
  } catch (e) {
    // A RemoteAgentError names the method, the path and the status, never a body: the value cannot be in it
    const status = e instanceof RemoteAgentError ? e.status : undefined
    if (status === 409) {
      return serviceError('already_exists', `${named.name} is already stored on ${label}'s machine. Choose another name, or replace it there with aim-secret set.`, 409)
    }
    if (status === 404) {
      return serviceError('operation_failed', `${label}'s machine runs an agent server that cannot store secrets yet. Update it, then answer again.`, 502)
    }
    if (status === 400) return invalidRequest(`${label}'s machine could not store ${named.name}. Check its vault with aim-secret doctor there.`)
    return serviceError('operation_failed', `Could not reach ${label}'s machine: ${e instanceof Error ? e.message : 'no answer'}`, 502)
  }
}
