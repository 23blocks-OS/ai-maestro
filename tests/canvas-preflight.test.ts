/** B051: a click on a canvas page must not answer a permission question, and the caller learns if the agent was told. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'

const { home, runtime } = vi.hoisted(() => {
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-preflight-'))
  process.env.HOME = home
  const runtime = {
    sessionExists: vi.fn(), capturePane: vi.fn(), describePane: vi.fn(), cancelCopyMode: vi.fn(), sendKeys: vi.fn(),
  }
  return { home: home as string, runtime }
})
vi.mock('@/lib/agent-runtime', () => ({ getRuntime: () => runtime }))
vi.mock('@/lib/agent-registry', () => {
  const agent = { id: 'agent-1', name: 'acme-bot', program: 'claude', sessions: [] }
  return { getAgent: (id: string) => (id === 'agent-1' ? agent : null), getAgentByName: () => null, getAgentByAlias: () => null }
})

import { submitInteraction } from '@/services/agents-canvas-service'
import { withPaneLock } from '@/lib/chat-verify.mjs'

const records = () => fs.readdirSync(path.join(home, '.aimaestro/agents/agent-1/canvas/interactions')).length
const click = async () => {
  const r = await submitInteraction('agent-1', { action: 'approve', element: '#ok', canvasFile: 'report.html' })
  expect(r.status).toBe(201)
  return r.data as { notified: boolean; reason?: string }
}
const MENU = ['Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No', '', 'Esc to cancel'].join('\n')

describe('a click on a canvas page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fs.rmSync(path.join(home, '.aimaestro'), { recursive: true, force: true })
    runtime.sessionExists.mockResolvedValue(true)
    runtime.describePane.mockResolvedValue({ command: 'node' })
    runtime.capturePane.mockResolvedValue('> \n  ? for shortcuts')
  })

  it('is typed into a ready agent, also one whose record lists no sessions', async () => {
    expect(await click()).toMatchObject({ notified: true })
    expect(runtime.sendKeys.mock.calls.map(c => c[1])).toEqual(["echo '[CANVAS] report.html: User approve '\\''#ok'\\'' on report.html'", 'Enter'])
  })

  it.each([
    ['a permission menu is open', () => runtime.capturePane.mockResolvedValue(MENU), 'question_open'],
    ['a question is open', () => runtime.capturePane.mockResolvedValue('Which colour?\n❯ 1. Red\n  2. Type something else\n enter to select · esc to cancel'), 'question_open'],
    ['its own-words row is open', () => runtime.capturePane.mockResolvedValue('Which colour?\n  1. Red\n❯ 2. Type something else\n enter to submit · esc to cancel'), 'question_open'],
    ['the pane is at a shell', () => runtime.describePane.mockResolvedValue({ command: 'zsh' }), 'at_shell'],
    ['the agent is not running', () => runtime.sessionExists.mockResolvedValue(false), 'not_running'],
    ['tmux fails', () => runtime.sessionExists.mockRejectedValue(new Error('no server')), 'failed'],
  ])('sends no key when %s, says why, and still saves the record', async (_name, setUp, reason) => {
    setUp()
    const r = await click()
    expect(r.notified).toBe(false)
    expect(r.reason).toBe(reason)
    expect(runtime.sendKeys).not.toHaveBeenCalled()
    expect(records()).toBe(1)
  })

  it('looks at the pane only after the send before it has finished', async () => {
    let finish = () => {}
    const other = withPaneLock('acme-bot', () => new Promise<void>(r => { finish = r }))
    const pending = click()
    await new Promise(r => setTimeout(r, 20))
    expect(runtime.capturePane).not.toHaveBeenCalled()
    runtime.capturePane.mockResolvedValue(MENU) // the send before it made the agent ask
    finish()
    await other
    expect((await pending).reason).toBe('question_open')
  })
})
