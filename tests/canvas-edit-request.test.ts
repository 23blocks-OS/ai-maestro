/** F144: a person asks the agent to change a page. A normal interaction, with limits the server applies. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'

const { home, runtime } = vi.hoisted(() => {
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-edit-'))
  process.env.HOME = home
  return {
    home: home as string,
    runtime: {
      sessionExists: async () => true, capturePane: async () => '> ', describePane: async () => ({ command: 'node' }),
      cancelCopyMode: async () => {}, sendKeys: vi.fn(),
    },
  }
})
vi.mock('@/lib/agent-runtime', () => ({ getRuntime: () => runtime }))
vi.mock('@/lib/agent-registry', () => ({
  getAgent: (id: string) => (id === 'agent-1' ? { id: 'agent-1', name: 'acme-bot', program: 'claude', sessions: [] } : null),
  getAgentByName: () => null, getAgentByAlias: () => null,
}))

import { submitInteraction } from '@/services/agents-canvas-service'

const dir = path.join(home, '.aimaestro/agents/agent-1/canvas/interactions')
const ask = (data: unknown, element?: unknown) =>
  submitInteraction('agent-1', { canvasFile: 'report.html', action: 'edit-request', element: element as string, data: data as Record<string, unknown> })
const saved = () => JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'))

describe('asking for a change', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('saves the request, and the line in the pane starts with it and names the record', async () => {
    const r = await ask({ text: '$3,900', request: '  this total is wrong, it is 4,200 ' }, 'td.total')
    expect(r).toMatchObject({ status: 201, data: { notified: true } })
    expect(saved()).toMatchObject({ canvasFile: 'report.html', action: 'edit-request', element: 'td.total' })
    expect(JSON.stringify(saved().data)).toBe('{"request":"this total is wrong, it is 4,200","text":"$3,900"}')
    const line = runtime.sendKeys.mock.calls[0][1] as string
    expect(line).toContain('with data: {"request":"this total is wrong')
    expect(line).toContain(path.join(dir, fs.readdirSync(dir)[0]))
  })

  it('a long request still names the record in one line', async () => {
    await ask({ request: 'change\nthis '.repeat(150) })
    const line = runtime.sendKeys.mock.calls[0][1] as string
    expect(line).toContain(path.join(dir, fs.readdirSync(dir)[0]))
    expect(line).not.toContain('\n')
  })

  it('cuts the text and the element, and needs neither: the whole page', async () => {
    await ask({ request: 'shorter', text: 'x'.repeat(900) }, 'y'.repeat(900))
    expect([saved().data.text.length, saved().element.length]).toEqual([500, 300])
    fs.rmSync(dir, { recursive: true })
    await ask({ request: 'shorter' })
    expect(saved().data).toEqual({ request: 'shorter' })
  })

  it.each([undefined, null, {}, { request: '   ' }, { request: 5 }, { request: 'x'.repeat(2001) }])('refuses %j and saves nothing', async (data) => {
    expect((await ask(data)).status).toBe(400)
    expect(fs.existsSync(dir)).toBe(false)
    expect(runtime.sendKeys).not.toHaveBeenCalled()
  })
})
