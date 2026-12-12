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

/**
 * --latest on a fake Mac: a fake Homebrew prefix whose bin/tmux links to Cellar/tmux/3.8; `brew upgrade` relinks it to
 * Cellar/tmux/<offer>. The server runs `server` ('' = none, pid 4242); `newTalks` = the new client reaches it.
 */
const latest = ({ offer = '3.8a', server = '3.8', protocols = { '3.8': 8, '3.8a': 8 } as Record<string, number>, newTalks = true, marker = '' } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebrew-'))
  const log = path.join(root, 'log'), prefix = path.join(root, 'prefix'), home = path.join(root, 'home')
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true })
  if (marker) { fs.mkdirSync(path.join(home, '.aimaestro'), { recursive: true }); fs.writeFileSync(path.join(home, '.aimaestro', 'tmux-upgrade-pending'), `${marker}\n`) }
  const tmux = (version: string, talks: boolean) => {
    const dir = path.join(prefix, 'Cellar', 'tmux', version, 'bin')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tmux'), `#!/bin/sh
case "$1" in
-V) echo "tmux ${version}" ;;
display-message) [ -n "${server}" ] && [ ${talks} = true ] || exit 1; case "$3" in *pid*) echo 4242 ;; *) echo "${server}" ;; esac ;;
list-sessions) [ -n "${server}" ] && [ ${talks} = true ] && echo "main: 1 windows" || exit 1 ;;
*) echo "tmux $*" >> "${log}"; exit 1 ;;
esac
`, { mode: 0o755 })
    return path.join(dir, 'tmux')
  }
  fs.symlinkSync(tmux('3.8', true), path.join(prefix, 'bin', 'tmux'))
  const newBin = offer ? tmux(offer, newTalks) : ''
  const proto = Object.entries(protocols).map(([t, n]) => `*/${t}/tmux-protocol.h) echo "#define PROTOCOL_VERSION ${n}" ;;`).join('\n')
  const bin = fakeBin({
    brew: `echo "brew $*" >> "${log}"
case "$1" in
--prefix) echo "${prefix}" ;;
outdated) [ -n "${offer}" ] && echo "tmux (3.8) < ${offer}" ;;
upgrade) ln -sfn "${newBin}" "${prefix}/bin/tmux" ;;
esac
exit 0`,
    curl: `for a; do url="$a"; done
case "$url" in
${proto}
*) exit 22 ;;
esac`,
  })
  const r = spawnSync('bash', ['scripts/install-tmux.sh', '--latest'], {
    encoding: 'utf8', env: { ...process.env, TMUX_OS: 'Darwin', HOME: home, PATH: `${prefix}/bin:${bin}:${process.env.PATH}` },
  })
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
  const markerFile = path.join(home, '.aimaestro', 'tmux-upgrade-pending')
  return {
    status: r.status, out: r.stdout + r.stderr, upgraded: calls.includes('brew upgrade tmux'), calls,
    linkedTo: fs.realpathSync(path.join(prefix, 'bin', 'tmux')),
    marker: fs.existsSync(markerFile) ? fs.readFileSync(markerFile, 'utf8').trim() : null,
  }
}

describe('install-tmux.sh --latest', () => {
  it('upgrades when the running server speaks the same protocol and the new client reaches the same server', () => {
    const r = latest()
    expect(r.upgraded).toBe(true)
    expect(r.status).toBe(0)
    expect(r.linkedTo).toMatch(/Cellar\/tmux\/3\.8a\//)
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
  it('puts the old tmux back and writes the marker when the new client cannot reach the server', () => {
    const r = latest({ newTalks: false })
    expect(r.upgraded).toBe(true)
    expect(r.status).toBe(1)
    expect(r.linkedTo).toMatch(/\.aimaestro\/bin\/tmux-3\.8$/)
    expect(r.marker).toBe('3.8')
    expect(r.out).toMatch(/tmux is 3\.8 again/)
    expect(r.calls).not.toMatch(/kill/)
  })
  it('does not retry while the marker names the running server version; retries once the server changed', () => {
    const r = latest({ marker: '3.8' })
    expect(r.upgraded).toBe(false)
    expect(r.out).toMatch(/waits/)
    const s = latest({ marker: '3.6a' })
    expect(s.upgraded).toBe(true)
    expect(s.marker).toBeNull()
  })
  it('only reports on Linux', () => {
    const r = run(fakeBin({ tmux: 'echo "tmux 3.3a"', brew: 'echo called >&2; exit 9' }), ['--latest'], { TMUX_OS: 'Linux' })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/3\.3a/)
    expect(r.stderr).not.toMatch(/called/)
  })
})
