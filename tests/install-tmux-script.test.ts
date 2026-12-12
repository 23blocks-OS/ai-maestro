// scripts/install-tmux.sh: which tmux versions need an update, and --latest's Homebrew decision.
// Fake tmux, brew and curl on PATH: nothing is installed and no real tmux server is reached.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const fakeBin = (files: Record<string, string>) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'faketmux-'))
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return bin
}
const run = (bin: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync('bash', ['scripts/install-tmux.sh', ...args], { encoding: 'utf8', env: { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}` } })

const check = (version: string) => run(fakeBin({ tmux: `echo "tmux ${version}"` }), ['--check']).status

describe('install-tmux.sh --check', () => {
  it('older than 3.8 needs an update; 3.8, 3.10 and a development build do not', () => {
    for (const v of ['3.4', '3.5a', '3.6a']) expect(check(v), v).toBe(1)
    for (const v of ['3.8', '3.8a', '3.10', 'next-3.9']) expect(check(v), v).toBe(0)
  })
})

/** --latest on a fake Mac: installed 3.8, Homebrew offers `offer`, the server runs `server` ('' = none), protocols per tag */
const latest = ({ offer = '3.8a', server = '3.8', protocols = { '3.8': 8, '3.8a': 8 } as Record<string, number>, answers = true } = {}) => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fakebrew-')), 'log')
  const proto = Object.entries(protocols).map(([t, n]) => `*/${t}/tmux-protocol.h) echo "#define PROTOCOL_VERSION ${n}" ;;`).join('\n')
  const bin = fakeBin({
    tmux: `case "$1" in
-V) echo "tmux 3.8" ;;
display-message) [ -n "${server}" ] && echo "${server}" || exit 1 ;;
list-sessions) [ "${answers}" = true ] && echo "main: 1 windows" || exit 1 ;;
*) echo "tmux $*" >> "${log}"; exit 1 ;;
esac`,
    brew: `echo "brew $*" >> "${log}"
case "$1" in list) exit 0 ;; outdated) [ -n "${offer}" ] && echo "tmux (3.8) < ${offer}" ;; esac
exit 0`,
    curl: `for a; do url="$a"; done
case "$url" in
${proto}
*) exit 22 ;;
esac`,
  })
  const r = run(bin, ['--latest'], { TMUX_OS: 'Darwin' })
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
  return { status: r.status, out: r.stdout + r.stderr, upgraded: calls.includes('brew upgrade tmux'), calls }
}

describe('install-tmux.sh --latest', () => {
  it('upgrades when the running server speaks the same protocol, and checks it still answers', () => {
    const r = latest()
    expect(r.upgraded).toBe(true)
    expect(r.status).toBe(0)
  })
  it('upgrades when no tmux server is running', () => {
    expect(latest({ server: '', protocols: {} }).upgraded).toBe(true)
  })
  it('waits when the protocol differs or cannot be read, and never runs a tmux command beyond reading', () => {
    for (const r of [latest({ protocols: { '3.8': 8, '3.8a': 9 } }), latest({ protocols: {} })]) {
      expect(r.upgraded).toBe(false)
      expect(r.status).toBe(0)
      expect(r.out).toMatch(/waits/)
      expect(r.calls).not.toMatch(/^tmux /m)
    }
  })
  it('does nothing when Homebrew has nothing newer', () => {
    const r = latest({ offer: '' })
    expect(r.upgraded).toBe(false)
    expect(r.out).toMatch(/newest/)
  })
  it('warns loudly, and touches nothing, when the server stops answering after the upgrade', () => {
    const r = latest({ answers: false })
    expect(r.upgraded).toBe(true)
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/WARNING/)
    expect(r.calls).not.toMatch(/kill/)
  })
  it('only reports on Linux', () => {
    const r = run(fakeBin({ tmux: 'echo "tmux 3.3a"', brew: 'echo called >&2; exit 9' }), ['--latest'], { TMUX_OS: 'Linux' })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/3\.3a/)
    expect(r.stderr).not.toMatch(/called/)
  })
})
