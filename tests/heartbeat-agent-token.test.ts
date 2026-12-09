/**
 * heartbeat() checks a container agent's token (lib/agent-token.mjs) for every route that reaches it: the Next route
 * and the headless router. Without the token nothing is recorded: no presence, no claudeSessionId update.
 * An agent without a token is unchanged.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PassThrough } from 'stream'
import { NextRequest } from 'next/server'

const { tokens, updates } = vi.hoisted(() => ({ tokens: new Map<string, string>(), updates: [] as Array<[string, unknown]> }))
vi.mock('@/lib/agent-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent-registry')>()
  const find = (id: string) => (['boxed', 'plain'].includes(id.replace(/^uuid-/, '')) ? { id: `uuid-${id.replace(/^uuid-/, '')}`, name: id.replace(/^uuid-/, '') } : null)
  return {
    ...actual,
    getAgent: (id: string) => (id.startsWith('uuid-') ? find(id) : null),
    getAgentByName: (name: string) => find(name),
    updateAgent: (id: string, patch: unknown) => { updates.push([id, patch]); return null },
  }
})
vi.mock('@/lib/agent-token.mjs', () => ({ readAgentToken: (id: string) => tokens.get(id) || '' }))

import { heartbeat } from '@/services/sessions-service'
import { agentActivity } from '@/services/shared-state'
import { POST } from '@/app/api/agents/[id]/heartbeat/route'
import { createHeadlessRouter } from '@/services/headless-router'

const viaNext = async (id: string, authorization?: string) =>
  (await POST(new NextRequest(`http://localhost:23000/api/agents/${id}/heartbeat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ status: 'active', claudeSessionId: 'attacker-session' }),
  }), { params: Promise.resolve({ id }) })).status

async function viaHeadless(id: string, authorization?: string) {
  const req: any = new PassThrough()
  req.method = 'POST'
  req.url = `/api/agents/${id}/heartbeat`
  req.headers = { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }
  const res: any = { headersSent: false, status: 0, out: '', setHeader() {}, writeHead(code: number) { this.status = code; this.headersSent = true }, end(c?: string) { this.out += c ?? '' } }
  const done = createHeadlessRouter().handle(req, res)
  req.end(JSON.stringify({ status: 'active', claudeSessionId: 'attacker-session' }))
  await done
  return res.status
}

beforeEach(() => { tokens.clear(); updates.length = 0; agentActivity.delete('uuid-boxed'); agentActivity.delete('uuid-plain') })

describe('heartbeat and the agent token', () => {
  it('the service refuses a missing or wrong bearer and records nothing', () => {
    tokens.set('uuid-boxed', 'right-token')
    expect(heartbeat('boxed', 'active', 'attacker-session').status).toBe(401)
    expect(heartbeat('boxed', 'active', 'attacker-session', undefined, 'Bearer wrong').status).toBe(401)
    expect(updates).toEqual([])
    expect(agentActivity.has('uuid-boxed')).toBe(false)
    expect(heartbeat('boxed', 'active', 's1', undefined, 'Bearer right-token').status).toBe(200)
    expect(agentActivity.has('uuid-boxed')).toBe(true)
    expect(updates).toEqual([['uuid-boxed', { claudeSessionId: 's1' }]])
  })

  for (const [name, call] of [['Next route', viaNext], ['headless router', viaHeadless]] as const) {
    it(`${name}: no token and a wrong token are refused, the right one is accepted`, async () => {
      tokens.set('uuid-boxed', 'right-token')
      expect(await call('boxed')).toBe(401)
      expect(await call('boxed', 'Bearer wrong')).toBe(401)
      expect(await call('uuid-boxed', 'Bearer wrong')).toBe(401)
      expect(updates).toEqual([])
      expect(await call('boxed', 'Bearer right-token')).toBe(200)
      expect(updates).toEqual([['uuid-boxed', { claudeSessionId: 'attacker-session' }]])
    })
    it(`${name}: an agent without a token is unchanged`, async () => {
      expect(await call('plain')).toBe(200)
    })
  }
})
