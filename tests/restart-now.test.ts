/**
 * A person's "Restart now" (POST /api/agents/[id]/restart) and a local Codex restart continuing its conversation.
 * Real registry in a temporary home; the tmux runtime is a recorder, never a real tmux.
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import fs from 'node:fs'

const { home, typed, live, pane } = vi.hoisted(() => {
  const nodeFs = require('node:fs'), nodeOs = require('node:os'), nodePath = require('node:path')
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'restart-now-home-'))
  process.env.HOME = home
  return { home, typed: [] as string[], live: new Set<string>(), pane: { text: '' } }
})

vi.mock('@/lib/agent-runtime', async (original) => {
  const runtime = new Proxy({
    sessionExists: async (s: string) => live.has(s),
    createSession: async (s: string) => { live.add(s) },
    killSession: async (s: string) => { live.delete(s) },
    sendKeys: async (_s: string, keys: string) => { typed.push(keys) },
    capturePane: async () => '',
    capturePaneRaw: async () => pane.text,
    listSessions: async () => [],
    describePane: async () => ({ command: 'codex' }),
  } as Record<string, unknown>, { get: (t, k: string) => t[k] ?? (async () => undefined) })
  return { ...(await original() as object), getRuntime: () => runtime, sessionExistsSync: (s: string) => live.has(s) }
})

import { createAgent } from '@/lib/agent-registry'
import { restartAgentResuming } from '@/services/agents-core-service'
import { personRestartBlocker } from '@/services/mcp-restart-service'
import { restartAgentRequest } from '@/services/agents-wake-service'
import type { Agent } from '@/types/agent'

afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

const folder = (name: string) => { const d = `${home}/${name}`; fs.mkdirSync(d, { recursive: true }); return d }
const BOX = (text: string) => `history\n${'─'.repeat(20)}\n❯ ${text}\n${'─'.repeat(20)}\n  ? for shortcuts`

describe('personRestartBlocker: only what a restart would destroy', () => {
  const agent = { id: 'a1', name: 'acme-dev', program: 'claude' } as Agent
  const deps = (o: { status?: string; hookStatus?: string; notificationType?: string; approval?: boolean; pane?: string } = {}) => ({
    activity: async () => (o.status ? { 'acme-dev': { status: o.status, hookStatus: o.hookStatus, notificationType: o.notificationType, lastActivity: new Date().toISOString() } } : {}) as any,
    openApproval: () => !!o.approval,
    pane: async () => o.pane ?? BOX(''),
  })

  it('lets a Ready agent restart at once: no idle time, no typing clock', async () => {
    expect(await personRestartBlocker(agent, deps({ status: 'idle' }))).toBeNull()
  })

  it('refuses over a running turn, an open question or approval, unsent text, or a pane it cannot read', async () => {
    expect(await personRestartBlocker(agent, deps({ status: 'active' }))).toBe('a turn is running')
    expect(await personRestartBlocker(agent, deps({ status: 'idle', pane: `${BOX('')}\n  esc to interrupt` }))).toBe('a turn is running')
    expect(await personRestartBlocker(agent, deps({ status: 'waiting', hookStatus: 'permission_request', notificationType: 'permission_prompt' }))).toBe('it is waiting for an answer in its terminal')
    expect(await personRestartBlocker(agent, deps({ status: 'idle', approval: true }))).toBe('an approval is open')
    expect(await personRestartBlocker(agent, deps({ status: 'idle', pane: BOX('half a sentence') }))).toBe('there is unsent text in its terminal')
    expect(await personRestartBlocker(agent, deps({ status: 'idle', pane: '' }))).toBe('the pane cannot be read')
  })
})

describe('restart of a local agent', () => {
  it('a Codex agent starts again with `codex resume --last`', async () => {
    const agent = createAgent({ name: 'acme-codex', program: 'codex', taskDescription: 't', workingDirectory: folder('codex') } as any)
    typed.length = 0
    const r = await restartAgentResuming(agent.id)
    expect(r.status, JSON.stringify(r.data)).toBe(200)
    expect(typed.some(k => /\bcodex resume --last\b/.test(k)), typed.join('\n')).toBe(true)
  })

  it('"Restart now" stops nothing and says why while the agent is busy', async () => {
    const agent = createAgent({ name: 'acme-busy', program: 'claude', taskDescription: 't', workingDirectory: folder('busy') } as any)
    live.add('acme-busy')
    typed.length = 0
    // The runtime's pane reads empty: the gate cannot see the input box, so it refuses
    const r = await restartAgentRequest(agent.id, {})
    expect(r.status).toBe(409)
    expect(r.data).toMatchObject({ error: 'Not restarted now: the pane cannot be read', held: 'the pane cannot be read' })
    expect(live.has('acme-busy')).toBe(true)
    expect(typed).toEqual([])
  })

  it('"Restart now" on an idle agent with an empty input box stops it and starts it again', async () => {
    const agent = createAgent({ name: 'acme-idle', program: 'claude', taskDescription: 't', workingDirectory: folder('idle') } as any)
    live.add('acme-idle')
    pane.text = BOX('')
    typed.length = 0
    const r = await restartAgentRequest(agent.id, {})
    pane.text = ''
    expect(r.status, JSON.stringify(r.data)).toBe(200)
    expect(typed).toContain('C-c') // the stop
    expect(typed.some(k => /\bclaude\b/.test(k) && k !== 'C-c'), typed.join('\n')).toBe(true) // the start
  })
})
