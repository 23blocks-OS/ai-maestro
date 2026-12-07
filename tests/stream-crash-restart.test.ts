/**
 * A streaming agent whose SDK session ended on its own (a crash) restarts as a stream, never as a terminal,
 * and the views open on it are told to reconnect. Real registry in a temporary home.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import fs from 'node:fs'

const { home } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'stream-crash-home-'))
  process.env.HOME = home
  return { home }
})

vi.mock('@/lib/agent-runtime', async (original) => ({
  ...(await original() as object),
  getRuntime: () => ({ sessionExists: async () => false }),
  sessionExistsSync: () => false,
}))

import { createAgent, getAgent, updateAgent } from '@/lib/agent-registry'
import { restartAgentResuming } from '@/services/agents-core-service'

afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('crash restart of a streaming agent', () => {
  it('stops the ended stream, marks the switch, and tells open views to reconnect', async () => {
    const agent = createAgent({ name: 'acme-stream', program: 'Claude Code', taskDescription: 't', workingDirectory: home } as any)
    updateAgent(agent.id, { runtimeMode: 'streaming' } as any)
    const sent: string[] = []
    const view = { readyState: 1, send: (s: string) => sent.push(s) }
    const crashed = { exited: true, closed: false, clients: new Set([view]), close() { this.closed = true } }
    const map = new Map([[agent.id, crashed]])
    ;(globalThis as any)._streamSessions = map

    const r = await restartAgentResuming(agent.id)
    expect(r.status).toBe(200)
    expect((r.data as any).restartsOnConnect).toBe(true)
    expect(map.has(agent.id)).toBe(false)
    expect(getAgent(agent.id)!.runtimeSwitchedAt).toBeTruthy()
    expect(sent.map(s => JSON.parse(s).type)).toEqual(['stream:restarted'])
  })
})
