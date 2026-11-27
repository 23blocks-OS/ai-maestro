'use client'
import { useEffect, useState } from 'react'
import { AGENT_TYPES, AGENT_TYPE_INFO } from '@/lib/agent-brain.mjs'
import type { AgentTypeInfo } from '@/services/agent-types-service'

const BUILT_IN: AgentTypeInfo[] = (AGENT_TYPES as AgentTypeInfo['base'][]).map((name) => ({ name, label: AGENT_TYPE_INFO[name].label, description: AGENT_TYPE_INFO[name].hint, base: name, builtIn: true }))

/** The types a host offers (GET /api/agent-types): the built-ins at once, then its installed custom types. baseUrl '' is this host */
export function useAgentTypes(baseUrl = ''): AgentTypeInfo[] {
  const [types, setTypes] = useState<AgentTypeInfo[]>(BUILT_IN)
  useEffect(() => {
    let live = true
    fetch(`${baseUrl}/api/agent-types`).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (live && Array.isArray(d?.types)) setTypes(d.types)
    }).catch(() => { /* an older host: built-ins only */ })
    return () => { live = false }
  }, [baseUrl])
  return types
}
