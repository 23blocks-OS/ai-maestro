/** B022: the hook's inbox bookkeeping is kept per agent, not per folder. Runs in a temporary HOME. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const hook = require('../scripts/claude-hooks/ai-maestro-hook.cjs')

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'b022-'))
  vi.stubEnv('HOME', home)
  expect(os.homedir()).toBe(home)
})
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }) })

describe('hook state per agent (B022)', () => {
  it('an agent that moves to a subfolder keeps what it was already told', () => {
    hook.saveAnnounced('/repo', { m1: 1 }, 'agent-a')
    hook.saveNotifiedIds('/repo', ['m1'], 'agent-a')
    expect(hook.loadAnnounced('/repo/docs', 'agent-a')).toEqual({ m1: 1 })
    expect(hook.loadNotifiedIds('/repo/docs', 'agent-a')).toEqual(['m1'])
  })

  it('two agents in one folder do not share it', () => {
    hook.saveAnnounced('/shared', { m1: 1 }, 'agent-a')
    expect(hook.loadAnnounced('/shared', 'agent-b')).toEqual({})
  })

  it('reads a file written by folder before the change, and keeps the folder key without an agent', () => {
    const dir = path.join(home, '.aimaestro', 'chat-state')
    hook.saveNotifiedIds('/repo', ['old'])
    expect(fs.readdirSync(dir)).toEqual([`${hook.chatStateKey('/repo')}.notified.json`])
    expect(hook.loadNotifiedIds('/repo', 'agent-a')).toEqual(['old'])
    expect(hook.chatStateKey('/repo', 'agent-a')).toMatch(/^[0-9a-f]{16}$/) // pruneChatState's pattern
  })
})
