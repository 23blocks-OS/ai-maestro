import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { main, parsePlan } from '../scripts/batch-move-agents.mjs'

type Agent = { id: string; name: string; sessions?: { index: number; status: string }[] }

/** A fake local server and a fake target host; the transfer is mocked, nothing real is touched */
function serve(handler: (method: string, url: string, body: any) => [number, unknown]): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let text = ''
      req.on('data', (c) => { text += c })
      req.on('end', () => {
        const [status, json] = handler(req.method!, req.url!, text ? JSON.parse(text) : undefined)
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json))
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() })
    })
  })
}

let dir: string
let local: Agent[]
let targetAgents: Agent[]
let calls: string[]
let failTransferOf: string | null
let localSrv: { url: string; close: () => void }
let targetSrv: { url: string; close: () => void }
let out: string[]
const log = (s: string) => out.push(s)

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-move-'))
  local = [{ id: 'id-a', name: 'alpha' }, { id: 'id-b', name: 'beta' }, { id: 'id-c', name: 'gamma' }]
  targetAgents = [{ id: 'id-x', name: 'existing' }]
  calls = []
  failTransferOf = null
  out = []
  targetSrv = await serve((m, u) => (m === 'GET' && u === '/api/agents' ? [200, { agents: targetAgents }] : [404, {}]))
  localSrv = await serve((m, u, body) => {
    if (m === 'GET' && u === '/api/agents') return [200, { agents: local }]
    if (m === 'GET' && u === '/api/hosts') return [200, { hosts: [
      { id: 'here', url: 'http://self', isSelf: true },
      { id: 'home2', url: targetSrv.url },
      { id: 'down', url: 'http://127.0.0.1:1' },
    ] }]
    const hib = u.match(/^\/api\/agents\/([^/]+)\/hibernate$/)
    if (m === 'POST' && hib) { calls.push(`hibernate ${hib[1]} ${body.sessionIndex}`); return [200, { success: true }] }
    const tr = u.match(/^\/api\/agents\/([^/]+)\/transfer$/)
    if (m === 'POST' && tr) {
      calls.push(`transfer ${tr[1]} ${body.targetHostId} ${body.mode}`)
      if (tr[1] === failTransferOf) return [500, { error: 'import on target host failed' }]
      const a = local.find(x => x.id === tr[1])!
      local = local.filter(x => x.id !== tr[1]) // a move removes the agent here
      targetAgents.push(a)
      return [200, { success: true, mode: 'move', newAgentId: a.id }]
    }
    return [404, { error: 'not found' }]
  })
})

afterEach(() => {
  localSrv.close()
  targetSrv.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const plan = (text: string) => { const f = path.join(dir, 'plan.txt'); fs.writeFileSync(f, text); return f }
const run = (...args: string[]) => main([...args, '--api', localSrv.url], log)

describe('batch-move-agents', () => {
  it('parses lines, ignores comments and blank lines, flags bad lines', () => {
    expect(parsePlan('# c\nalpha home2\n\nbeta  home2 # x\nbad\n')).toEqual({
      entries: [{ line: 2, agent: 'alpha', target: 'home2' }, { line: 4, agent: 'beta', target: 'home2' }],
      errors: ['line 5: expected "<agent> <target host id>", got "bad"'],
    })
  })

  it('refuses a plan with unknown agents, unknown, self or unreachable hosts, duplicates and name collisions', async () => {
    targetAgents.push({ id: 'other', name: 'gamma' })
    local.push({ id: 'id-d', name: 'delta' })
    const code = await run(plan('ghost home2\nalpha nowhere\nalpha home2\nid-a home2\nbeta here\ngamma home2\ndelta down\n'), '--apply')
    expect(code).toBe(1)
    const text = out.join('\n')
    expect(text).toContain('line 1 (ghost): no such agent')
    expect(text).toContain('line 2 (alpha): "nowhere" is not a host')
    expect(text).toContain('line 4 (id-a): listed twice')
    expect(text).toContain('line 5 (beta): "here" is this host')
    expect(text).toContain('already has an agent named "gamma"')
    expect(text).toContain('line 7 (delta): target host "down" is not reachable')
    expect(calls).toEqual([]) // nothing moved
  })

  it('prints a dry run by default and moves nothing', async () => {
    local[1].sessions = [{ index: 0, status: 'online' }]
    expect(await run(plan('alpha home2\nbeta home2\n'))).toBe(0)
    expect(out).toEqual([
      'alpha -> home2: move',
      'beta -> home2: skip (running; use --hibernate-first)',
      'Dry run: 1 of 2 would move. Add --apply to move them.',
    ])
    expect(calls).toEqual([])
    expect(fs.existsSync(path.join(dir, 'plan.txt.results.jsonl'))).toBe(false)
  })

  it('applies one at a time, skips running agents, hibernates them with --hibernate-first, and writes results', async () => {
    local[1].sessions = [{ index: 0, status: 'online' }, { index: 1, status: 'online' }]
    const f = plan('alpha home2\nbeta home2\n')
    expect(await run(f, '--apply')).toBe(0)
    expect(calls).toEqual(['transfer id-a home2 move'])
    const results = fs.readFileSync(`${f}.results.jsonl`, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(results.map(r => [r.agent, r.status])).toEqual([['alpha', 'moved'], ['beta', 'skipped']])

    calls = []
    expect(await run(f, '--apply', '--hibernate-first')).toBe(0)
    expect(calls).toEqual(['hibernate id-b 0', 'hibernate id-b 1', 'transfer id-b home2 move'])
    expect(out).toContain('skipped alpha -> home2: moved earlier')
  })

  it('a re-run skips agents already moved and never transfers them twice', async () => {
    const f = plan('alpha home2\nbeta home2\n')
    expect(await run(f, '--apply')).toBe(0)
    calls = []
    out = []
    expect(await run(f)).toBe(0) // the dry run of a finished plan is clean, though the agents are gone from here
    expect(out[0]).toBe('alpha -> home2: skip (moved earlier)')
    expect(await run(f, '--apply')).toBe(0)
    expect(calls).toEqual([])
  })

  it('stops at the first failure by default, and resumes after it', async () => {
    failTransferOf = 'id-b'
    const f = plan('alpha home2\nbeta home2\ngamma home2\n')
    expect(await run(f, '--apply')).toBe(1)
    expect(calls).toEqual(['transfer id-a home2 move', 'transfer id-b home2 move'])
    expect(out).toContain('failed  beta -> home2: import on target host failed')

    calls = []
    expect(await run(f, '--apply', '--continue-on-error')).toBe(1)
    expect(calls).toEqual(['transfer id-b home2 move', 'transfer id-c home2 move'])

    failTransferOf = null
    calls = []
    expect(await run(f, '--apply')).toBe(0)
    expect(calls).toEqual(['transfer id-b home2 move'])
  })
})
