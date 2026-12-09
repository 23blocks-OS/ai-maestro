/** The heartbeat route checks a container agent's token (lib/agent-token.mjs); an agent without one is unchanged. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { tokens, beats } = vi.hoisted(() => ({ tokens: new Map<string, string>(), beats: [] as string[] }))
vi.mock('@/lib/agent-registry', () => ({
  getAgent: (id: string) => (id.startsWith('uuid-') ? { id, name: id.slice(5) } : null),
  getAgentByName: (name: string) => ({ id: `uuid-${name}`, name }),
}))
vi.mock('@/lib/agent-token.mjs', () => ({ readAgentToken: (id: string) => tokens.get(id) || '' }))
vi.mock('@/services/sessions-service', () => ({
  heartbeat: (id: string) => { beats.push(id); return { data: { success: true }, status: 200 } },
}))

import { POST } from '@/app/api/agents/[id]/heartbeat/route'

const call = (id: string, authorization?: string) =>
  POST(new NextRequest(`http://localhost:23000/api/agents/${id}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ status: 'active' }),
  }), { params: Promise.resolve({ id }) })

beforeEach(() => { tokens.clear(); beats.length = 0 })

describe('heartbeat route and the agent token', () => {
  it('an agent without a token is unchanged', async () => {
    expect((await call('plain')).status).toBe(200)
    expect(beats).toEqual(['plain'])
  })
  it('an agent with a token: none and a wrong one are refused, the right one is accepted', async () => {
    tokens.set('uuid-boxed', 'right-token')
    expect((await call('boxed')).status).toBe(401)
    expect((await call('boxed', 'Bearer wrong')).status).toBe(401)
    expect((await call('uuid-boxed', 'Bearer wrong')).status).toBe(401)
    expect(beats).toEqual([])
    expect((await call('boxed', 'Bearer right-token')).status).toBe(200)
    expect(beats).toEqual(['boxed'])
  })
})
