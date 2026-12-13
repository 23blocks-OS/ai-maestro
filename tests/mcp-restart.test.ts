/**
 * Per-agent MCP config, step 2 (docs/design/per-agent-mcp-config.md "When it applies"): a start records what the
 * program has (`mcpApplied`), a change shows on the card as a pending restart, and the watcher restarts the agent only
 * when it is Ready, nobody is at its terminal, no approval is open and its pane shows no card or unsent text.
 */
import { describe, it, expect, vi, afterAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const home = vi.hoisted(() => {
  const h = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'mcp-restart-'))
  process.env.HOME = h
  return h as string
})
const { osMock, hostsMock } = vi.hoisted(() => ({
  osMock: async (o: any) => { const r = await o(); const homedir = () => process.env.HOME; return { ...r, homedir, default: { ...r, homedir } } },
  hostsMock: async (o: any) => {
    const self = { id: 'h', name: 'h', url: 'http://localhost:1' }
    return { ...(await o()), getSelfHostId: () => 'h', getSelfHost: () => self, isSelf: (i: string) => i === 'h', getOrganization: () => 'acme', getHosts: () => [], getPeerHosts: () => [] }
  },
}))
vi.mock('os', osMock)
vi.mock('node:os', osMock)
vi.mock('@/lib/hosts-config', hostsMock)
vi.mock('@/lib/hosts-config-server.mjs', hostsMock)
vi.stubGlobal('fetch', async () => { throw new Error('no network in tests') })

import { createAgent, getAgent, updateAgent } from '@/lib/agent-registry'
import { setAgentMcp, localMcpLaunch, mcpState, recordMcpApplied, mcpRestartPending } from '@/services/agent-mcp-service'
import { remoteOmitted } from '@/services/agents-core-service'
import { checkMcpRestarts, resetMcpRestartState, restartTimes, DEBOUNCE_MS, type McpRestartDeps } from '@/services/mcp-restart-service'
import { createOrg, updateOrg } from '@/services/orgs-service'
import McpAlarm from '@/components/McpAlarm'

afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(home, { recursive: true, force: true }) })

const apps = { name: 'apps', url: 'https://gw.example/mcp', auth: { bearerSecret: 'AIM_MCP_APPS' } }
const MIN = 60_000

describe('what a start applied, and the card line', () => {
  const agent = createAgent({ name: 'mcp-card', program: 'claude' } as any)

  it('an agent that never had servers is not pending; a new server is, until a start records it', async () => {
    expect(mcpRestartPending(getAgent(agent.id)!)).toBe(false)
    expect(mcpState(getAgent(agent.id)!)).toBeUndefined()
    setAgentMcp(agent.id, { servers: [apps] })
    expect(mcpState(getAgent(agent.id)!)).toEqual({ pending: true })
    // The start: the vault has no AIM_MCP_APPS, so the program starts without it and the card says so
    const home2 = fs.mkdtempSync(path.join(home, 'r-'))
    await localMcpLaunch(getAgent(agent.id)!, 'claude', { hasSecret: async () => false, home: home2 })
    expect(getAgent(agent.id)!.mcpApplied!.omitted).toEqual([{ name: 'apps', reason: 'token' }])
    expect(mcpState(getAgent(agent.id)!)).toEqual({ omitted: [{ name: 'apps', reason: 'token' }] })
    // A program that cannot take the list
    await localMcpLaunch(getAgent(agent.id)!, 'gemini', { home: home2 })
    expect(mcpState(getAgent(agent.id)!)).toEqual({ unsupported: true })
    // The record holds names, URLs and token presence only: the vault name is not in it
    expect(JSON.stringify(getAgent(agent.id)!.mcpApplied)).not.toContain('AIM_MCP_APPS')
  })

  it('a remote start: too old an agent server, and the omitted list its answer carries (anything else dropped)', () => {
    recordMcpApplied(getAgent(agent.id)!, getAgent(agent.id)!.mcp!.servers, { tooOld: true })
    expect(mcpState(getAgent(agent.id)!)).toEqual({ tooOld: true })
    expect(remoteOmitted({ omitted: [{ name: 'apps', reason: 'url' }, { name: 'Bad Name', reason: 'token' }, { name: 'x', reason: 'other' }, 'junk'] }))
      .toEqual([{ name: 'apps', reason: 'url' }])
    expect(remoteOmitted(undefined)).toEqual([])
  })

  it('the card shows only what the server reported', () => {
    const html = (state: any) => renderToStaticMarkup(createElement(McpAlarm, { state }))
    expect(html(undefined)).toBe('')
    expect(html({ omitted: [{ name: 'apps', reason: 'token' }] })).toContain('MCP token missing: apps')
    expect(html({ omitted: [{ name: 'apps', reason: 'url' }] })).toContain('MCP token is for another URL: apps')
    expect(html({ tooOld: true })).toContain('the agent server is too old')
    expect(html({ pending: true })).toContain('MCP servers changed: restarts when idle')
  })

  it('PATCH cannot write what a start applied', async () => {
    const { updateAgentById } = await import('@/services/agents-core-service')
    const before = getAgent(agent.id)!.mcpApplied
    updateAgentById(agent.id, { mcpApplied: { hash: 'x' } } as any)
    expect(getAgent(agent.id)!.mcpApplied).toEqual(before)
  })
})

// A Claude Code pane: idle with an empty box, with unsent text, and with a permission menu
const RULE = '─'.repeat(40)
const IDLE = `Done.\n${RULE}\n❯ \n${RULE}\n  ? for shortcuts`
const DRAFT = `Done.\n${RULE}\n❯ half a sentence\n${RULE}\n  ? for shortcuts`
const MENU = 'Bash command\n  rm -rf build\nDo you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel'

describe('the restart watcher', () => {
  let now = Date.parse('2026-12-12T10:00:00Z')
  let agentId = ''
  let name = ''
  let state: { running: boolean; status: 'idle' | 'active' | 'waiting'; hookStatus?: string; idleFor: number; person: boolean; approval: boolean; pane: string }
  const restarts: string[] = []
  const deps: McpRestartDeps = {
    activity: async () => ({ [name]: { status: state.status, hookStatus: state.hookStatus, lastActivity: new Date(now - state.idleFor).toISOString() } as any }),
    running: async () => state.running,
    personWithin: async () => state.person,
    openApproval: () => state.approval,
    pane: async () => state.pane,
    restart: async id => {
      restarts.push(id)
      // The restart starts the program, which records the set it started with
      recordMcpApplied(getAgent(id)!, getAgent(id)!.mcp?.servers)
      return { status: 200 }
    },
    now: () => now,
  }

  beforeEach(() => {
    resetMcpRestartState()
    restarts.length = 0
    state = { running: true, status: 'idle', idleFor: 5 * MIN, person: false, approval: false, pane: IDLE }
    name = `mcp-watch-${Math.random().toString(36).slice(2, 7)}`
    agentId = createAgent({ name, program: 'claude' } as any).id
    setAgentMcp(agentId, { servers: [apps] })
  })
  const pass = async () => { const r = await checkMcpRestarts(deps); now += DEBOUNCE_MS + 1000; return r }
  const settle = async () => { await pass() } // the first look starts the debounce
  const done = () => { updateAgent(agentId, { deletedAt: new Date().toISOString() } as any) }

  it('restarts once the agent is Ready, nobody is there and the pane is clear; then nothing is pending', async () => {
    await settle()
    expect(await pass()).toEqual([{ agent: name, did: 'restarted' }])
    expect(restarts).toEqual([agentId])
    expect(mcpRestartPending(getAgent(agentId)!)).toBe(false)
    expect(await pass()).toEqual([])
    done()
  })

  it('never while working, while it needs you, while a card or unsent text is in the pane, or while an approval is open', async () => {
    await settle()
    for (const s of [
      { status: 'active' as const },
      { status: 'waiting' as const, hookStatus: 'permission_request' },
      { pane: MENU },
      { pane: DRAFT },
      { pane: '' }, // unreadable: wait
      { approval: true },
      { person: true },
      { idleFor: 30_000 }, // Ready, but not for 2 minutes yet
    ]) {
      Object.assign(state, { status: 'idle', hookStatus: undefined, idleFor: 5 * MIN, person: false, approval: false, pane: IDLE }, s)
      expect(await pass(), JSON.stringify(s)).toEqual([])
    }
    expect(restarts).toEqual([])
    done()
  })

  it('an offline or hibernated agent is left for its next wake', async () => {
    state.running = false
    await settle()
    expect(await pass()).toEqual([])
    expect(await pass()).toEqual([])
    expect(restarts).toEqual([])
    expect(mcpState(getAgent(agentId)!)?.pending).toBe(true)
    done()
  })

  it('several quick changes make one restart, after the last one settles', async () => {
    await checkMcpRestarts(deps) // sees the first change
    now += 5000
    setAgentMcp(agentId, { servers: [{ ...apps, url: 'https://gw2.example/mcp' }] })
    expect(await checkMcpRestarts(deps)).toEqual([]) // a new change: the wait starts again
    now += 5000
    setAgentMcp(agentId, { servers: [{ ...apps, url: 'https://gw3.example/mcp' }] })
    expect(await checkMcpRestarts(deps)).toEqual([])
    now += DEBOUNCE_MS + 1000
    expect(await checkMcpRestarts(deps)).toEqual([{ agent: name, did: 'restarted' }])
    expect(restarts).toEqual([agentId])
    done()
  })

  it('the times are the company\'s when its organization sets them', async () => {
    expect(restartTimes({ tags: [] })).toEqual({ readyMs: 2 * MIN, personMs: 10 * MIN })
    expect(createOrg({ id: 'acme', name: 'Acme' }).status).toBe(201)
    expect(updateOrg('acme', { mcpRestart: { readyMinutes: 15, personMinutes: 0 } }).status).toBe(200)
    expect(updateOrg('acme', { mcpRestart: { readyMinutes: -1 } }).status).toBe(400)
    expect(updateOrg('acme', { mcpRestart: { other: 1 } }).status).toBe(400)
    expect(restartTimes({ tags: ['org:acme'] })).toEqual({ readyMs: 15 * MIN, personMs: 0 })
    updateAgent(agentId, { tags: ['org:acme'] } as any)
    await settle()
    expect(await pass()).toEqual([]) // Ready for 5 minutes, the company asks for 15
    state.idleFor = 20 * MIN
    expect(await pass()).toEqual([{ agent: name, did: 'restarted' }])
    expect(updateOrg('acme', { mcpRestart: null }).status).toBe(200)
    expect(restartTimes({ tags: ['org:acme'] })).toEqual({ readyMs: 2 * MIN, personMs: 10 * MIN })
    done()
  })
})
