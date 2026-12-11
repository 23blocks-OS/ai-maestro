import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { hookStateFilePath } from '@/lib/chat-transcript.mjs'
import { runtimeOf, lastRuntimeOf, liveRuntime, lifecycleOf, canStart, HEARTBEAT_LIVE_MS, REMOTE_HEARTBEAT_LIVE_MS, OUTSIDE_LIVE_MS, resumableSessionId, RESUME_QUIET_MS, claimStart, releaseStart } from '@/lib/agent-runtime-kind.mjs'
import { stopStreamSessions } from '@/lib/streaming-bridge.mjs'
import { buildLaunchCommand, streamLaunchSettings } from '@/lib/launch-command'
import { buildEnv } from '@/lib/streaming-runtime.mjs'

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }))

// An agent running outside tmux or as a stream must not look asleep, or restore starts a second copy
let home: string
const dir = '/work/app'
const agent = { id: 'a1', name: 'dahlia', workingDirectory: dir, claudeSessionId: 'sess-1' }

function hookState(state: Record<string, unknown>) {
  const f = hookStateFilePath(dir)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, JSON.stringify(state))
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-kind-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})
afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as { _streamSessions?: unknown })._streamSessions
  fs.rmSync(home, { recursive: true, force: true })
})

describe('lastRuntimeOf', () => {
  it('prefers what runs now, then what was seen, then the setup', () => {
    expect(lastRuntimeOf({ lastRuntime: 'outside' }, 'terminal')).toBe('terminal')
    expect(lastRuntimeOf({ lastRuntime: 'outside', sessions: [{}] })).toBe('outside')
    expect(lastRuntimeOf({ runtimeMode: 'streaming', sessions: [{}] })).toBe('streaming')
    expect(lastRuntimeOf({ sessions: [{}] })).toBe('terminal')
    expect(lastRuntimeOf({ sessions: [] })).toBeNull()
  })
})

describe('runtimeOf', () => {
  it('is terminal when the caller has its tmux session', () => {
    expect(runtimeOf(agent, { tmuxLive: true })).toBe('terminal')
  })

  it('is outside when the hook last saw the agent\'s own session recently', () => {
    hookState({ sessionId: 'sess-1', status: 'active', lastEvent: 'Stop', pid: process.pid, updatedAt: new Date().toISOString() })
    expect(runtimeOf(agent)).toBe('outside')
  })

  it('is not outside for another session in the same folder, an ended one, or an old one', () => {
    hookState({ sessionId: 'other', status: 'active', updatedAt: new Date().toISOString() })
    expect(runtimeOf(agent)).toBeNull()
    hookState({ sessionId: 'sess-1', lastEvent: 'SessionEnd', updatedAt: new Date().toISOString() })
    expect(runtimeOf(agent)).toBeNull()
    hookState({ sessionId: 'sess-1', status: 'active', pid: process.pid, updatedAt: new Date(Date.now() - OUTSIDE_LIVE_MS - 1000).toISOString() })
    expect(runtimeOf(agent)).toBeNull()
  })

  it('is not outside when the Claude process is gone (a crash or a reboot writes no SessionEnd)', () => {
    hookState({ sessionId: 'sess-1', status: 'active', pid: 2 ** 22 + 12345, updatedAt: new Date().toISOString() })
    expect(runtimeOf(agent)).toBeNull()
    hookState({ sessionId: 'sess-1', status: 'active', updatedAt: new Date().toISOString() })
    expect(runtimeOf(agent)).toBeNull()
  })

  it('is null with no hook state or no known session id', () => {
    expect(runtimeOf(agent)).toBeNull()
    hookState({ sessionId: 'sess-1', status: 'active', updatedAt: new Date().toISOString() })
    expect(runtimeOf({ ...agent, claudeSessionId: undefined })).toBeNull()
  })

  it('is streaming when a live stream session exists under its id or name', () => {
    ;(globalThis as { _streamSessions?: Map<string, unknown> })._streamSessions = new Map([['dahlia', { closed: false }]])
    expect(runtimeOf(agent)).toBe('streaming')
  })
})

describe('one lifecycle verdict (liveRuntime, lifecycleOf)', () => {
  const stream = () => { ;(globalThis as { _streamSessions?: Map<string, unknown> })._streamSessions = new Map([['dahlia', { closed: false }]]) }

  it('an idle stream with no heartbeat for minutes is running, not offline', () => {
    stream()
    const old = Date.now() - 10 * HEARTBEAT_LIVE_MS
    expect(liveRuntime(agent, { heartbeatTs: old })).toBe('streaming')
    expect(lifecycleOf({ ...agent, sessions: [{}] }, 'streaming')).toBe('running')
  })

  it('a fresh heartbeat alone is a session outside; a stale one is nothing', () => {
    expect(liveRuntime(agent, { heartbeatTs: Date.now() - 1000 })).toBe('outside')
    expect(liveRuntime(agent, { heartbeatTs: Date.now() - HEARTBEAT_LIVE_MS - 1 })).toBeNull()
  })

  it('a stopped agent is hibernated, stopped outside, or never run', () => {
    expect(lifecycleOf({ sessions: [{}] }, null)).toBe('hibernated')
    expect(lifecycleOf({ lastRuntime: 'streaming' }, null)).toBe('hibernated')
    expect(lifecycleOf({ lastRuntime: 'outside', sessions: [{}] }, null)).toBe('stopped-outside')
    expect(lifecycleOf({ sessions: [] }, null)).toBe('never-run')
  })
})

describe('a remote agent (deployment.cloud.provider remote)', () => {
  const remote = (status?: string, extra = {}) => ({ name: 'far', ...extra, deployment: { type: 'cloud', cloud: { provider: 'remote', ...(status && { status }) } } })

  it('runs in its terminal while its heartbeat is fresh and AI Maestro has not hibernated it', () => {
    expect(liveRuntime(remote(), { heartbeatTs: Date.now() - 1000 })).toBe('terminal')
    expect(liveRuntime(remote('running'), { heartbeatTs: Date.now() - 1000 })).toBe('terminal')
    expect(liveRuntime(remote('stopped'), { heartbeatTs: Date.now() - 1000 })).toBeNull()
    expect(liveRuntime(remote(), { heartbeatTs: Date.now() - HEARTBEAT_LIVE_MS - 1 })).toBeNull()
    expect(liveRuntime(remote(), {})).toBeNull()
  })

  it('reads offline after two missed beats (90 s); a local agent keeps its 120 s window (F158)', () => {
    const now = Date.now()
    expect(REMOTE_HEARTBEAT_LIVE_MS).toBe(90 * 1000)
    expect(liveRuntime(remote(), { heartbeatTs: now - 80 * 1000, now })).toBe('terminal')
    expect(liveRuntime(remote(), { heartbeatTs: now - 100 * 1000, now })).toBeNull()
    expect(liveRuntime(agent, { heartbeatTs: now - 100 * 1000, now })).toBe('outside')
    expect(liveRuntime(agent, { heartbeatTs: now - HEARTBEAT_LIVE_MS - 1, now })).toBeNull()
  })

  it("never reads as stopped outside: an 'outside' it stored is its terminal", () => {
    expect(lifecycleOf(remote(undefined, { lastRuntime: 'outside' }), null)).toBe('hibernated')
    expect(lastRuntimeOf(remote(undefined, { lastRuntime: 'outside' }))).toBe('terminal')
    expect(lifecycleOf(remote(undefined, { sessions: [] }), null)).toBe('never-run')
  })
})

describe('canStart: one rule for every start', () => {
  it('refuses a terminal beside a stream, a stream beside a terminal, and either beside an outside session', () => {
    expect(canStart(agent, 'terminal')).toBeNull()
    expect(canStart(agent, 'streaming', { tmuxLive: true })).toMatch(/running in its terminal/)
    ;(globalThis as { _streamSessions?: Map<string, unknown> })._streamSessions = new Map([['dahlia', { closed: false }]])
    expect(canStart(agent, 'terminal')).toMatch(/streaming session/)
    delete (globalThis as { _streamSessions?: unknown })._streamSessions
    hookState({ sessionId: 'sess-1', status: 'active', lastEvent: 'Stop', pid: process.pid, updatedAt: new Date().toISOString() })
    expect(canStart(agent, 'terminal')).toMatch(/outside AI Maestro/)
    expect(canStart(agent, 'streaming')).toMatch(/outside AI Maestro/)
  })
})

describe('streamLaunchSettings: a stream starts as the terminal would', () => {
  it('uses the chosen model, never the "Claude" placeholder, and maps the permission mode', () => {
    expect(streamLaunchSettings({ model: 'sonnet', permissionMode: 'fullAutonomy' })).toEqual({ model: 'sonnet', permissionMode: 'bypassPermissions' })
    expect(streamLaunchSettings({ model: 'Claude' })).toEqual({ permissionMode: 'default' })
    expect(streamLaunchSettings({ model: 'sonnet', launchOptions: { model: 'opus' } }).model).toBe('opus')
    expect(streamLaunchSettings({ programArgs: '--verbose --model haiku', permissionMode: 'trustEdits' })).toEqual({ model: 'haiku', permissionMode: 'acceptEdits' })
    expect(streamLaunchSettings(null)).toEqual({ permissionMode: 'default' })
  })
})

describe('resumableSessionId', () => {
  const convDir = () => path.join(home, '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'))
  function conversation(id: string, ageMs: number) {
    fs.mkdirSync(convDir(), { recursive: true })
    const f = path.join(convDir(), `${id}.jsonl`)
    fs.writeFileSync(f, '{}\n')
    const t = (Date.now() - ageMs) / 1000
    fs.utimesSync(f, t, t)
  }

  it('resumes the agent\'s own conversation, not the newest one in the shared folder', () => {
    conversation('sess-1', RESUME_QUIET_MS + 60_000)
    conversation('someone-else', 1000 + RESUME_QUIET_MS)
    expect(resumableSessionId(agent)).toBe('sess-1')
  })

  it('does not resume a conversation written to recently, live outside tmux, missing, or unknown', () => {
    conversation('sess-1', 1000)
    expect(resumableSessionId(agent)).toBeNull()
    conversation('sess-1', RESUME_QUIET_MS + 60_000)
    hookState({ sessionId: 'sess-1', status: 'active', pid: process.pid, updatedAt: new Date().toISOString() })
    expect(resumableSessionId(agent)).toBeNull()
    expect(resumableSessionId({ ...agent, claudeSessionId: 'gone' })).toBeNull()
    expect(resumableSessionId({ ...agent, claudeSessionId: undefined })).toBeNull()
  })
})

describe('streaming session identity', () => {
  it('sets the variables the hook and AMP read, so it never takes the folder\'s identity', () => {
    const env = buildEnv('a1', 'dahlia')
    expect(env).toMatchObject({ AIM_AGENT_ID: 'a1', AIM_AGENT_NAME: 'dahlia', AIMAESTRO_AGENT_ID: 'a1' })
    expect(env.AMP_DIR).toBe(path.join(home, '.agent-messaging', 'agents', 'a1'))
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  })
})

describe('one mode at a time', () => {
  it('a mode switch lets the next mode resume a conversation written just before it', () => {
    fs.mkdirSync(path.join(home, '.claude', 'projects', '-work-app'), { recursive: true })
    fs.writeFileSync(path.join(home, '.claude', 'projects', '-work-app', 'sess-1.jsonl'), '{}\n')
    expect(resumableSessionId(agent)).toBeNull()
    expect(resumableSessionId(agent, { switchedAt: new Date(Date.now() + 1000).toISOString() })).toBe('sess-1')
    // Written after the switch: something else runs it, so no
    expect(resumableSessionId(agent, { switchedAt: new Date(Date.now() - 60_000).toISOString() })).toBeNull()
  })

  it('one start at a time per agent', () => {
    expect(claimStart('a1')).toBe(true)
    expect(claimStart('a1')).toBe(false)
    expect(claimStart('a2')).toBe(true)
    releaseStart('a1')
    expect(claimStart('a1')).toBe(true)
    releaseStart('a1'); releaseStart('a2')
  })

  it('stopping a stream waits until it has ended, and drops it', async () => {
    const s = { closed: false, exited: false, close() { this.closed = true; setTimeout(() => { s.exited = true }, 50) } }
    const map = new Map<string, unknown>([['dahlia', s]])
    ;(globalThis as { _streamSessions?: Map<string, unknown> })._streamSessions = map
    expect(await stopStreamSessions(agent)).toBe(true)
    expect(s.closed).toBe(true)
    expect(map.has('dahlia')).toBe(false)
  })

  it('reports a stream that does not end in time, and keeps it', async () => {
    const s = { exited: false, close() {} }
    const map = new Map<string, unknown>([['a1', s]])
    ;(globalThis as { _streamSessions?: Map<string, unknown> })._streamSessions = map
    expect(await stopStreamSessions(agent, { timeoutMs: 150 })).toBe(false)
    expect(map.has('a1')).toBe(true)
  })

  it('the terminal resumes with --resume, and only a safe id', () => {
    const base = { command: 'claude', kind: 'claude' as const, agentName: 'dahlia', env: {} }
    expect(buildLaunchCommand({ ...base, resumeSessionId: 'sess-1' })).toContain('--resume sess-1')
    expect(buildLaunchCommand({ ...base, resumeSessionId: 'x; rm -rf ~' })).not.toContain('--resume')
    expect(buildLaunchCommand({ ...base, kind: 'codex', command: 'codex', resumeSessionId: 'sess-1' })).not.toContain('--resume')
  })
})
