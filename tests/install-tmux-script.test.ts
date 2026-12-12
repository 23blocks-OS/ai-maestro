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
 * --latest on a fake Mac. A fake Homebrew prefix: Cellar/tmux/3.8 and Cellar/tmux/<newVer>, opt/tmux and bin/tmux on
 * 3.8 (`rolledBack`: bin/tmux on a kept copy in ~/.aimaestro/bin, opt/tmux on <newVer>; `optLink`: bin/tmux on
 * opt/tmux/bin/tmux, as an earlier version of this script left it). The fake `brew upgrade` acts like Homebrew's:
 * it unlinks bin/tmux only when its link (read one step, as Homebrew does) points into a Cellar keg, pours (opt/tmux -> new keg; `dropLink`: fails here and
 * exits 1), then links bin/tmux only when it is absent or already the new keg's, and otherwise exits 1 with a conflict.
 * It logs what `tmux -V` answers in between. `brew link` does nothing. The server runs `server` ('' = none) with pid
 * 4242; `newTalks` = the new client reaches it. `socket`: a socket whose probe answers `socket` ('stale' or 'live').
 * `brokenCopy`: copies in ~/.aimaestro/bin do not run. PATH holds no real tmux (a stub logs any fall-through).
 */
type Opts = { offer?: string, newVer?: string, server?: string, newTalks?: boolean, marker?: string, depsOutdated?: string, rolledBack?: boolean, optLink?: boolean, dropLink?: boolean, socket?: '' | 'stale' | 'live', brokenCopy?: boolean }
const latest = ({ offer = '3.8a', newVer = offer || '3.8a', server = '3.8', newTalks = true, marker = '', depsOutdated = '', rolledBack = false, optLink = false, dropLink = false, socket = '', brokenCopy = false }: Opts = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fakebrew-')))
  const log = path.join(root, 'log'), prefix = path.join(root, 'prefix'), home = path.join(root, 'home'), tmpdir = path.join(root, 'tmuxtmp')
  const keep = path.join(home, '.aimaestro', 'bin')
  for (const d of [path.join(prefix, 'bin'), path.join(prefix, 'opt'), keep, tmpdir]) fs.mkdirSync(d, { recursive: true })
  if (socket) {
    const dir = path.join(tmpdir, `tmux-${process.getuid!()}`)
    fs.mkdirSync(dir)
    spawnSync('python3', ['-c', 'import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])', path.join(dir, 'default')])
  }
  if (marker) fs.writeFileSync(path.join(home, '.aimaestro', 'tmux-upgrade-pending'), `${marker}\n`)
  const keg = (version: string, talks: boolean) => {
    const dir = path.join(prefix, 'Cellar', 'tmux', version, 'bin')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'tmux'), `#!/bin/sh
case "$0" in */.aimaestro/bin/*) [ ${brokenCopy} = true ] && exit 126 ;; esac
case "$1" in
-V) echo "tmux ${version}" ;;
-S) [ "${socket}" = live ] && echo "protocol version mismatch" || echo "no server running on $2"; exit 1 ;;
display-message) [ -n "${server}" ] && [ ${talks} = true ] || exit 1; case "$3" in *pid*) echo 4242 ;; *) echo "${server}" ;; esac ;;
list-sessions) [ -n "${server}" ] && [ ${talks} = true ] && echo "main: 1 windows" || exit 1 ;;
*) echo "tmux $*" >> "${log}"; exit 1 ;;
esac
`, { mode: 0o755 })
    return path.join(prefix, 'Cellar', 'tmux', version)
  }
  const oldKeg = keg('3.8', true), newKeg = keg(newVer, newTalks)
  const binTmux = path.join(prefix, 'bin', 'tmux')
  if (rolledBack) fs.copyFileSync(path.join(oldKeg, 'bin', 'tmux'), path.join(keep, 'tmux-3.8'))
  fs.symlinkSync(rolledBack ? newKeg : oldKeg, path.join(prefix, 'opt', 'tmux'))
  fs.symlinkSync(rolledBack ? path.join(keep, 'tmux-3.8') : optLink ? path.join(prefix, 'opt', 'tmux', 'bin', 'tmux') : '../Cellar/tmux/3.8/bin/tmux', binTmux)
  const bin = fakeBin({
    brew: `echo "brew $* auto=$HOMEBREW_NO_AUTO_UPDATE" >> "${log}"
case "$1" in
--prefix) echo "${prefix}" ;;
deps) printf 'libevent\\nncurses\\nutf8proc\\n' ;;
outdated) case "$2" in --verbose) [ -n "${offer}" ] && echo "tmux (3.8) < ${offer}" ;; --quiet) [ -n "${depsOutdated}" ] && echo "${depsOutdated}" ;; esac ;;
upgrade)
  # Homebrew resolves a link one step, lexically (dirname + readlink), not through further links
  lex() { l=$(readlink "${binTmux}" 2>/dev/null) || return 0; case "$l" in ../*) echo "${prefix}/\${l#../}" ;; *) echo "$l" ;; esac; }
  case "$(lex)" in "${prefix}/Cellar/"*) rm -f "${binTmux}" ;; esac
  echo "during upgrade: $(tmux -V 2>&1)" >> "${log}"
  [ ${dropLink} = true ] && exit 1
  ln -sfn "${newKeg}" "${prefix}/opt/tmux"
  if [ ! -e "${binTmux}" ] && [ ! -L "${binTmux}" ]; then ln -s "../Cellar/tmux/${newVer}/bin/tmux" "${binTmux}"
  elif [ "$(lex)" != "${newKeg}/bin/tmux" ]; then echo "Error: Could not symlink bin/tmux: Target ${binTmux} already exists." >&2; exit 1; fi ;;
esac
exit 0`,
    tmux: `echo "fallback tmux $*" >> "${log}"; exit 1`, // only reached when bin/tmux is missing
  })
  const r = spawnSync('bash', ['scripts/install-tmux.sh', '--latest'], {
    encoding: 'utf8', env: { ...process.env, TMUX_OS: 'Darwin', HOME: home, TMUX_TMPDIR: tmpdir, PATH: `${prefix}/bin:${bin}:/usr/bin:/bin` },
  })
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
  const markerFile = path.join(home, '.aimaestro', 'tmux-upgrade-pending')
  return {
    status: r.status, out: r.stdout + r.stderr, calls,
    upgraded: calls.includes('brew upgrade tmux'),
    linkedTo: fs.existsSync(binTmux) ? fs.realpathSync(binTmux) : 'missing',
    readlink: fs.lstatSync(binTmux, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(binTmux) : '',
    marker: fs.existsSync(markerFile) ? fs.readFileSync(markerFile, 'utf8').trim() : null,
    leftovers: fs.readdirSync(path.join(prefix, 'bin')).filter(f => f !== 'tmux'),
  }
}
const NEW = /Cellar\/tmux\/3\.8a\/bin\/tmux$/, COPY = /\.aimaestro\/bin\/tmux-3\.8$/, OLD = /Cellar\/tmux\/3\.8\/bin\/tmux$/

describe('install-tmux.sh --latest', () => {
  it('live server: PATH stays on a copy during the upgrade, then moves to the new keg once it reaches the same server', () => {
    const r = latest()
    expect(r.status).toBe(0)
    expect(r.calls).toMatch(/during upgrade: tmux 3\.8$/m) // never missing, never the untested client
    expect(r.linkedTo).toMatch(NEW)
    expect(r.readlink).not.toMatch(/\/opt\//)
    expect(r.out).toMatch(/tmux now: 3\.8a/)
    expect(r.leftovers).toEqual([])
    expect(r.calls.indexOf('brew update')).toBeGreaterThan(-1)
    expect(r.calls.indexOf('brew update')).toBeLessThan(r.calls.indexOf('brew outdated'))
    expect(r.calls).toMatch(/brew upgrade tmux auto=1/)
    expect(r.calls).not.toMatch(/^tmux |fallback|brew (link|unlink)/m)
  })
  it('live server: when the new client cannot reach it, PATH stays on the copy and the marker holds the server', () => {
    const r = latest({ newTalks: false })
    expect(r.status).toBe(1)
    expect(r.linkedTo).toMatch(COPY)
    expect(r.marker).toBe('3.8 4242')
    expect(r.out).toMatch(/lands on an\s+update where no tmux server runs/)
    expect(r.calls).not.toMatch(/kill|fallback/)
  })
  it('live server: waits, changing nothing, when the copy does not run', () => {
    const r = latest({ brokenCopy: true })
    expect(r.upgraded).toBe(false)
    expect(r.linkedTo).toMatch(OLD)
    expect(r.out).toMatch(/working copy/)
  })
  it('live server: a failed install leaves tmux on the old version, never missing', () => {
    const r = latest({ dropLink: true })
    expect(r.linkedTo).toMatch(OLD)
    expect(r.out).toMatch(/stays 3\.8/)
    expect(r.calls).not.toMatch(/fallback/)
  })
  it('no server: upgrades to a new major.minor and says what changed', () => {
    const r = latest({ offer: '3.9', server: '' })
    expect(r.linkedTo).toMatch(/Cellar\/tmux\/3\.9\/bin\/tmux$/)
    expect(r.out).toMatch(/tmux now: 3\.9/)
  })
  it('no server: a bin/tmux on opt/ (conflict, brew exits 1) does not abort; bin/tmux moves to the real keg path', () => {
    const r = latest({ server: '', optLink: true })
    expect(r.status).toBe(0)
    expect(r.out).toMatch(/already exists/)
    expect(r.linkedTo).toMatch(NEW)
    expect(r.readlink).not.toMatch(/\/opt\//)
  })
  it('no server: when the install fails after the unlink, tmux is put back', () => {
    const r = latest({ server: '', dropLink: true })
    expect(r.linkedTo).toMatch(OLD)
    expect(r.status).toBe(0)
    expect(r.out).not.toMatch(/tmux now/)
  })
  it('waits for a tmux restart when the new release changes major.minor', () => {
    const r = latest({ offer: '3.9' })
    expect(r.upgraded).toBe(false)
    expect(r.out).toMatch(/waits/)
  })
  it('a socket whose server answers anything (protocol mismatch) means wait; a stale one does not block', () => {
    const live = latest({ server: '', socket: 'live' })
    expect(live.upgraded).toBe(false)
    expect(live.out).toMatch(/does not answer this tmux client/)
    const stale = latest({ server: '', socket: 'stale' })
    expect(stale.upgraded).toBe(true)
  })
  it('waits when a tmux dependency is outdated', () => {
    const r = latest({ depsOutdated: 'libevent' })
    expect(r.upgraded).toBe(false)
    expect(r.out).toMatch(/dependencies/)
  })
  it('does nothing when Homebrew has nothing newer', () => {
    const r = latest({ offer: '' })
    expect(r.upgraded).toBe(false)
    expect(r.out).toMatch(/newest/)
  })
  it('does not retry while the marker names the running server', () => {
    const r = latest({ marker: '3.8 4242', rolledBack: true, offer: '' })
    expect(r.calls).not.toMatch(/brew (link|update|upgrade)/)
    expect(r.linkedTo).toMatch(COPY)
  })
  it('ends a rollback once the protected server is gone: bin/tmux on the real keg path, no brew link', () => {
    for (const r of [latest({ marker: '3.8 999', rolledBack: true, offer: '' }), latest({ marker: '3.8 999', rolledBack: true, offer: '', server: '' })]) {
      expect(r.calls).not.toMatch(/brew (link|unlink)/)
      expect(r.linkedTo).toMatch(NEW)
      expect(r.readlink).not.toMatch(/\/opt\//)
      expect(r.marker).toBeNull()
      expect(r.status).toBe(0)
    }
  })
  it('keeps the copy and records the new server when the new keg cannot reach it either', () => {
    const r = latest({ marker: '3.8 999', rolledBack: true, offer: '', newTalks: false })
    expect(r.linkedTo).toMatch(COPY)
    expect(r.marker).toBe('3.8 4242')
  })
  it('a kept copy that no longer runs: bin/tmux goes back to that version\'s Cellar keg', () => {
    const r = latest({ marker: '3.8 4242', rolledBack: true, offer: '', brokenCopy: true })
    expect(r.linkedTo).toMatch(OLD)
    expect(r.out).toMatch(/does not run/)
  })
  it('only reports on Linux', () => {
    const r = run(fakeBin({ tmux: 'echo "tmux 3.3a"', brew: 'echo called >&2; exit 9' }), ['--latest'], { TMUX_OS: 'Linux' })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/3\.3a/)
    expect(r.stderr).not.toMatch(/called/)
  })
})
