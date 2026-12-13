/**
 * No test may reach the user's real tmux server (his agents live there; a stray kill-session or
 * kill-server ends them). Every tmux the test process or its children run goes to a private server.
 *
 * - TMUX_TMPDIR points at a private folder that EXISTS. tmux falls back to /tmp, the real server,
 *   only when that folder is missing (tmux 3.6+), so every child env is checked and its folder made.
 * - TMUX (set when the suite runs inside tmux) names the real server's socket and wins over
 *   TMUX_TMPDIR, so it is replaced by the private socket.
 * - Any spawn whose arguments name the real socket folder (`-S /tmp/tmux-501/default`) throws.
 *
 * child_process is patched in place (syncBuiltinESMExports), so lib code that imported execFile
 * gets the guarded one. Windows (psmux) has no TMUX_TMPDIR; its tests use private -L servers.
 */
import cp from 'child_process'
import fs from 'fs'
import path from 'path'
import { promisify } from 'util'
import { syncBuiltinESMExports } from 'module'
import { afterAll } from 'vitest'

const real = (p: string) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }

const uid = process.getuid?.() ?? 0
const MARK = Symbol.for('aimaestro.tmuxGuardDir')
const guarded = (cp as any)[MARK] as string | undefined

if (process.platform !== 'win32' && guarded) {
  // A later test file in the same worker: the guard is already installed; make sure its folder still exists
  fs.mkdirSync(path.join(guarded, `tmux-${uid}`), { recursive: true, mode: 0o700 })
} else if (process.platform !== 'win32') {
  const realSockDir = path.join(real(process.env.TMUX_TMPDIR || '/tmp'), `tmux-${uid}`)
  const realTmux = process.env.TMUX
  const dir = fs.mkdtempSync('/tmp/aim-tmux-') // short: a socket path over ~104 bytes fails on macOS
  // Each test file makes one; the folder outlives the file (see afterAll), so old ones are swept here
  for (const f of fs.readdirSync('/tmp')) {
    const p = path.join('/tmp', f)
    try { if (f.startsWith('aim-tmux-') && Date.now() - fs.statSync(p).mtimeMs > 86_400_000) fs.rmSync(p, { recursive: true, force: true }) } catch { /* another run's */ }
  }
  const privateSocket = path.join(dir, `tmux-${uid}`, 'default')
  const privateTmux = `${privateSocket},0,0`
  const pointsAtReal = (v: unknown) => typeof v === 'string' && (v === realTmux || v.includes(realSockDir + '/') || v.includes(`/tmp/tmux-${uid}/`))

  ;(cp as any)[MARK] = dir
  process.env.TMUX_TMPDIR = dir
  if (realTmux) process.env.TMUX = privateTmux

  /** Make one env safe in place: a private TMUX_TMPDIR that exists, and no TMUX naming the real server. */
  const secure = (env: NodeJS.ProcessEnv) => {
    if (!env.TMUX_TMPDIR) env.TMUX_TMPDIR = dir
    if (pointsAtReal(path.join(real(env.TMUX_TMPDIR), `tmux-${uid}`) + '/')) throw new Error('tmux guard: TMUX_TMPDIR is the real one')
    fs.mkdirSync(env.TMUX_TMPDIR, { recursive: true }) // a missing folder sends tmux to the real server
    if (env.TMUX && pointsAtReal(env.TMUX)) env.TMUX = privateTmux
    fs.mkdirSync(path.dirname(privateSocket), { recursive: true, mode: 0o700 }) // TMUX names a socket; tmux does not make its folder
  }

  const check = (args: unknown[]) => {
    for (const a of args.flat()) {
      if (typeof a === 'string' && pointsAtReal(a)) throw new Error(`tmux guard: a test tried to reach the real tmux server (${a.slice(0, 120)})`)
    }
    const i = args.findIndex((a, n) => n > 0 && a && typeof a === 'object' && !Array.isArray(a))
    const opts = args[i] as { env?: NodeJS.ProcessEnv } | undefined
    if (!opts?.env) { secure(process.env); return args } // the child inherits process.env (a test may have changed it)
    const env = { ...opts.env }
    secure(env)
    const out = [...args]
    out[i] = { ...opts, env }
    return out
  }

  const mod = cp as unknown as Record<string, any>
  for (const name of ['execFile', 'execFileSync', 'spawn', 'spawnSync', 'exec', 'execSync', 'fork']) {
    const orig = mod[name]
    const wrapped = function (this: unknown, ...args: unknown[]) { return orig.apply(this, check(args)) }
    if (orig[promisify.custom]) {
      const origP = orig[promisify.custom]
      Object.defineProperty(wrapped, promisify.custom, { value: (...args: unknown[]) => origP(...check(args)) })
    }
    mod[name] = wrapped
  }
  syncBuiltinESMExports()
}

if (process.platform !== 'win32') {
  // After each file, stop the private server, named by its socket path (never a fallback). The folder stays: a
  // child still running may call tmux later, and a missing folder would send it to the real server.
  afterAll(() => {
    const socket = path.join((cp as any)[MARK], `tmux-${uid}`, 'default')
    if (fs.existsSync(socket)) try { cp.execFileSync('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' }) } catch { /* already gone */ }
  })
}
