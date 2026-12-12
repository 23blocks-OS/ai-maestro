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
 * --latest on a fake Mac: a fake Homebrew prefix whose bin/tmux links to Cellar/tmux/3.8 (or, `rolledBack`, to a kept
 * copy in ~/.aimaestro/bin); `brew upgrade` and `brew link` link Cellar/tmux/<newVer>. `offer` is what `brew outdated`
 * lists ('' = nothing newer). The server runs `server` ('' = none) with pid 4242; `newTalks` = the new client reaches it.
 */
type Opts = { offer?: string, newVer?: string, server?: string, newTalks?: boolean, marker?: string, depsOutdated?: string, upgradeExit?: number, rolledBack?: boolean }
const latest = ({ offer = '3.8a', newVer = offer || '3.8a', server = '3.8', newTalks = true, marker = '', depsOutdated = '', upgradeExit = 0, rolledBack = false }: Opts = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fakebrew-'))
  const log = path.join(root, 'log'), prefix = path.join(root, 'prefix'), home = path.join(root, 'home')
  const keep = path.join(home, '.aimaestro', 'bin')
  fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true })
  fs.mkdirSync(keep, { recursive: true })
  if (marker) fs.writeFileSync(path.join(home, '.aimaestro', 'tmux-upgrade-pending'), `${marker}\n`)
  const tmux = (dir: string, version: string, talks: boolean) => {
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
  const oldBin = tmux(path.join(prefix, 'Cellar', 'tmux', '3.8', 'bin'), '3.8', true)
  const newBin = tmux(path.join(prefix, 'Cellar', 'tmux', newVer, 'bin'), newVer, newTalks)
  if (rolledBack) { fs.copyFileSync(oldBin, path.join(keep, 'tmux-3.8')); fs.chmodSync(path.join(keep, 'tmux-3.8'), 0o755) }
  fs.symlinkSync(rolledBack ? path.join(keep, 'tmux-3.8') : oldBin, path.join(prefix, 'bin', 'tmux'))
  const bin = fakeBin({
    brew: `echo "brew $* auto=$HOMEBREW_NO_AUTO_UPDATE" >> "${log}"
case "$1" in
--prefix) echo "${prefix}" ;;
deps) printf 'libevent\\nncurses\\nutf8proc\\n' ;;
outdated) case "$2" in --verbose) [ -n "${offer}" ] && echo "tmux (3.8) < ${offer}" ;; --quiet) [ -n "${depsOutdated}" ] && echo "${depsOutdated}" ;; esac ;;
upgrade) ln -sfn "${newBin}" "${prefix}/bin/tmux"; exit ${upgradeExit} ;;
link) ln -sfn "${newBin}" "${prefix}/bin/tmux" ;;
esac
exit 0`,
  })
  const r = spawnSync('bash', ['scripts/install-tmux.sh', '--latest'], {
    encoding: 'utf8', env: { ...process.env, TMUX_OS: 'Darwin', HOME: home, PATH: `${prefix}/bin:${bin}:${process.env.PATH}` },
  })
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
  const markerFile = path.join(home, '.aimaestro', 'tmux-upgrade-pending')
  return {
    status: r.status, out: r.stdout + r.stderr, calls,
    upgraded: calls.includes('brew upgrade tmux'),
    linkedTo: fs.realpathSync(path.join(prefix, 'bin', 'tmux')),
    marker: fs.existsSync(markerFile) ? fs.readFileSync(markerFile, 'utf8').trim() : null,
  }
}

describe('install-tmux.sh --latest', () => {
  it('upgrades within the server major.minor after one brew update, without auto-update on the upgrade', () => {
    const r = latest()
    expect(r.status).toBe(0)
    expect(r.linkedTo).toMatch(/Cellar\/tmux\/3\.8a\//)
    expect(r.calls.indexOf('brew update')).toBeGreaterThan(-1)
    expect(r.calls.indexOf('brew update')).toBeLessThan(r.calls.indexOf('brew outdated'))
    expect(r.calls).toMatch(/brew upgrade tmux auto=1/)
    expect(r.calls).not.toMatch(/^tmux /m)
  })
  it('upgrades to a new major.minor when no tmux server is running', () => {
    expect(latest({ offer: '3.9', server: '' }).upgraded).toBe(true)
  })
  it('waits for a tmux restart when the new release changes major.minor', () => {
    const r = latest({ offer: '3.9' })
    expect(r.upgraded).toBe(false)
    expect(r.status).toBe(0)
    expect(r.out).toMatch(/waits/)
  })
  it('waits when a tmux dependency is outdated, so the rollback copy keeps its libraries', () => {
    const r = latest({ depsOutdated: 'libevent' })
    expect(r.upgraded).toBe(false)
    expect(r.out).toMatch(/dependencies/)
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
    expect(r.marker).toBe('3.8 4242')
    expect(r.out).toMatch(/tmux is 3\.8 again/)
    expect(r.calls).not.toMatch(/kill/)
  })
  it('still checks and rolls back when brew upgrade fails after relinking', () => {
    const r = latest({ newTalks: false, upgradeExit: 1 })
    expect(r.linkedTo).toMatch(/\.aimaestro\/bin\/tmux-3\.8$/)
    expect(r.marker).toBe('3.8 4242')
  })
  it('does not retry while the marker names the running server', () => {
    const r = latest({ marker: '3.8 4242', rolledBack: true, offer: '' })
    expect(r.upgraded).toBe(false)
    expect(r.calls).not.toMatch(/brew (link|update)/)
    expect(r.linkedTo).toMatch(/\.aimaestro\/bin\/tmux-3\.8$/)
  })
  it('links Homebrew tmux again and clears the marker once the protected server is gone', () => {
    for (const r of [latest({ marker: '3.8 999', rolledBack: true, offer: '' }), latest({ marker: '3.8 999', rolledBack: true, offer: '', server: '' })]) {
      expect(r.calls).toMatch(/brew link --overwrite tmux/)
      expect(r.linkedTo).toMatch(/Cellar\/tmux\/3\.8a\//)
      expect(r.marker).toBeNull()
      expect(r.status).toBe(0)
    }
  })
  it('only reports on Linux', () => {
    const r = run(fakeBin({ tmux: 'echo "tmux 3.3a"', brew: 'echo called >&2; exit 9' }), ['--latest'], { TMUX_OS: 'Linux' })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/3\.3a/)
    expect(r.stderr).not.toMatch(/called/)
  })
})
