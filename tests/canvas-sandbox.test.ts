/** B052: a canvas page is untrusted: its raw address runs sandboxed, and only its own iframe can speak for it. */
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { PassThrough } from 'stream'
import fs from 'fs'
import path from 'path'
import { NextRequest } from 'next/server'

const { home } = vi.hoisted(() => {
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-sandbox-'))
  process.env.HOME = home
  return { home: home as string }
})
vi.mock('@/lib/agent-registry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/agent-registry')>()),
  getAgent: (id: string) => (id === 'agent-1' ? { id: 'agent-1', name: 'acme-bot' } : null),
}))

import { pageMessage } from '@/lib/canvas-page'
import * as route from '@/app/api/agents/[id]/canvas/route'
import { createHeadlessRouter } from '@/services/headless-router'

const URL_PATH = '/api/agents/agent-1/canvas?file=x.html'
const CSP = 'sandbox allow-scripts'

describe('the raw address of a page', () => {
  beforeAll(() => {
    const dir = path.join(home, '.aimaestro/agents/agent-1/canvas')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'x.html'), '<script>1</script>')
  })

  it('is sandboxed by the Next route', async () => {
    const res = await route.GET(new NextRequest(`http://localhost${URL_PATH}`), { params: Promise.resolve({ id: 'agent-1' }) })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBe(CSP)
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('is sandboxed by the headless router', async () => {
    const req: any = Object.assign(new PassThrough(), { method: 'GET', url: URL_PATH, headers: {} })
    const res: any = { status: 0, headers: {}, writeHead(s: number, h: object) { this.status = s; this.headers = h }, end() {} }
    req.end()
    await createHeadlessRouter().handle(req, res)
    expect(res.status).toBe(200)
    expect(res.headers).toMatchObject({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' })
  })
})

describe('messages to the dashboard', () => {
  const frame = { contentWindow: {} }
  const data = { type: 'canvas:interaction', action: 'approve' }

  it('counts only from the open page itself', () => {
    expect(pageMessage({ source: frame.contentWindow, data }, frame)).toBe(data)
    expect(pageMessage({ source: {}, data }, frame)).toBeNull()
    expect(pageMessage({ source: null, data }, null)).toBeNull()
    expect(pageMessage({ source: null, data }, { contentWindow: null })).toBeNull()
    expect(pageMessage({ source: frame.contentWindow, data: 'text' }, frame)).toBeNull()
  })
})
