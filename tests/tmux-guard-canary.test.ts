import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { tmuxSync } from '../lib/tmux-safe.mjs'
import { killSessionSync as runtimeKill } from '../lib/agent-runtime'
import { killSessionSync as tmuxRuntimeKill } from '../lib/tmux-runtime.mjs'

// Canary for tests/setup/tmux-guard.ts: under vitest, tmux built by the app's own code reaches a private server only.
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true } catch { return false } })()
const uid = process.getuid?.() ?? 0
const privateDir = process.env.TMUX_TMPDIR || ''
const privateSocket = path.join(privateDir, `tmux-${uid}`, 'default')
const onPrivate = (name: string) => {
  try { execFileSync('tmux', ['-S', privateSocket, 'has-session', '-t', `=${name}`], { stdio: 'ignore' }); return true } catch { return false }
}
// Every test that runs tmux stops here first if the guard is not in place
const guardOk = () => expect(/^aim-tmux-/.test(path.basename(privateDir)) && fs.existsSync(privateDir)
  && (!process.env.TMUX || process.env.TMUX.startsWith(privateSocket))).toBe(true)
const names = [`canary-a-${process.pid}`, `canary-b-${process.pid}`, `canary-c-${process.pid}`]

describe.skipIf(process.platform === 'win32' || !hasTmux)('tmux guard canary', () => {
  afterAll(() => { if (/^aim-tmux-/.test(path.basename(privateDir))) for (const n of names) try { execFileSync('tmux', ['-S', privateSocket, 'kill-session', '-t', `=${n}`], { stdio: 'ignore' }) } catch { /* gone */ } })

  it('points TMUX_TMPDIR at a private folder that exists, and TMUX away from the real server', () => {
    guardOk()
  })

  it('the app code path (tmux-safe) creates and finds sessions on the private socket', () => {
    guardOk()
    tmuxSync(['new-session', '-d', '-s', names[0], '-c', os.tmpdir()])
    expect(onPrivate(names[0])).toBe(true)
    // Socket choice does not depend on the command, so kill-server built this way would reach this socket too
    expect(fs.realpathSync(tmuxSync(['display-message', '-p', '#{socket_path}']).trim())).toBe(fs.realpathSync(privateSocket))
  })

  it('kill-session from agent-runtime and tmux-runtime (what agent-registry calls) reaches the private server', () => {
    guardOk()
    tmuxSync(['new-session', '-d', '-s', names[1], '-c', os.tmpdir()])
    runtimeKill(names[0])
    tmuxRuntimeKill(names[1])
    expect(onPrivate(names[0])).toBe(false)
    expect(onPrivate(names[1])).toBe(false)
  })

  it('a child with a scrubbed env still lands on a private server', () => {
    guardOk()
    execFileSync('tmux', ['new-session', '-d', '-s', names[2]], { env: { PATH: process.env.PATH ?? '' } as any, stdio: 'ignore' })
    expect(onPrivate(names[2])).toBe(true)
  })

  it('refuses a spawn that names the real socket folder', () => {
    guardOk()
    expect(() => execFileSync('tmux', ['-S', `/tmp/tmux-${uid}/default`, 'has-session'], { stdio: 'ignore' })).toThrow(/tmux guard/)
    expect(() => execFileSync('tmux', ['has-session'], { env: { PATH: process.env.PATH ?? '', TMUX: `/tmp/tmux-${uid}/default,1,0` } as any, stdio: 'ignore' })).not.toThrow(/tmux guard/)
  })
})
