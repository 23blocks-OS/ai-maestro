/** The agent types this host offers: the built-ins and the custom types it has installed (lib/agent-types.mjs) */
import { typeList } from '@/lib/agent-types.mjs'
import type { ServiceResult } from '@/services/service-errors'

export interface AgentTypeInfo {
  name: string
  label: string
  description: string
  base: 'simple' | 'lola' | 'jarvis'
  extends?: string
  builtIn: boolean
  allowSafety?: boolean
}

export function listAgentTypes(): ServiceResult<{ types: AgentTypeInfo[] }> {
  return { data: { types: typeList() as AgentTypeInfo[] }, status: 200 }
}
