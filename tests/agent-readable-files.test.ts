/** A path in a request never makes AI Maestro read a file outside the agent's folder, or one that is not a conversation */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const m = vi.hoisted(() => ({ agents: {} as Record<string, any> }))
vi.mock('@/lib/agent-registry', async (o) => ({ ...(await o<any>()), getAgent: (id: string) => m.agents[id] ?? null }))

import { agentFolder, filesInside, isConversationFile } from '@/lib/agent-readable-files'
import { parseConversationFile } from '@/services/config-service'
import { parsePythonProject } from '@/lib/rag/parsers/python-parser'

let tmp: string, work: string, secret: string
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-files-'))
  work = path.join(tmp, 'work')
  fs.mkdirSync(path.join(work, 'docs'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'work-other'))
  fs.mkdirSync(path.join(tmp, '.config'))
  secret = path.join(tmp, '.config', 'hosts.yml')
  fs.writeFileSync(secret, 'token: x\n')
  fs.writeFileSync(path.join(tmp, '.config', 'x.py'), 'def leaked():\n    return 1\n')
  fs.writeFileSync(path.join(work, 'docs', 'a.md'), '# A\n')
  fs.writeFileSync(path.join(work, 'ok.py'), 'def fine():\n    return 1\n')
  fs.symlinkSync(secret, path.join(work, 'docs', 'link.md'))
  fs.symlinkSync(path.join(tmp, '.config'), path.join(work, 'out'))
  fs.symlinkSync(path.join(tmp, '.config', 'x.py'), path.join(work, 'link.py'))
  m.agents.near = { id: 'near', name: 'near', workingDirectory: work, sessions: [] }
  m.agents.bare = { id: 'bare', name: 'bare', sessions: [] }
})
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('agentFolder', () => {
  it('is the agent\'s own folder, or one inside it', () => {
    expect(agentFolder('near')).toEqual({ dir: work })
    expect(agentFolder('near', '')).toEqual({ dir: work })
    expect(agentFolder('near', path.join(work, 'docs'))).toEqual({ dir: path.join(work, 'docs') })
  })
  it('refuses everything else', () => {
    for (const p of [tmp, path.join(tmp, '.config'), secret, '/', path.join(work, '..'), work + '-other', path.join(work, 'out'), 'docs', path.join(work, 'missing'), 7, [work], {}])
      expect(agentFolder('near', p), String(p)).toHaveProperty('error')
    expect(agentFolder('bare')).toHaveProperty('error')
    expect(agentFolder('nobody')).toHaveProperty('error')
  })
})

describe('files', () => {
  it('a link out of the folder is left out', () => {
    expect(filesInside(work, [path.join(work, 'docs', 'a.md'), path.join(work, 'docs', 'link.md'), path.join(work, 'out', 'hosts.yml'), secret])).toEqual([path.join(work, 'docs', 'a.md')])
  })
  it('the code parsers use the same rule', async () => {
    const files = await parsePythonProject(work, {})
    expect(JSON.stringify(files)).toContain('fine')
    expect(JSON.stringify(files)).not.toContain('leaked')
  })
})

describe('conversations', () => {
  it('reads a conversation file and nothing else, whatever the name says', async () => {
    const dir = path.join(tmp, '.claude', 'projects', 'p')
    fs.mkdirSync(dir, { recursive: true })
    const good = path.join(dir, 's.jsonl'), link = path.join(dir, 'link.jsonl')
    fs.writeFileSync(good, '{"type":"user"}\n')
    fs.symlinkSync(secret, link)
    expect(isConversationFile(good)).toBe(true)
    for (const f of [secret, link, path.join(dir, 'none.jsonl'), dir, 'projects/s.jsonl', undefined, 5]) expect(isConversationFile(f), String(f)).toBe(false)
    expect((await parseConversationFile(good)).status).toBe(200)
    expect((await parseConversationFile(secret)).status).toBe(404)
  })
})
