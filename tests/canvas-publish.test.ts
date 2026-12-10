/** F145: a canvas page is copied to docs/canvas in the agent's working directory, and nowhere else. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PassThrough } from 'stream'
import fs from 'fs'
import path from 'path'
import { NextRequest } from 'next/server'

const { home, agent } = vi.hoisted(() => {
  const home = require('fs').realpathSync(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-publish-')))
  process.env.HOME = home
  return { home: home as string, agent: {} as Record<string, unknown> }
})
vi.mock('@/lib/agent-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-registry')>()),
  getAgent: (id: string) => (id === 'agent-1' ? { id: 'agent-1', name: 'acme-bot', ...agent } : null),
}))

import { publishCanvasPage } from '@/services/agents-canvas-service'
import * as route from '@/app/api/agents/[id]/canvas/publish/route'
import { createHeadlessRouter } from '@/services/headless-router'

const canvas = path.join(home, '.aimaestro/agents/agent-1/canvas')
const work = path.join(home, 'project')
const outside = path.join(home, 'outside')
const target = path.join(work, 'docs/canvas/reports/sales.html')
const publish = (file: string, overwrite?: unknown) => publishCanvasPage('agent-1', { file, overwrite })

beforeEach(() => {
  for (const dir of [canvas, work, outside]) fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(canvas, 'reports'), { recursive: true })
  fs.mkdirSync(work)
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(canvas, 'reports/sales.html'), '<p>sales</p>')
  for (const key of Object.keys(agent)) delete agent[key]
  agent.workingDirectory = work
})

describe('save to project', () => {
  it('copies the page, and answers where it is', () => {
    expect(publish('reports/sales.html')).toEqual({ status: 200, data: { path: target } })
    expect(fs.readFileSync(target, 'utf8')).toBe('<p>sales</p>')
  })

  it('asks before it replaces a file with other content', () => {
    publish('reports/sales.html')
    expect(publish('reports/sales.html').status).toBe(200) // the same content
    fs.writeFileSync(target, 'edited by a person')
    expect(publish('reports/sales.html').status).toBe(409)
    expect(publish('reports/sales.html', 'yes').status).toBe(409)
    expect(fs.readFileSync(target, 'utf8')).toBe('edited by a person')
    expect(publish('reports/sales.html', true).status).toBe(200)
    expect(fs.readFileSync(target, 'utf8')).toBe('<p>sales</p>')
  })

  it('refuses an agent with no folder on this host', () => {
    agent.workingDirectory = path.join(home, 'gone')
    expect(publish('reports/sales.html').status).toBe(400)
    expect(fs.existsSync(path.join(home, 'gone'))).toBe(false)
    agent.workingDirectory = undefined
    expect(publish('reports/sales.html').status).toBe(400)
    agent.workingDirectory = work
    for (const provider of ['local-container', 'remote']) {
      agent.deployment = { type: 'cloud', cloud: { provider } }
      expect(publish('reports/sales.html').status).toBe(400)
    }
    expect(fs.readdirSync(work)).toEqual([])
  })

  it.each(['docs', 'docs/canvas', 'docs/canvas/reports'])('refuses when %s links outside the project', (link) => {
    fs.mkdirSync(path.dirname(path.join(work, link)), { recursive: true })
    fs.symlinkSync(outside, path.join(work, link))
    expect(publish('reports/sales.html', true).status).toBe(400)
    expect(fs.readdirSync(outside)).toEqual([])
  })

  it('refuses when the file itself is a link, to a file or to nothing', () => {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(path.join(outside, 'x.html'), 'theirs')
    for (const to of ['x.html', 'new.html']) {
      fs.symlinkSync(path.join(outside, to), target)
      expect(publish('reports/sales.html', true).status).toBe(400)
      fs.rmSync(target)
    }
    expect(fs.readdirSync(outside)).toEqual(['x.html'])
    expect(fs.readFileSync(path.join(outside, 'x.html'), 'utf8')).toBe('theirs')
  })

  it('works in a project reached through a link, and with a link that stays inside', () => {
    fs.symlinkSync(work, path.join(outside, 'link'))
    agent.workingDirectory = path.join(outside, 'link')
    fs.mkdirSync(path.join(work, 'documents'))
    fs.symlinkSync(path.join(work, 'documents'), path.join(work, 'docs'))
    expect(publish('reports/sales.html').status).toBe(200)
    expect(fs.existsSync(path.join(work, 'documents/canvas/reports/sales.html'))).toBe(true)
  })

  it('refuses a path that is not a page of the agent', () => {
    expect(publish('../x.html').status).toBe(400)
    expect(publish('missing.html').status).toBe(404)
    fs.symlinkSync(path.join(canvas, 'reports/sales.html'), path.join(canvas, 'link.html'))
    expect(publish('link.html').status).toBe(404)
    expect(publishCanvasPage('agent-1', {}).status).toBe(400)
    expect(publishCanvasPage('nobody', { file: 'reports/sales.html' }).status).toBe(404)
  })
})

describe('both servers answer it', () => {
  it('the Next route', async () => {
    const res = await route.POST(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ file: 'reports/sales.html' }) }), { params: Promise.resolve({ id: 'agent-1' }) })
    expect([res.status, await res.json()]).toEqual([200, { path: target }])
    const bad = await route.POST(new NextRequest('http://localhost/x', { method: 'POST', body: 'null' }), { params: Promise.resolve({ id: 'agent-1' }) })
    expect(bad.status).toBe(400)
  })

  it('the headless router', async () => {
    const req: any = Object.assign(new PassThrough(), { method: 'POST', url: '/api/agents/agent-1/canvas/publish', headers: { 'content-type': 'application/json' } })
    const res: any = { status: 0, out: '', writeHead(s: number) { this.status = s }, end(text: string) { this.out += text || '' } }
    const done = createHeadlessRouter().handle(req, res)
    req.end(JSON.stringify({ file: 'reports/sales.html' }))
    await done
    expect([res.status, JSON.parse(res.out)]).toEqual([200, { path: target }])
  })
})
