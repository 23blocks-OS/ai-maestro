/**
 * F156 against a real tmux, on a private socket in a temp folder (the default server is never touched): the size a
 * phone's own client needs, and that a client attached with ignore-size never changes the window.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import * as rt from '@/lib/tmux-runtime.mjs'

const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true } catch { return false } })()
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-f156-'))
const sock = path.join(dir, 's')
const T = (args: string[]) => execFileSync('tmux', ['-S', sock, '-f', '/dev/null', ...args], { encoding: 'utf8' })
const S = 'aimf156'

afterAll(() => {
  // Its only session: the private server exits with it
  try { T(['kill-session', '-t', `=${S}`]) } catch { /* gone */ }
  fs.rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!hasTmux)('a phone client with ignore-size (F156)', () => {
  const pty = async () => (await import('node-pty')).default
  const clients = () => T(['list-clients', '-t', `=${S}`, '-F', '#{client_flags}']).trim().split('\n').filter(Boolean)
  const size = () => T(['display-message', '-p', '-t', `=${S}:`, '#{window_width}x#{window_height}']).trim()
  const until = async (ok: () => boolean) => { for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)) }
  const attach = async (cols: number, rows: number, ignoreSize: boolean) => {
    const { command, args } = rt.attachCommand(S, { socketPath: sock, ignoreSize })
    return (await pty()).spawn(command, args, { name: 'xterm-256color', cols, rows, env: rt.attachEnv(process.env) as any })
  }

  it('alone, the phone starts at the window size (plus its status line), so the window keeps its size', async () => {
    T(['new-session', '-d', '-s', S, '-x', '150', '-y', '39'])
    const at = await rt.windowClientSizeAsync(S, { socketPath: sock })
    expect(at).toEqual({ cols: 150, rows: 40 })
    const phone = await attach(at!.cols, at!.rows, true)
    await until(() => clients().length === 1)
    expect(clients().join()).toMatch(/ignore-size/)
    await new Promise((r) => setTimeout(r, 200))
    expect(size()).toBe('150x39')
    phone.kill()
    await until(() => clients().length === 0)
    expect(clients()).toEqual([])
  })

  it('next to a desktop, a phone of any size never changes the window; closing it leaves the session', async () => {
    const desk = await attach(150, 40, false)
    await until(() => clients().length === 1)
    const phone = await attach(40, 20, true)
    await until(() => clients().length === 2)
    phone.resize(30, 10)
    await new Promise((r) => setTimeout(r, 300))
    expect(size()).toBe('150x39')
    phone.kill()
    await until(() => clients().length === 1)
    expect(size()).toBe('150x39')
    desk.kill()
    await until(() => clients().length === 0)
    expect(T(['has-session', '-t', `=${S}`])).toBe('') // the session stays
  })

  it('following the window: resizing the phone to the new window size never changes the window', async () => {
    // Next to a desktop: the desktop resizes the window, the phone follows it
    const desk = await attach(150, 40, false)
    await until(() => clients().length === 1)
    const phone = await attach(150, 40, true)
    await until(() => clients().length === 2)
    desk.resize(120, 30)
    await until(() => size() === '120x29')
    expect(size()).toBe('120x29')
    const next = await rt.windowClientSizeAsync(S, { socketPath: sock })
    expect(next).toEqual({ cols: 120, rows: 30 })
    phone.resize(next!.cols, next!.rows)
    await new Promise((r) => setTimeout(r, 300))
    expect(size()).toBe('120x29')
    // Alone after the desktop leaves: the window takes the phone's size, which is the size it reads back (no drift)
    desk.kill()
    await until(() => clients().length === 1)
    await new Promise((r) => setTimeout(r, 300))
    expect(size()).toBe('120x29')
    expect(await rt.windowClientSizeAsync(S, { socketPath: sock })).toEqual({ cols: 120, rows: 30 })
    phone.kill()
    await until(() => clients().length === 0)
  })

  it('the status line count: off adds no row, 2 adds two', async () => {
    try {
      T(['set-option', '-t', S, 'status', 'off'])
      const off = T(['display-message', '-p', '-t', `=${S}:`, '#{window_height}']).trim()
      expect(await rt.windowClientSizeAsync(S, { socketPath: sock })).toMatchObject({ rows: Number(off) })
      T(['set-option', '-t', S, 'status', '2'])
      const two = T(['display-message', '-p', '-t', `=${S}:`, '#{window_height}']).trim()
      expect(await rt.windowClientSizeAsync(S, { socketPath: sock })).toMatchObject({ rows: Number(two) + 2 })
    } finally {
      T(['set-option', '-t', S, 'status', 'on'])
    }
  })
})
