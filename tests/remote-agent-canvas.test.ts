/**
 * The canvas of a remote agent: read from its machine and clicks saved there, through the real client with a fake
 * fetch. A machine that does not answer and an older agent server are errors the tab shows, never an empty list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'

const { home } = vi.hoisted(() => {
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-remote-'))
  process.env.HOME = home
  return { home: home as string }
})

const ID = '00000000-0000-4000-8000-0000000000c3'
const agent = { id: ID, name: 'remote-bob', program: 'claude', deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:9000' } as Record<string, unknown> } }
const fake = vi.hoisted(() => ({ client: {} as Record<string, any>, chat: vi.fn() }))

vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig<any>()),
  getAgent: (id: string) => (id === ID ? agent : null),
  getAgentByName: () => null,
  getAgentByAlias: () => null,
}))
vi.mock('@/lib/remote-agent-client', async (orig) => ({ ...(await orig<any>()), remoteClientFor: () => fake.client }))
vi.mock('@/lib/remote-agent-chat', () => ({ sendRemoteChat: fake.chat }))

import { listCanvasFiles, getCanvasFile, submitInteraction, listInteractions, setCanvasTags, publishCanvasPage } from '@/services/agents-canvas-service'
import { createRemoteAgentClient, RemoteAgentError } from '@/lib/remote-agent-client'

type Answer = { status?: number; body?: unknown }
let routes: Record<string, Answer>
let calls: { method: string; path: string; body?: any }[]

/** The real client over a fake agent server */
function server(next: Record<string, Answer>) {
  routes = next
  const fetchImpl = async (url: string, init: RequestInit) => {
    const u = new URL(url)
    const key = `${init.method} ${u.pathname}`
    calls.push({ method: init.method!, path: u.pathname + u.search, body: init.body ? JSON.parse(init.body as string) : undefined })
    const a = routes[key] ?? { status: 404 }
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {}), { status: a.status ?? 200 })
  }
  fake.client = createRemoteAgentClient({ apiUrl: 'http://10.0.0.5:9000', tokenSecret: 'T' }, { fetch: fetchImpl as typeof fetch, getSecret: async () => 'x' })
}
const unreachable = () => {
  const down = async () => { throw new RemoteAgentError('GET /api/canvas failed: ECONNREFUSED', 'network') }
  fake.client = { canvasList: down, canvasFile: down, canvasInteractions: down, saveCanvasInteraction: down, status: down }
}
const message = (r: { data?: unknown }) => (r.data as { message: string }).message

beforeEach(() => {
  calls = []
  fake.chat.mockReset().mockResolvedValue({ ok: true })
  delete agent.deployment.cloud.status
})

describe('the canvas of a remote agent', () => {
  it('lists the pages of its machine, newest first, and drops what is not a page entry', async () => {
    const at = (n: number) => `2026-12-0${n}T00:00:00.000Z`
    server({ 'GET /api/canvas': { body: { files: [
      { name: 'a.html', path: 'a.html', size: 1, modifiedAt: at(1), tags: [' report ', 7] },
      { name: 'b.html', path: 'b.html', size: 2, modifiedAt: at(2), tags: [] },
      { name: 'x.html', path: '../x.html', size: 1, modifiedAt: at(3) },
      null,
    ] } } })
    const r = await listCanvasFiles(ID)
    expect(r.status).toBe(200)
    const files = (r.data as { files: { path: string; tags: string[] }[] }).files
    expect(files.map(f => f.path)).toEqual(['b.html', 'a.html'])
    expect(files[1].tags).toEqual(['report'])
  })

  it('reads one page; the host sets the content type', async () => {
    server({ 'GET /api/canvas': { body: '<p>hi</p>' } })
    const r = await getCanvasFile(ID, 'reports/a.html')
    expect(r.data).toMatchObject({ content: '<p>hi</p>', fileName: 'a.html', contentType: 'text/html; charset=utf-8' })
    expect(calls[0].path).toBe('/api/canvas?file=reports%2Fa.html')
  })

  it('refuses a bad path before the machine is asked', async () => {
    server({})
    for (const file of ['../a.html', '/etc/a.html', 'a.txt']) expect((await getCanvasFile(ID, file)).status).toBe(400)
    expect(calls).toEqual([])
  })

  it('tells a missing page from an agent server without the routes', async () => {
    server({ 'GET /api/status': { body: { features: ['canvas'] } } })
    expect((await getCanvasFile(ID, 'gone.html')).status).toBe(404)
    server({ 'GET /api/status': { body: { features: ['inbox'] } } })
    for (const r of [await listCanvasFiles(ID), await getCanvasFile(ID, 'a.html'), await listInteractions(ID)]) {
      expect(r.status).toBe(501)
      expect(message(r)).toContain('older agent server')
    }
  })

  it('says so when the machine does not answer or is stopped, never an empty list', async () => {
    unreachable()
    const r = await listCanvasFiles(ID)
    expect(r.status).toBe(502)
    expect(message(r)).toContain('did not answer')
    expect((await submitInteraction(ID, { action: 'ok', canvasFile: 'a.html' })).status).toBe(502)
    expect(fake.chat).not.toHaveBeenCalled()
    agent.deployment.cloud.status = 'stopped'
    expect(message(await listCanvasFiles(ID))).toContain('is stopped')
  })

  it('saves a click on the machine and tells the agent through the remote chat', async () => {
    server({ 'POST /api/canvas/interactions': { status: 201, body: { path: '/home/agent/rec.json' } } })
    const r = await submitInteraction(ID, { action: 'edit-request', canvasFile: 'a.html', data: { request: 'fix the total' } })
    expect(r).toMatchObject({ status: 201, data: { notified: true } })
    expect(calls[0].body).toMatchObject({ canvasFile: 'a.html', action: 'edit-request', data: { request: 'fix the total' } })
    expect(fake.chat.mock.calls[0][1]).toMatch(/^\[CANVAS\] a\.html: .*\(full request: \/home\/agent\/rec\.json\)$/)
    // nothing is written on the host
    expect(fs.existsSync(path.join(home, '.aimaestro', 'agents', ID, 'canvas'))).toBe(false)
  })

  it('keeps notified and reason when the line does not go', async () => {
    server({ 'POST /api/canvas/interactions': { status: 201, body: {} } })
    fake.chat.mockResolvedValue({ ok: false, error: 'Agent session is not online' })
    const r = await submitInteraction(ID, { action: 'ok', canvasFile: 'a.html' })
    expect(r.data).toMatchObject({ notified: false, reason: 'not_running' })
  })

  it('tags and save to project answer with a clear message', async () => {
    server({})
    const tags = setCanvasTags(ID, { file: 'a.html', tags: ['x'] })
    expect(tags.status).toBe(400)
    expect(message(tags)).toContain('remote agent')
    expect(message(publishCanvasPage(ID, { file: 'a.html' }))).toContain('not on this host')
  })
})
