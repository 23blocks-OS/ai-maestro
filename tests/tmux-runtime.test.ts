/**
 * lib/tmux-runtime.mjs: the tmux operations server.mjs and TmuxRuntime share.
 *
 * F026 Phase 0 moved server.mjs's tmux calls here without changing what tmux
 * receives. These tests pin the exact argv of each operation to the shell
 * strings and execFile calls they replaced (quoted in each test), and check
 * that a bad target is refused before tmux runs. Only `tmux`/`tmuxSync` are
 * faked; the validators are the real ones.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'

const tmuxMock = vi.hoisted(() => vi.fn())
const tmuxSyncMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/tmux-safe.mjs', async importOriginal => {
  const real = await importOriginal<typeof import('@/lib/tmux-safe.mjs')>()
  return { ...real, tmux: tmuxMock, tmuxSync: tmuxSyncMock }
})

import * as rt from '@/lib/tmux-runtime.mjs'
import { resolveExecutable } from '@/lib/tmux-safe.mjs'

const S = 'agent-1'
const EVIL = 'x"; touch /tmp/pwned; echo "'

beforeEach(() => {
  tmuxMock.mockReset()
  tmuxMock.mockResolvedValue({ stdout: '', stderr: '' })
  tmuxSyncMock.mockReset()
  tmuxSyncMock.mockReturnValue('')
})

// psmux (Windows) gets no '--': not verified there
const DASHES = process.platform === 'win32' ? [] : ['--']
const lastSyncArgs = () => tmuxSyncMock.mock.calls.at(-1)![0]
const lastSyncOpts = () => tmuxSyncMock.mock.calls.at(-1)![1]
const lastAsyncArgs = () => tmuxMock.mock.calls.at(-1)![0]

describe('sync operations keep the argv of the shell strings they replaced', () => {
  it('detectPermissionFromPane: tmux capture-pane -p -t "S" -S -200', () => {
    tmuxSyncMock.mockReturnValue('pane')
    expect(rt.capturePaneSync(S, 200, { timeout: 2000 })).toBe('pane')
    expect(lastSyncArgs()).toEqual(['capture-pane', '-p', '-t', S, '-S', '-200'])
    expect(lastSyncOpts()).toEqual({ timeout: 2000 })
  })

  it('capturePaneCompact: tmux capture-pane -p -J -t "S" -S -100', () => {
    rt.capturePaneSync(S, 100, { join: true, timeout: 2000 })
    expect(lastSyncArgs()).toEqual(['capture-pane', '-p', '-J', '-t', S, '-S', '-100'])
  })

  it('isAgentAtPermissionPrompt: tmux capture-pane -p -t "S" -S -15', () => {
    rt.capturePaneSync(S, 15, { timeout: 2000 })
    expect(lastSyncArgs()).toEqual(['capture-pane', '-p', '-t', S, '-S', '-15'])
  })

  it('capturePaneRaw: the `A 2>/dev/null || B` fallback is two argv calls', () => {
    tmuxSyncMock.mockImplementationOnce(() => { throw new Error('bad -S') }).mockReturnValueOnce('raw')
    expect(rt.capturePaneRawSync(S, 200, { timeout: 3000 })).toBe('raw')
    expect(tmuxSyncMock.mock.calls[0][0]).toEqual(['capture-pane', '-t', S, '-p', '-e', '-S', '-200'])
    expect(tmuxSyncMock.mock.calls[0][1]).toMatchObject({ timeout: 3000, stdio: ['pipe', 'pipe', 'ignore'] })
    expect(tmuxSyncMock.mock.calls[1][0]).toEqual(['capture-pane', '-t', S, '-p', '-e'])
  })

  it('capturePaneRaw does not fall back past a rejected target', () => {
    expect(() => rt.capturePaneRawSync(EVIL)).toThrow(/Invalid tmux pane target/)
    expect(tmuxSyncMock).not.toHaveBeenCalled()
  })

  it("exitCopyMode: display-message -p -t S '#{pane_in_mode}', then send-keys -t S -X cancel", () => {
    tmuxSyncMock.mockReturnValueOnce('1\n')
    rt.exitCopyModeSync(S, { timeout: 2000 })
    expect(tmuxSyncMock.mock.calls[0][0]).toEqual(['display-message', '-p', '-t', S, '#{pane_in_mode}'])
    expect(tmuxSyncMock.mock.calls[1][0]).toEqual(['send-keys', '-t', S, '-X', 'cancel'])
  })

  it("paneCurrentCommand: display-message -p -t S '#{pane_current_command}', trimmed; a bad target never runs tmux", () => {
    tmuxSyncMock.mockReturnValueOnce('zsh\n')
    expect(rt.paneCurrentCommandSync(S, { timeout: 2000 })).toBe('zsh')
    expect(tmuxSyncMock.mock.calls[0][0]).toEqual(['display-message', '-p', '-t', S, '#{pane_current_command}'])
    expect(() => rt.paneCurrentCommandSync(EVIL)).toThrow(/Invalid tmux pane target/)
    expect(tmuxSyncMock).toHaveBeenCalledTimes(1)
  })

  it('exitCopyMode does nothing more when the pane is not in a mode, and never throws', () => {
    tmuxSyncMock.mockReturnValueOnce('0\n')
    rt.exitCopyModeSync(S)
    expect(tmuxSyncMock).toHaveBeenCalledTimes(1)
    expect(() => rt.exitCopyModeSync(EVIL)).not.toThrow()
  })

  it('chat send: load-buffer -b B FILE, paste-buffer -d -r -b B -t S, delete-buffer -b B', () => {
    rt.loadBufferSync('aimaestro-123', '/tmp/aimaestro-send-123.txt', { timeout: 3000 })
    expect(lastSyncArgs()).toEqual(['load-buffer', '-b', 'aimaestro-123', '/tmp/aimaestro-send-123.txt'])
    rt.pasteBufferSync(S, 'aimaestro-123-r', { timeout: 3000 })
    expect(lastSyncArgs()).toEqual(['paste-buffer', '-d', '-r', '-b', 'aimaestro-123-r', '-t', S])
    rt.deleteBufferSync('aimaestro-123', { timeout: 1000 })
    expect(lastSyncArgs()).toEqual(['delete-buffer', '-b', 'aimaestro-123'])
    expect(lastSyncOpts()).toEqual({ timeout: 1000 })
  })

  it('chat send: send-keys -t S C-m; -N count BSpace; -l KEY', () => {
    rt.sendKeySync(S, 'C-m', { timeout: 3000 })
    expect(lastSyncArgs()).toEqual(['send-keys', '-t', S, 'C-m'])
    rt.repeatKeySync(S, 'BSpace', 42, { timeout: 3000 })
    expect(lastSyncArgs()).toEqual(['send-keys', '-t', S, '-N', '42', 'BSpace'])
    rt.sendLiteralSync(S, '1', { timeout: 3000 })
    expect(lastSyncArgs()).toEqual(['send-keys', '-t', S, '-l', ...DASHES, '1'])
  })

  it('call session: has-session / kill-session (stdio ignored) and new-session -d -s S -c DIR', () => {
    expect(rt.hasSessionSync(`${S}__call`, { timeout: 5000 })).toBe(true)
    expect(lastSyncArgs()).toEqual(['has-session', '-t', `${S}__call`])
    expect(lastSyncOpts()).toEqual({ stdio: 'ignore', timeout: 5000 })
    rt.killSessionSync(`${S}__call`, { timeout: 5000 })
    expect(lastSyncArgs()).toEqual(['kill-session', '-t', `=${S}__call`])
    expect(lastSyncOpts()).toEqual({ stdio: 'ignore', timeout: 5000 })
    rt.newSessionSync(`${S}__call`, '/work dir', { timeout: 5000 })
    expect(lastSyncArgs()).toEqual(['new-session', '-d', '-s', `${S}__call`, '-c', '/work dir'])
  })

  it('hasSession is false, without running tmux, for a name that is not a session name', () => {
    expect(rt.hasSessionSync(EVIL)).toBe(false)
    expect(tmuxSyncMock).not.toHaveBeenCalled()
    tmuxSyncMock.mockImplementation(() => { throw new Error("can't find session") })
    expect(rt.hasSessionSync(S)).toBe(false)
  })

  it('startup cleanup: list-sessions -F #{session_name}, stderr ignored', () => {
    tmuxSyncMock.mockReturnValue('a\nb__call\n')
    expect(rt.listSessionNamesSync({ timeout: 5000 })).toEqual(['a', 'b__call'])
    expect(lastSyncArgs()).toEqual(['list-sessions', '-F', '#{session_name}'])
    expect(lastSyncOpts()).toEqual({ timeout: 5000, stdio: ['pipe', 'pipe', 'ignore'] })
  })
})

describe('async operations keep the argv of the execFile calls they replaced', () => {
  it('set-option -t S mouse off / set-option -w -t S alternate-screen off, with -S socket first', async () => {
    await rt.setOptionAsync(S, 'mouse', 'off', { timeout: 2000 })
    expect(lastAsyncArgs()).toEqual(['set-option', '-t', S, 'mouse', 'off'])
    await rt.setOptionAsync(S, 'alternate-screen', 'off', { window: true, socketPath: '/tmp/sock', timeout: 2000 })
    expect(lastAsyncArgs()).toEqual(['-S', '/tmp/sock', 'set-option', '-w', '-t', S, 'alternate-screen', 'off'])
  })

  it('history: capture-pane -t S -e -p -S -5000 with the large maxBuffer', async () => {
    tmuxMock.mockResolvedValue({ stdout: 'history', stderr: '' })
    expect(await rt.captureHistoryAsync(S, 5000, { timeout: 3000, maxBuffer: 32 * 1024 * 1024 })).toBe('history')
    expect(lastAsyncArgs()).toEqual(['capture-pane', '-t', S, '-e', '-p', '-S', '-5000'])
    expect(tmuxMock.mock.calls.at(-1)![1]).toEqual({ timeout: 3000, maxBuffer: 32 * 1024 * 1024 })
  })

  it('scroll: copy-mode -e -t S, send-keys -t S -X -N n scroll-up / scroll-down', async () => {
    await rt.enterCopyModeAsync(S, { socketPath: '/s' })
    expect(lastAsyncArgs()).toEqual(['-S', '/s', 'copy-mode', '-e', '-t', S])
    await rt.scrollAsync(S, 'up', '7')
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-X', '-N', '7', 'scroll-up'])
    await rt.scrollAsync(S, 'down', 3)
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-X', '-N', '3', 'scroll-down'])
  })

  it('call session: send-keys -l TEXT, Enter, C-c, kill-session', async () => {
    await rt.sendLiteralAsync(S, 'hi $(id)', { timeout: 5000 })
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-l', ...DASHES, 'hi $(id)'])
    // text that starts with '-' stays text (a chat message like "- fix this" was read as tmux flags)
    await rt.sendLiteralAsync(S, '-t other - fix this')
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-l', ...DASHES, '-t other - fix this'])
    await rt.sendKeyAsync(S, 'Enter')
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, 'Enter'])
    await rt.killSessionAsync(S)
    expect(lastAsyncArgs()).toEqual(['kill-session', '-t', `=${S}`])
  })

  it('send-keys -l: only a trailing ";" goes as hex, because tmux eats it (F045 self-check)', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'linux' })
    try {
    await rt.sendLiteralAsync(S, 'ls;')
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-l', '--', 'ls', ';', 'send-keys', '-t', S, '-H', '3b'])
    rt.sendLiteralSync(S, 'é;;')
    expect(lastSyncArgs()).toEqual(['send-keys', '-t', S, '-l', '--', 'é', ';', 'send-keys', '-t', S, '-H', '3b', '3b'])
    rt.sendLiteralSync(S, ';')
    expect(lastSyncArgs()).toEqual(['send-keys', '-t', S, '-H', '3b'])
    // tmux types a newline given to -l; long text goes in pieces (B057)
    await rt.sendLiteralAsync(S, 'a\nb')
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-l', '--', 'a\nb'])
    const long = 'x'.repeat(79).concat('\n').repeat(100)
    await rt.sendLiteralAsync(S, long)
    const typed = tmuxMock.mock.calls.slice(-20).map(c => c[0][5])
    expect(typed.join('')).toBe(long)
    expect(Math.max(...typed.map(t => t.length))).toBe(rt.PIECE_BYTES)
    // a ";" anywhere else is safe as a literal and keeps the readable form
    await rt.sendLiteralAsync(S, 'a; b')
    expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-l', '--', 'a; b'])
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('on Windows, psmux gets a line break or a trailing ";" as hex (it types a newline given to -l as "\\n")', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      await rt.sendLiteralAsync(S, 'a\nb')
      expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-H', '61', '0a', '62'])
      await rt.sendLiteralAsync(S, 'ls;')
      expect(lastAsyncArgs()).toEqual(['send-keys', '-t', S, '-H', '6c', '73', '3b'])
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('a bad target rejects before tmux runs', async () => {
    await expect(rt.setOptionAsync(EVIL, 'mouse', 'off')).rejects.toThrow(/Invalid tmux session name/)
    await expect(rt.scrollAsync(EVIL, 'up', 1)).rejects.toThrow(/Invalid tmux pane target/)
    await expect(rt.sendLiteralAsync(EVIL, 'x')).rejects.toThrow()
    expect(tmuxMock).not.toHaveBeenCalled()
  })

  it('pasteText loads a temp file into a buffer, pastes it, and removes the file', async () => {
    let loadedFile = ''
    let loadedText = ''
    tmuxMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'load-buffer') { loadedFile = args[3]; loadedText = fs.readFileSync(loadedFile, 'utf-8') }
      return { stdout: '', stderr: '' }
    })
    await rt.pasteTextAsync(S, 'line one\nline two', { bufferName: 'aimaestro-t1' })
    expect(tmuxMock.mock.calls.map(c => c[0][0])).toEqual(['load-buffer', 'paste-buffer'])
    expect(tmuxMock.mock.calls[1][0]).toEqual(['paste-buffer', '-d', '-r', '-b', 'aimaestro-t1', '-t', S])
    expect(loadedText).toBe('line one\nline two')
    expect(fs.existsSync(loadedFile)).toBe(false)
  })

  it('a long text is pasted in pieces, whole and in order, never inside a character (B057)', async () => {
    const text = 'começar ñandú 🚀\n'.repeat(60)
    let pasted = ''
    let loaded = ''
    tmuxMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'load-buffer') loaded = fs.readFileSync(args[3], 'utf-8')
      if (args[0] === 'paste-buffer') { expect(Buffer.byteLength(loaded)).toBeLessThanOrEqual(rt.PIECE_BYTES); pasted += loaded }
      return { stdout: '', stderr: '' }
    })
    await rt.pasteTextAsync(S, text)
    expect(pasted).toBe(text)
  })

  it('pasteText deletes the buffer when the paste fails', async () => {
    tmuxMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'paste-buffer') throw new Error('no pane')
      return { stdout: '', stderr: '' }
    })
    await expect(rt.pasteTextAsync(S, 'x', { bufferName: 'aimaestro-t2' })).rejects.toThrow('no pane')
    expect(tmuxMock.mock.calls.at(-1)![0]).toEqual(['delete-buffer', '-b', 'aimaestro-t2'])
  })
})

describe('attachCommand', () => {
  it('matches the old getAttachCommand output, and the call-session read-only observer', () => {
    // "tmux", or its full path on Windows, where node-pty does not search PATH with PATHEXT (F041)
    const TMUX = resolveExecutable('tmux')
    if (process.platform !== 'win32') expect(TMUX).toBe('tmux')
    expect(rt.attachCommand(S)).toEqual({ command: TMUX, args: ['attach-session', '-t', `=${S}:`] })
    expect(rt.attachCommand(S, { socketPath: '/s' })).toEqual({ command: TMUX, args: ['-S', '/s', 'attach-session', '-t', `=${S}:`] })
    expect(rt.attachCommand(`${S}__call`, { readOnly: true })).toEqual({ command: TMUX, args: ['attach-session', '-t', `=${S}__call:`, '-r'] })
    // F156: a phone's own client never sizes the window
    expect(rt.attachCommand(S, { ignoreSize: true })).toEqual({ command: TMUX, args: ['attach-session', '-t', `=${S}:`, '-f', 'ignore-size'] })
  })

  it('gives tmux a UTF-8 locale when the server has none, so Japanese is not shown as "_"', () => {
    expect(rt.attachEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', LC_ALL: 'en_US.UTF-8' })
    expect(rt.attachEnv({ LC_ALL: 'C', LANG: 'ja_JP.UTF-8' }).LC_ALL).toBe('en_US.UTF-8')
    expect(rt.attachEnv({ LANG: 'ja_JP.utf8' })).toEqual({ LANG: 'ja_JP.utf8' })
  })

  it('refuses a name that is not a session name', () => {
    expect(() => rt.attachCommand(EVIL)).toThrow(/Invalid tmux session name/)
  })

  it('attaches with an installed tmux that matches an older running server (3.8 cannot attach to 3.5a)', () => {
    const versions: Record<string, string> = { tmux: '3.8', '/usr/local/bin/tmux': '3.8', '/usr/local/Cellar/tmux/3.5a/bin/tmux': '3.5a', '/usr/bin/tmux': '3.4' }
    const deps = (server: string) => ({ serverVersion: () => server, clientVersion: (b: string) => versions[b] || '', candidates: () => Object.keys(versions).filter(k => k !== 'tmux') })
    expect(rt.attachClient(undefined, deps('3.5a'))).toBe('/usr/local/Cellar/tmux/3.5a/bin/tmux')
    expect(rt.attachClient(undefined, deps('3.4'))).toBe('/usr/bin/tmux')
    expect(rt.attachClient(undefined, deps('3.8'))).toBe('tmux') // same version
    expect(rt.attachClient(undefined, deps('3.6a'))).toBe('tmux') // none installed: plain tmux (3.8 attaches to 3.6a)
    expect(rt.attachClient(undefined, deps(''))).toBe('tmux') // no server answer
  })

  it('asks the server on the agent\'s own socket', () => {
    tmuxSyncMock.mockReturnValue('3.8\n')
    rt.attachClient('/tmp/sock-x')
    expect(lastSyncArgs()).toEqual(['-S', '/tmp/sock-x', 'display-message', '-p', '#{version}'])
  })
})

describe('buffer names', () => {
  it('accepts the names the chat builds and refuses anything else', () => {
    expect(rt.assertBufferName('aimaestro-1790000000000-r')).toBe('aimaestro-1790000000000-r')
    expect(() => rt.assertBufferName('a b')).toThrow(/Invalid tmux buffer name/)
    expect(() => rt.loadBufferSync('$(id)', '/tmp/f')).toThrow()
    expect(tmuxSyncMock).not.toHaveBeenCalled()
  })
})
