/**
 * Two Claude programs in one agent's folder both act as the agent: the messaging scripts find the agent from the
 * folder, so a plain `claude` opened in a terminal read the agent's mail while only the tmux agent remembered it
 * (2026-11-30). AI Maestro warns: doctor check, agent card, server log.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { liveClaudeSessions, claudesInFolder, whereClaudeRuns } from '@/lib/agent-runtime-kind.mjs'
import { checkSharedFolder } from '@/services/doctor-checks'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sessions-'))
const write = (pid: number, rec: object) => fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ pid, ...rec }))
write(101, { cwd: '/work/acme', kind: 'interactive', entrypoint: 'cli', tmux: 'acme-dev:@1.%1' })
write(102, { cwd: '/work/acme/', kind: 'interactive', entrypoint: 'cli' })                 // a terminal outside AI Maestro
write(103, { cwd: '/work/acme', kind: 'interactive', entrypoint: 'sdk-ts' })               // AI Maestro's own SDK part
write(104, { cwd: '/work/acme', kind: 'interactive', entrypoint: 'cli' })                  // dead process
write(105, { cwd: '/work/other', kind: 'interactive', entrypoint: 'cli', tmux: 'other:@2.%2' })
fs.writeFileSync(path.join(dir, '106.json'), '{not json')
fs.writeFileSync(path.join(dir, '101.abc.key'), 'x')
const alive = (pid: number) => pid !== 104

describe('Claude programs in an agent folder', () => {
  const sessions = liveClaudeSessions({ dir, alive })

  it('reads live CLI sessions only, skipping SDK parts, dead processes and junk', () => {
    expect(sessions.map((s: { pid: number }) => s.pid).sort()).toEqual([101, 102, 105])
  })

  it('finds both programs in the agent folder, trailing slash or not', () => {
    const here = claudesInFolder({ workingDirectory: '/work/acme' }, sessions)
    expect(here.map((s: { pid: number }) => s.pid).sort()).toEqual([101, 102])
    expect(here.map(whereClaudeRuns).sort()).toEqual(['a terminal outside AI Maestro', 'tmux session acme-dev'])
  })

  it('the doctor warns for that agent and passes for the one with a single program', () => {
    const agents = [
      { id: 'a1', name: 'acme-dev', workingDirectory: '/work/acme' },
      { id: 'a2', name: 'other', workingDirectory: '/work/other' },
    ] as any
    const c = checkSharedFolder(agents, sessions)
    expect(c.status).toBe('warn')
    expect(c.items?.map(i => i.agentName)).toEqual(['acme-dev'])
    expect(c.items?.[0].message).toContain('pid 102 (a terminal outside AI Maestro)')
    expect(checkSharedFolder([agents[1]], sessions).status).toBe('pass')
  })

  it('a missing sessions folder means nothing runs', () => {
    expect(liveClaudeSessions({ dir: path.join(dir, 'nope') })).toEqual([])
  })
})
