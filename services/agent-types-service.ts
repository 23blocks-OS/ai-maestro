/** The agent types this host offers: the built-ins and the custom types it has installed (lib/agent-types.mjs) */
import { AgentTypeError, addTypeFromRepo, applyTypeSkills, checkTypeUpdate, installedTypes, removeType, setTypeAllowSafety, typeList, updateTypeTo } from '@/lib/agent-types.mjs'
import { loadAgents } from '@/lib/agent-registry'
import { serviceError, type ServiceResult } from '@/services/service-errors'

export interface AgentTypeInfo {
  name: string
  label: string
  description: string
  base: 'simple' | 'lola' | 'jarvis'
  extends?: string
  builtIn: boolean
  allowSafety?: boolean
  overridesSafety?: boolean
  /** AI Maestro Modules the type's code lives in, name to major version */
  requiresModules?: Record<string, number>
  /** The ones this host has not loaded; absent when unknown */
  missingModules?: string[]
  repo?: string
  commit?: string
  /** How many agents on this host use it */
  agents?: number
}

const fail = (err: unknown): ServiceResult<never> => err instanceof AgentTypeError
  ? serviceError(err.status === 404 ? 'not_found' : err.status === 409 ? 'name_taken' : 'invalid_request', err.message, err.status)
  : serviceError('internal_error', (err as Error)?.message || 'failed', 500)

/** GET /api/agent-types: every type, and the custom types that failed their checks (problems) so the operator can fix or remove them */
export function listAgentTypes(): ServiceResult<{ types: AgentTypeInfo[]; problems: string[] }> {
  const problems: string[] = []
  const types = typeList(installedTypes(undefined, (m: string) => problems.push(m))) as AgentTypeInfo[]
  const live = loadAgents().filter(a => !a.deletedAt)
  for (const t of types) if (!t.builtIn) t.agents = live.filter(a => a.customType === t.name).length
  return { data: { types, problems }, status: 200 }
}

/** POST /api/agent-types { repo, ref? } */
export async function addAgentType(body: { repo?: unknown; ref?: unknown }): Promise<ServiceResult<{ type: object }>> {
  try { return { data: { type: await addTypeFromRepo({ repo: body?.repo, ref: body?.ref }) }, status: 201 } } catch (err) { return fail(err) }
}

/** GET /api/agent-types/<name>/update: is there a newer commit, and what changed */
export async function checkAgentTypeUpdate(name: string): Promise<ServiceResult<object>> {
  try { return { data: await checkTypeUpdate(name), status: 200 } } catch (err) { return fail(err) }
}

/** PATCH /api/agent-types/<name> { commit? , allowSafety? } */
export async function changeAgentType(name: string, body: { commit?: unknown; allowSafety?: unknown }): Promise<ServiceResult<object>> {
  try {
    let out: object = { name }
    if (body?.allowSafety !== undefined) out = { ...out, ...setTypeAllowSafety(name, body.allowSafety) }
    if (body?.commit !== undefined) {
      out = { ...out, ...(await updateTypeTo(name, body.commit)) }
      // Its agents here get the new version of its skills (a type built on it counts too)
      const types = installedTypes() as Record<string, { chain: string[] }>
      const using = loadAgents().filter(a => !a.deletedAt && a.customType && types[a.customType]?.chain.includes(name))
      out = { ...out, agentsUpdated: using.map(a => ({ name: a.name, ...applyTypeSkills(a, types) })) }
    }
    return { data: out, status: 200 }
  } catch (err) { return fail(err) }
}

/** DELETE /api/agent-types/<name> */
export function deleteAgentType(name: string): ServiceResult<object> {
  try { return { data: removeType(name), status: 200 } } catch (err) { return fail(err) }
}
