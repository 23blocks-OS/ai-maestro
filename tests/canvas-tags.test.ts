/**
 * Canvas page tags (Agent Actions spec, chapter 8): the parser, the in-place rewrite, and the API.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { NextRequest } from 'next/server'

const { home } = vi.hoisted(() => {
  // The canvas service reads os.homedir() when it loads: point HOME at a temp dir before any import.
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'canvas-tags-'))
  process.env.HOME = home
  return { home: home as string }
})
vi.mock('@/lib/agent-registry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent-registry')>()
  return { ...actual, getAgent: (id: string) => (id === 'agent-1' ? { id: 'agent-1', name: 'acme-bot' } : null) }
})

import { readPageTags, writePageTags, validateTags, normalizeTags } from '@/lib/canvas-tags'
import { parseA2uiMessages } from '@/lib/a2ui-canvas'
import { listCanvasFiles } from '@/services/agents-canvas-service'
import * as tagsRoute from '@/app/api/agents/[id]/canvas/tags/route'

const HTML = '<!DOCTYPE html>\n<html>\n<head>\n<title>Acme</title>\n</head>\n<body><p>Hi</p></body>\n</html>\n'

describe('tag rules', () => {
  it('reader skips bad tags, trims, dedupes case-insensitively, caps at 20', () => {
    expect(normalizeTags([' report ', 'Report', '', 'a,b', 'x\u0001', 'y'.repeat(33), 'weekly'])).toEqual(['report', 'weekly'])
    expect(normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(20)
    expect(normalizeTags('report')).toEqual([])
  })

  it('writer rejects lists that break the rules', () => {
    expect(validateTags(['ok', ' Weekly ', 'OK'])).toEqual({ tags: ['ok', 'Weekly'] })
    expect(validateTags([])).toEqual({ tags: [] })
    expect('error' in validateTags('report')).toBe(true)
    expect('error' in validateTags([1])).toBe(true)
    expect('error' in validateTags(['   '])).toBe(true)
    expect('error' in validateTags(['y'.repeat(33)])).toBe(true)
    expect('error' in validateTags(['a\nb'])).toBe(true)
    expect('error' in validateTags(Array.from({ length: 21 }, (_, i) => `t${i}`))).toBe(true)
  })
})

describe('HTML pages', () => {
  it('reads the first aap:tags meta, any attribute order and quoting', () => {
    expect(readPageTags('a.html', HTML)).toEqual([])
    expect(readPageTags('a.html', '<head><meta name="aap:tags" content="report, weekly ,,Report"></head>')).toEqual(['report', 'weekly'])
    expect(readPageTags('a.html', "<head><meta content='acme' NAME='AAP:Tags'><meta name=\"aap:tags\" content=\"other\"></head>")).toEqual(['acme'])
    expect(readPageTags('a.html', '<meta name="description" content="x, y">')).toEqual([])
    expect(readPageTags('a.html', '<meta name="aap:tags" content="a &amp; b">')).toEqual(['a & b'])
  })

  it('inserts a meta at the start of <head> when there is none, changing nothing else', () => {
    const out = writePageTags('a.html', HTML, ['report', 'weekly'])
    expect(out).toBe(HTML.replace('<head>', '<head>\n<meta name="aap:tags" content="report, weekly">'))
    expect(readPageTags('a.html', out)).toEqual(['report', 'weekly'])
  })

  it('replaces only the existing meta, and removes it for an empty list', () => {
    const tagged = HTML.replace('<title>', '<meta charset="utf-8"><meta name="aap:tags" content="old"><title>')
    const out = writePageTags('a.html', tagged, ['new', 'a "quoted" tag'])
    expect(out).toBe(tagged.replace('content="old"', 'content="new, a &quot;quoted&quot; tag"'))
    expect(readPageTags('a.html', out)).toEqual(['new', 'a "quoted" tag'])
    expect(writePageTags('a.html', tagged, [])).toBe(tagged.replace('<meta name="aap:tags" content="old">', ''))
    expect(writePageTags('a.html', HTML, [])).toBe(HTML)
  })

  it('without <head>: after the doctype, or at the start', () => {
    expect(writePageTags('a.html', '<!doctype html><p>x</p>', ['a'])).toBe('<!doctype html>\n<meta name="aap:tags" content="a"><p>x</p>')
    expect(writePageTags('a.html', '<p>x</p>', ['a'])).toBe('<meta name="aap:tags" content="a">\n<p>x</p>')
    expect(writePageTags('a.html', '<header>h</header>', ['a'])).toBe('<meta name="aap:tags" content="a">\n<header>h</header>')
  })
})

describe('A2UI pages', () => {
  const MSGS = [{ version: '1.0', createSurface: { surfaceId: 's', catalogId: 'c' } }]

  it('reads tags from the object form only', () => {
    expect(readPageTags('p.a2ui.json', JSON.stringify({ tags: ['report', 'Report', 3], messages: MSGS }))).toEqual(['report'])
    expect(readPageTags('p.a2ui.json', JSON.stringify(MSGS))).toEqual([])
    expect(readPageTags('p.a2ui.json', 'not json')).toEqual([])
    expect(readPageTags('p.a2ui.jsonl', '{"tags":["x"]}')).toEqual([])
  })

  it('a bare list becomes the object form; messages are unchanged and still parse', () => {
    const out = writePageTags('p.a2ui.json', JSON.stringify(MSGS), ['weekly'])
    expect(JSON.parse(out)).toEqual({ tags: ['weekly'], messages: MSGS })
    expect(parseA2uiMessages(out, 'p.a2ui.json')).toEqual(MSGS)
  })

  it('sets the tags member of the object form, keeps other members, empty list removes it', () => {
    const page = JSON.stringify({ tags: ['old'], extra: 1, messages: MSGS })
    expect(JSON.parse(writePageTags('p.a2ui.json', page, ['new']))).toEqual({ tags: ['new'], extra: 1, messages: MSGS })
    expect(JSON.parse(writePageTags('p.a2ui.json', page, []))).toEqual({ extra: 1, messages: MSGS })
    expect(writePageTags('p.a2ui.json', JSON.stringify(MSGS), [])).toBe(JSON.stringify(MSGS))
  })

  it('a single message object is wrapped; JSONL and bad JSON are refused', () => {
    expect(JSON.parse(writePageTags('p.a2ui.json', JSON.stringify(MSGS[0]), ['a']))).toEqual({ tags: ['a'], messages: MSGS })
    expect(() => writePageTags('p.a2ui.jsonl', '{}', ['a'])).toThrow(/JSONL/)
    expect(() => writePageTags('p.a2ui.json', '{nope', ['a'])).toThrow(/JSON/)
  })
})

describe('canvas tags API', () => {
  const canvas = path.join(home, '.aimaestro', 'agents', 'agent-1', 'canvas')
  const put = (id: string, body: unknown) =>
    tagsRoute.PUT(new NextRequest('http://localhost/api/agents/x/canvas/tags', { method: 'PUT', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })

  beforeEach(() => {
    fs.rmSync(canvas, { recursive: true, force: true })
    fs.mkdirSync(path.join(canvas, 'reports'), { recursive: true })
    fs.writeFileSync(path.join(canvas, 'reports', 'weekly.html'), HTML)
    fs.writeFileSync(path.join(canvas, 'approvals.a2ui.json'), JSON.stringify({ tags: ['acme'], messages: [] }))
    fs.writeFileSync(path.join(canvas, 'live.a2ui.jsonl'), '{}\n')
  })

  it('lists tags per page', async () => {
    const files = ((await listCanvasFiles('agent-1')).data as { files: { path: string; tags: string[] }[] }).files
    const byPath = Object.fromEntries(files.map(f => [f.path, f.tags]))
    expect(byPath).toEqual({ 'reports/weekly.html': [], 'approvals.a2ui.json': ['acme'], 'live.a2ui.jsonl': [] })
  })

  it('saves tags into the file, and the list sees them', async () => {
    const res = await put('agent-1', { file: 'reports/weekly.html', tags: ['report', ' Weekly ', 'REPORT'] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ file: 'reports/weekly.html', tags: ['report', 'Weekly'] })
    expect(fs.readFileSync(path.join(canvas, 'reports', 'weekly.html'), 'utf8')).toContain('<meta name="aap:tags" content="report, Weekly">')
    const files = ((await listCanvasFiles('agent-1')).data as { files: { path: string; tags: string[] }[] }).files
    expect(files.find(f => f.path === 'reports/weekly.html')!.tags).toEqual(['report', 'Weekly'])
    expect(fs.readdirSync(path.join(canvas, 'reports'))).toEqual(['weekly.html']) // no temp file left
  })

  it('refuses bad paths, bad tags, JSONL pages and unknown agents', async () => {
    for (const file of ['../x.html', '/etc/x.html', 'reports/../../x.html', 'notes.txt', '', undefined]) {
      expect((await put('agent-1', { file, tags: ['a'] })).status).toBe(400)
    }
    expect((await put('agent-1', { file: 'missing.html', tags: ['a'] })).status).toBe(404)
    expect((await put('agent-1', { file: 'reports/weekly.html', tags: ['a,b'] })).status).toBe(400)
    expect((await put('agent-1', { file: 'reports/weekly.html', tags: 'a' })).status).toBe(400)
    expect((await put('agent-1', { file: 'live.a2ui.jsonl', tags: ['a'] })).status).toBe(400)
    expect((await put('nobody', { file: 'reports/weekly.html', tags: ['a'] })).status).toBe(404)
    expect(fs.readFileSync(path.join(canvas, 'reports', 'weekly.html'), 'utf8')).toBe(HTML)
  })
})
