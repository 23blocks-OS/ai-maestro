// scripts/install-tmux.sh: which tmux versions need an update, and --latest's Homebrew decision.
// Fake tmux, brew and curl on PATH: nothing is installed and no real tmux server is reached.
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import crypto from 'crypto'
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
  it('a server older than the client (3.6a server, 3.8 client) upgrades to 3.8a: the by-path test is the gate', () => {
    const r = latest({ server: '3.6a' })
    expect(r.status).toBe(0)
    expect(r.linkedTo).toMatch(NEW)
    expect(r.out).toMatch(/tmux now: 3\.8a/)
  })
  it('waits when the new release changes the installed client\'s major.minor (3.8 -> 3.9), whatever the server runs', () => {
    for (const server of ['3.8', '3.6a']) {
      const r = latest({ offer: '3.9', server })
      expect(r.upgraded).toBe(false)
      expect(r.out).toMatch(/installed 3\.8/)
    }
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
})

/**
 * --latest on fake Linux: the pin (a temp Dockerfile) names <pin> with the sha256 of a fake release tarball whose
 * configure records the prefix; a fake `make install` puts a fake tmux <pin> there. The tmux on PATH is <old> at
 * TMUX_LINK (a program file, as the old installer left /usr/local/bin/tmux), or, `elsewhere`, a /bin-like folder
 * first on PATH. The server runs `server` ('' = none, pid 4242); `newTalks` = the new client reaches it.
 * `readOnly`: the plain user cannot write the install folders. sudo fails, or, `sudoWorks`, runs the command with the
 * folders writable (as root would). `noDeps`: the build tools are missing; a fake apt-get logs its call.
 */
type LinuxOpts = { pin?: string, old?: string, server?: string, newTalks?: boolean, badSha?: boolean, elsewhere?: boolean, readOnly?: boolean, sudoWorks?: boolean, noDeps?: boolean }
const linux = ({ pin = '3.8a', old = '3.8', server = '3.4', newTalks = true, badSha = false, elsewhere = false, readOnly = false, sudoWorks = false, noDeps = false }: LinuxOpts = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fakelinux-')))
  const log = path.join(root, 'log'), home = path.join(root, 'home'), linkDir = path.join(root, 'usr-local-bin')
  const prefix = path.join(root, 'lib', 'aimaestro-tmux'), other = path.join(root, 'bin')
  for (const d of [home, linkDir, other, path.join(root, 'src', `tmux-${pin}`), path.join(root, 'tmuxtmp')]) fs.mkdirSync(d, { recursive: true })
  const fakeTmux = (file: string, version: string, talks: boolean) => fs.writeFileSync(file, `#!/bin/sh
case "$1" in
-V) echo "tmux ${version}" ;;
display-message) [ -n "${server}" ] && [ ${talks} = true ] || exit 1; case "$3" in *pid*) echo 4242 ;; *) echo "${server}" ;; esac ;;
list-sessions) [ -n "${server}" ] && [ ${talks} = true ] && echo "main: 1 windows" || exit 1 ;;
*) echo "tmux $*" >> "${log}"; exit 1 ;;
esac
`, { mode: 0o755 })
  fakeTmux(path.join(elsewhere ? other : linkDir, 'tmux'), old, true)
  const newTmux = path.join(root, 'new-tmux'); fakeTmux(newTmux, pin, newTalks)
  fs.writeFileSync(path.join(root, 'src', `tmux-${pin}`, 'configure'), '#!/bin/sh\necho "${1#--prefix=}" > .prefix\n', { mode: 0o755 })
  const tarball = path.join(root, 'tmux.tar.gz')
  spawnSync('tar', ['-czf', tarball, '-C', path.join(root, 'src'), `tmux-${pin}`])
  const sha = badSha ? '0'.repeat(64) : crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex')
  const dockerfile = path.join(root, 'Dockerfile')
  fs.writeFileSync(dockerfile, `FROM debian AS tmux\nARG TMUX_VERSION=${pin}\nARG TMUX_SHA256=${sha}\n`)
  const libDir = path.dirname(prefix)
  fs.mkdirSync(libDir, { recursive: true })
  const lock = () => { for (const d of [linkDir, libDir]) fs.chmodSync(d, 0o555) }
  if (readOnly) lock()
  const bin = fakeBin({
    curl: `echo "curl $*" >> "${log}"; while [ $# -gt 0 ]; do [ "$1" = -o ] && cp "${tarball}" "$2"; shift; done`,
    make: `[ "$1" = install ] && { p=$(cat .prefix); mkdir -p "$p/bin" && cp "${newTmux}" "$p/bin/tmux" || exit 1; }; exit 0`,
    cc: 'exit 0', bison: 'exit 0', 'pkg-config': noDeps ? 'exit 1' : 'exit 0',
    'apt-get': `echo "apt-get $* frontend=$DEBIAN_FRONTEND" >> "${log}"`,
    sudo: sudoWorks
      ? `echo "sudo $*" >> "${log}"; [ "$1" = -n ] && shift; chmod 755 "${linkDir}" "${libDir}"; "$@"; rc=$?; ${readOnly ? `chmod 555 "${linkDir}" "${libDir}";` : ''} exit $rc`
      : `echo "sudo $*" >> "${log}"; exit 1`,
  })
  const r = spawnSync('bash', ['scripts/install-tmux.sh', '--latest'], {
    encoding: 'utf8',
    env: { ...process.env, TMUX_OS: 'Linux', HOME: home, TMUX_TMPDIR: path.join(root, 'tmuxtmp'), TMUX_DOCKERFILE: dockerfile,
      TMUX_LINK: path.join(linkDir, 'tmux'), TMUX_PREFIX: prefix, PATH: `${elsewhere ? `${other}:` : ''}${linkDir}:${bin}:/usr/bin:/bin` },
  })
  for (const d of [linkDir, libDir]) fs.chmodSync(d, 0o755)
  const link = path.join(linkDir, 'tmux'), markerFile = path.join(home, '.aimaestro', 'tmux-upgrade-pending')
  return {
    status: r.status, out: r.stdout + r.stderr, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '',
    linkedTo: fs.existsSync(link) ? fs.realpathSync(link) : 'missing', prefix,
    kept: fs.existsSync(path.join(home, '.aimaestro', 'bin', `tmux-${old}`)),
    marker: fs.existsSync(markerFile) ? fs.readFileSync(markerFile, 'utf8').trim() : null,
  }
}

describe('install-tmux.sh --latest on Linux', () => {
  it('builds the pinned release into a versioned prefix, tests it against an older server, then swaps PATH', () => {
    const r = linux()
    expect(r.status).toBe(0)
    expect(r.linkedTo).toBe(path.join(r.prefix, '3.8a', 'bin', 'tmux'))
    expect(r.kept).toBe(true) // the old program file stays for attachClient
    expect(r.out).toMatch(/tmux now: 3\.8a/)
    expect(r.out).not.toMatch(/tmux tmux/)
    expect(r.calls).toMatch(/releases\/download\/3\.8a\/tmux-3\.8a\.tar\.gz/)
    expect(r.calls).not.toMatch(/sudo|^tmux /m)
  })
  it('installs nothing when the download does not match the pinned sha256', () => {
    const r = linux({ badSha: true })
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/sha256/)
    expect(fs.existsSync(path.join(r.prefix, '3.8a'))).toBe(false)
    expect(r.linkedTo).toMatch(/usr-local-bin\/tmux$/)
  })
  it('leaves PATH as it is and writes the marker when the new client cannot reach the running server', () => {
    const r = linux({ newTalks: false })
    expect(r.status).toBe(1)
    expect(r.linkedTo).toMatch(/usr-local-bin\/tmux$/)
    expect(r.marker).toBe('3.4 4242')
  })
  it('does nothing when tmux is already at the pin', () => {
    const r = linux({ old: '3.8a' })
    expect(r.status).toBe(0)
    expect(r.calls).not.toMatch(/curl/)
    expect(r.out).toMatch(/^tmux 3\.8a is at least the pinned release/m)
  })
  it('says so when another tmux comes first on PATH (a /bin/tmux before /usr/local/bin)', () => {
    const r = linux({ elsewhere: true })
    expect(r.linkedTo).toBe(path.join(r.prefix, '3.8a', 'bin', 'tmux'))
    expect(r.out).toMatch(/Note: tmux on PATH is .*\/bin\/tmux/)
  })
  it('waits without sudo when the install folders are not writable', () => {
    const r = linux({ readOnly: true })
    expect(r.status).toBe(0)
    expect(r.out).toMatch(/needs sudo/)
    expect(r.calls).not.toMatch(/curl/)
  })
  it('read-only folders with passwordless sudo: mkdir, make install and the swap go through sudo', () => {
    const r = linux({ readOnly: true, sudoWorks: true })
    expect(r.status).toBe(0)
    expect(r.linkedTo).toBe(path.join(r.prefix, '3.8a', 'bin', 'tmux'))
    expect(r.kept).toBe(true)
    for (const c of [/^sudo mkdir -p /m, /^sudo make install/m, /^sudo ln -sfn /m, /^sudo mv -f /m]) expect(r.calls).toMatch(c)
  })
  it('missing build tools: apt-get runs through sudo -n, non-interactive, even when the folders are writable', () => {
    const r = linux({ noDeps: true, sudoWorks: true })
    expect(r.calls).toMatch(/^sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install/m)
    expect(r.calls).toMatch(/^apt-get install .* frontend=noninteractive$/m)
    expect(r.linkedTo).toBe(path.join(r.prefix, '3.8a', 'bin', 'tmux'))
  })
  it('missing build tools without sudo: says so and skips, without aborting', () => {
    const r = linux({ noDeps: true })
    expect(r.status).toBe(0)
    expect(r.out).toMatch(/could not install the build tools/)
    expect(r.calls).not.toMatch(/curl/)
    expect(r.linkedTo).toMatch(/usr-local-bin\/tmux$/)
  })
  it('waits when the pin changes the installed major.minor (3.8 -> 3.9) while a server runs', () => {
    const r = linux({ pin: '3.9' })
    expect(r.status).toBe(0)
    expect(r.out).toMatch(/waits.*installed 3\.8/)
    expect(r.calls).not.toMatch(/curl/)
  })
  it('no server running: builds and swaps, also across a major.minor', () => {
    const r = linux({ pin: '3.9', server: '' })
    expect(r.status).toBe(0)
    expect(r.linkedTo).toBe(path.join(r.prefix, '3.9', 'bin', 'tmux'))
    expect(r.out).toMatch(/tmux now: 3\.9/)
  })
})
