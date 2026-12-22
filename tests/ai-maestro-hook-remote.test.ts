/** B059: the hook on a remote agent's own machine reports to its own heartbeat, with its token, and calls nothing else. */
import { it, expect } from 'vitest'
import { spawn } from 'child_process'
import http from 'http'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'

const HOOK = path.resolve(__dirname, '../scripts/claude-hooks/ai-maestro-hook.cjs')

it('sends hookStatus in the heartbeat, and no other request', async () => {
  const seen: Array<{ url?: string; auth?: string; body: any }> = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, body: body && JSON.parse(body) }); res.end('{}') })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-remote-'))
  try {
    const run = (event: object) => new Promise<void>(resolve => {
      const child = spawn(process.execPath, [HOOK], {
        env: {
          PATH: '/usr/bin:/bin', HOME: home, NODE_ENV: 'test',
          AIM_SERVER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          AIM_AGENT_ID: 'agent-1', AIMAESTRO_HOST_TOKEN: 'host-token', AGENT_TOKEN: 'another-token',
        },
        stdio: ['pipe', 'ignore', 'ignore'],
      })
      child.on('close', () => resolve())
      child.stdin.end(JSON.stringify({ cwd: '/workspace', session_id: 's1', ...event }))
    })
    await run({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' })
    await run({ hook_event_name: 'Stop' })
    await run({ hook_event_name: 'UserPromptSubmit', prompt: 'again' })
    await run({ hook_event_name: 'StopFailure', error: 'model_not_found' })
    expect(new Set(seen.map(r => `${r.url} ${r.auth}`))).toEqual(new Set(['/api/agents/agent-1/heartbeat Bearer host-token']))
    expect(seen.map(r => r.body.hookStatus)).toEqual(['active', 'idle', 'active', 'idle'])
    expect(seen.map(r => r.body.stopFailure)).toEqual([undefined, undefined, undefined, 'model_not_found'])
  } finally {
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
}, 20_000)
