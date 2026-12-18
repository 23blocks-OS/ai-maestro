/**
 * Settings → Email (F170): the email gateway as a child process of server.mjs (docs/design/email-page.md 2.1, 2.2).
 *
 * - Start: `spawn(process.execPath, ['--max-old-space-size=192', ...gatewayCommand(version).args])`, no shell. Settings in the environment,
 *   credentials written once to an inherited pipe (fd 3, CREDENTIALS_FD=3, gateway G2): no secrets file on disk.
 * - Supervision: restart after 5 s, 30 s, 2 min, then every 5 min; 5 exits in 10 minutes stop it ("keeps stopping").
 *   Resident size checked every minute, restarted above 320 MB. SIGTERM on stop, SIGKILL after 10 s.
 * - Logs: ~/.aimaestro/email-gateway/logs/gateway.log, 10 MB with one old copy.
 * - Install: one pinned file over HTTPS, checked by SHA-256, into app/<version>/. No npm, no shell.
 *
 * One instance per process, on globalThis: server.mjs and the Next.js routes share it.
 */

import { spawn as nodeSpawn, execFile, type ChildProcess, type SpawnOptions } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import net from 'net'
import path from 'path'
import release from '@/lib/email-gateway-release.json'
import { gatewayDir, writePrivate } from '@/lib/email-settings'

// ---------- the pinned release (spec 2.2) ----------

export interface GatewayRelease { version: string; url: string; sha256: string; ui?: { url: string; sha256: string }; stateFormatChange: boolean; features: string[] }
export const PINNED_RELEASE: GatewayRelease = release as GatewayRelease
export const releasePinned = (r: GatewayRelease = PINNED_RELEASE) => !!(r.version && r.url && /^[0-9a-f]{64}$/.test(r.sha256))
export const hasFeature = (f: string, r: GatewayRelease = PINNED_RELEASE) => r.features.includes(f)
/** Phase 2 features (gateway G1, G9, G5, G10): trusted only when the installed version is the pinned one (or none is installed yet) */
const PHASE2_FEATURES = ['oauth', 'starttls', 'send-mode', 'attachments-amp']
/** Does the gateway that runs (or will be installed) answer this feature? An older one still installed does not. */
export const gatewayHas = (f: string, installed: string | null | undefined, r: GatewayRelease = PINNED_RELEASE) =>
  hasFeature(f, r) && (!PHASE2_FEATURES.includes(f) || !installed || installed === r.version)

/**
 * Rotated refresh tokens from the gateway (G1): JSON lines {"credential","refresh_token"} on fd 4 (TOKEN_UPDATES_FD=4).
 * Each goes to `store`; a line is never logged, and a line that is not one of these is dropped.
 */
export function readTokenUpdates(stream: NodeJS.ReadableStream | null | undefined, store: (credential: string, refreshToken: string) => void): void {
  if (!stream) return
  let buf = ''
  stream.on('error', () => undefined)
  stream.on('data', (d: Buffer | string) => {
    buf += d.toString()
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      try {
        const u = JSON.parse(line)
        if (typeof u?.credential === 'string' && typeof u?.refresh_token === 'string' && u.refresh_token) store(u.credential, u.refresh_token)
      } catch { /* not a token line */ }
    }
    // An unfinished line longer than any token: drop it, never keep growing
    if (buf.length > 64 * 1024) buf = ''
  })
}

/** spawn() typed once: its overloads on the stdio tuple can make the child `never` in some editors */
export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess

export const MAX_BUNDLE_BYTES = 100 * 1024 * 1024
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

/** The release asset's own name (email-gateway-<version>.mjs, one esbuild file, no node_modules) */
export const bundlePath = (version: string) => path.join(gatewayDir(), 'app', version, `email-gateway-${version}.mjs`)

/** How to run one installed version: node arguments (after the memory flag) and the working directory */
export interface GatewayCommand { args: string[]; cwd: string }

/** The one place that says how the gateway is started (service and one-shots alike) */
export function gatewayCommand(version: string): GatewayCommand | null {
  if (!VERSION_RE.test(version) || !fs.existsSync(bundlePath(version))) return null
  return { args: [bundlePath(version)], cwd: path.dirname(bundlePath(version)) }
}
export const isInstalled = (version: string | null | undefined) => !!version && gatewayCommand(version) !== null

/** The gateway needs Node 22.23.4 or later on 22, 24.22.1 or later on 24, or a newer major (spec 2.1) */
export function nodeSupportsGateway(v: string = process.versions.node): boolean {
  const [maj, min, pat] = v.split('.').map(Number)
  const atLeast = (a: number, b: number) => min > a || (min === a && pat >= b)
  if (maj === 22) return atLeast(23, 4)
  if (maj === 24) return atLeast(22, 1)
  return maj > 24
}

/** Put a checked bundle in app/<version>/. A file whose hash is not the pinned one is never kept. */
export function installBundle(bytes: Buffer, r: GatewayRelease = PINNED_RELEASE): { version: string } {
  if (!releasePinned(r) || !VERSION_RE.test(r.version)) throw new Error('No email service release is pinned in this version of AI Maestro')
  if (bytes.length === 0 || bytes.length > MAX_BUNDLE_BYTES) throw new Error('The file is empty or too large')
  const got = crypto.createHash('sha256').update(bytes).digest('hex')
  if (got !== r.sha256) throw new Error(`The file's SHA-256 is ${got}, not the expected ${r.sha256}`)
  fs.mkdirSync(gatewayDir(), { recursive: true, mode: 0o700 })
  writePrivate(bundlePath(r.version), bytes)
  return { version: r.version }
}

/** Download the pinned file over HTTPS and install it */
export async function downloadBundle(fetchImpl: typeof fetch = fetch, r: GatewayRelease = PINNED_RELEASE): Promise<{ version: string }> {
  if (!releasePinned(r)) throw new Error('No email service release is pinned in this version of AI Maestro')
  if (new URL(r.url).protocol !== 'https:') throw new Error('The release address must be https')
  const res = await fetchImpl(r.url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`The download answered ${res.status}`)
  const declared = Number(res.headers.get('content-length') || 0)
  if (declared > MAX_BUNDLE_BYTES) throw new Error('The file is too large')
  const done = installBundle(Buffer.from(await res.arrayBuffer()), r)
  await installUi(fetchImpl, r).catch(e => console.warn(`[Email] the gateway's own UI was not installed: ${(e as Error).message}`))
  return done
}

/**
 * The gateway's own UI (ui/dist, unpacked beside the .mjs). Optional: the gateway runs without it and AI Maestro's
 * Email page is the UI people use, so a failure here never fails the install.
 */
async function installUi(fetchImpl: typeof fetch, r: GatewayRelease): Promise<void> {
  if (!r.ui?.url || !/^[0-9a-f]{64}$/.test(r.ui.sha256) || new URL(r.ui.url).protocol !== 'https:') return
  const res = await fetchImpl(r.ui.url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`the download answered ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  if (bytes.length > MAX_BUNDLE_BYTES) throw new Error('the file is too large')
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== r.ui.sha256) throw new Error('the SHA-256 does not match')
  const dir = path.dirname(bundlePath(r.version))
  const tgz = path.join(dir, 'ui.tar.gz')
  writePrivate(tgz, bytes)
  try {
    // Only the ui/dist member, argv only; tar refuses absolute and parent paths by default
    await new Promise<void>((resolve, reject) => execFile('tar', ['-xzf', tgz, '-C', dir, 'ui/dist'], { timeout: 60_000 }, e => (e ? reject(e) : resolve())))
  } finally {
    fs.rmSync(tgz, { force: true })
  }
}

// ---------- one-shot commands (gateway G3, G6) ----------

export interface OneShotResult { ok: boolean; data: any; exitCode: number | null }

/**
 * Run the gateway once with argv and read one JSON object from its last stdout line (gateway 0.2.18 mailbox tools:
 * the password on stdin, never a flag; exit 0 ok, 1 failed with ok:false, 2 usage). `--validate-routing` (G3) reads YAML on stdin.
 */
export function runOneShot(cmd: GatewayCommand, args: string[], io: {
  stdin?: string; credentials?: string; env?: Record<string, string>; timeoutMs?: number; spawnImpl?: SpawnFn
  /** An OAuth mailbox: a refresh token the provider rotated during the run comes back on fd 4 */
  onTokenUpdate?: (credential: string, refreshToken: string) => void
} = {}): Promise<OneShotResult> {
  const spawnImpl: SpawnFn = io.spawnImpl ?? (nodeSpawn as SpawnFn)
  return new Promise(resolve => {
    const child: ChildProcess = spawnImpl(process.execPath, ['--max-old-space-size=192', ...cmd.args, ...args], {
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}), ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...io.env,
        ...(io.credentials !== undefined ? { CREDENTIALS_FD: '3' } : {}), ...(io.onTokenUpdate ? { TOKEN_UPDATES_FD: '4' } : {}),
      } as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'ignore', io.credentials !== undefined ? 'pipe' : 'ignore', ...(io.onTokenUpdate ? ['pipe' as const] : [])],
      cwd: cmd.cwd,
    })
    if (io.onTokenUpdate) readTokenUpdates(child.stdio[4] as NodeJS.ReadableStream | null, io.onTokenUpdate)
    let out = ''
    child.stdout?.on('data', (d: Buffer) => { if (out.length < 1024 * 1024) out += d.toString('utf8') })
    const timer = setTimeout(() => child.kill('SIGKILL'), io.timeoutMs ?? 60_000)
    child.on('error', () => { clearTimeout(timer); resolve({ ok: false, data: null, exitCode: null }) })
    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      const last = out.trim().split('\n').pop() || ''
      let data: any = null
      try { data = JSON.parse(last) } catch { /* not JSON */ }
      resolve({ ok: code === 0 && data !== null, data, exitCode: code })
    })
    // A child that exits without reading must not raise EPIPE in the server
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(io.stdin ?? '')
    const fd3 = child.stdio[3] as (NodeJS.WritableStream & { on: (e: string, f: () => void) => void }) | null | undefined
    fd3?.on('error', () => undefined)
    if (io.credentials !== undefined) fd3?.end(io.credentials)
  })
}

/** AI Maestro opens at most one one-shot connection per mailbox at a time (spec 2.9): the rest wait in line */
/** On globalThis: server.mjs (tsx) and the Next.js bundle load their own copy of this module */
const queues: Map<string, Promise<unknown>> = ((globalThis as any).__aimEmailOneShots ??= new Map())
/** A one-shot holds one IMAP connection while it runs (counted in the page's connection budget) */
export const oneShotBusy = (mailbox: string) => queues.has(mailbox)
export function oneAtATime<T>(mailbox: string, job: () => Promise<T>): Promise<T> {
  const prev = queues.get(mailbox) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(job)
  queues.set(mailbox, next)
  next.finally(() => { if (queues.get(mailbox) === next) queues.delete(mailbox) }).catch(() => undefined)
  return next
}

// ---------- the supervisor (spec 2.1) ----------

export const BACKOFF_MS = [5_000, 30_000, 120_000, 300_000]
export const CRASH_WINDOW_MS = 10 * 60_000
export const CRASH_LIMIT = 5
export const MEMORY_LIMIT_KB = 320 * 1024
export const STOP_GRACE_MS = 10_000
const LOG_CAP_BYTES = 10 * 1024 * 1024
/** A child that ran this long counts as up: the next exit starts the backoff from 5 s again */
const STABLE_MS = 10 * 60_000

export interface StartPlan {
  command: GatewayCommand
  version: string
  port: number
  env: Record<string, string>
  /** Written to fd 3 once, then the pipe is closed */
  credentials: string
  /** Gateway G1: rotated refresh tokens are read from fd 4 (the env has TOKEN_UPDATES_FD=4) and stored by this */
  onTokenUpdate?: (credential: string, refreshToken: string) => void
}

export interface SupervisorDeps {
  /** Null: nothing to run (no mailbox connected, or not installed) */
  prepare: (opts: { firstRun?: boolean }) => Promise<StartPlan | null>
  spawn?: SpawnFn
  now?: () => number
  rssKb?: (pid: number) => Promise<number | null>
  logFile?: () => string
  pidFile?: () => string
  /** Is this pid a running email gateway (by its command line)? */
  isGatewayPid?: (pid: number) => Promise<boolean>
}

export type SupervisorState = 'stopped' | 'starting' | 'running' | 'failing'

export interface SupervisorStatus {
  state: SupervisorState
  pid: number | null
  port: number | null
  version: string | null
  startedAt: number | null
  exitsInWindow: number
  nextRestartAt: number | null
  lastExit: { code: number | null; signal: string | null; at: number } | null
  lastLines: string[]
}

function psRssKb(pid: number): Promise<number | null> {
  if (process.platform === 'win32') return Promise.resolve(null)
  return new Promise(resolve => execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 5000 }, (err, out) => {
    const n = Number(String(out).trim())
    resolve(err || !Number.isFinite(n) || n <= 0 ? null : n)
  }))
}

/** Only a process whose command line runs the gateway bundle: a reused pid is never signalled */
function isGatewayProcess(pid: number): Promise<boolean> {
  if (process.platform === 'win32') return Promise.resolve(false)
  return new Promise(resolve => execFile('ps', ['-o', 'command=', '-p', String(pid)], { timeout: 5000 }, (err, out) =>
    resolve(!err && String(out).includes(path.join(gatewayDir(), 'app') + path.sep))))
}

export class GatewaySupervisor {
  private child: ChildProcess | null = null
  private plan: StartPlan | null = null
  private state: SupervisorState = 'stopped'
  private stopping = false
  private exits: number[] = []
  private failuresInRow = 0
  private startedAt: number | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private nextRestartAt: number | null = null
  private memoryTimer: NodeJS.Timeout | null = null
  private lastExit: SupervisorStatus['lastExit'] = null
  private lines: string[] = []
  private logBytes = -1
  private readonly spawnImpl: NonNullable<SupervisorDeps['spawn']>
  private readonly now: () => number
  private readonly rssKb: (pid: number) => Promise<number | null>
  private starting: Promise<SupervisorState> | null = null

  constructor(private readonly deps: SupervisorDeps) {
    this.spawnImpl = deps.spawn ?? (nodeSpawn as SpawnFn)
    this.now = deps.now ?? Date.now
    this.rssKb = deps.rssKb ?? psRssKb
  }

  status(): SupervisorStatus {
    return {
      state: this.state, pid: this.child?.pid ?? null, port: this.plan?.port ?? null, version: this.plan?.version ?? null,
      startedAt: this.startedAt, exitsInWindow: this.recentExits(), nextRestartAt: this.nextRestartAt,
      lastExit: this.lastExit, lastLines: [...this.lines],
    }
  }

  /** The port while it runs (the service reads /health and /api/stats there) */
  port(): number | null { return this.state === 'running' || this.state === 'starting' ? this.plan?.port ?? null : null }

  /** Start if there is something to run. A start by hand (Restart) clears "keeps stopping". Concurrent calls share one start. */
  start(opts: { firstRun?: boolean; byHand?: boolean } = {}): Promise<SupervisorState> {
    if (opts.byHand) { this.exits = []; this.failuresInRow = 0 }
    if (this.child) return Promise.resolve(this.state)
    if (this.starting) return this.starting
    // A failing gateway starts again only by hand
    if (this.state === 'failing' && !opts.byHand) return Promise.resolve(this.state)
    this.starting = this.doStart(opts).finally(() => { this.starting = null })
    return this.starting
  }

  /** True while the gateway runs or is about to (a backoff restart is waiting) */
  wanted(): boolean { return !!this.child || !!this.starting || !!this.restartTimer }

  private async doStart(opts: { firstRun?: boolean }): Promise<SupervisorState> {
    this.clearRestart()
    this.stopping = false
    this.state = 'starting'
    let plan: StartPlan | null
    try {
      plan = await this.deps.prepare({ firstRun: opts.firstRun })
    } catch (e) {
      this.log(`[supervisor] cannot start: ${(e as Error).message}`)
      this.state = 'stopped'
      return this.state
    }
    // A stop that came while the plan was made wins
    if (!plan || this.stopping) { this.state = 'stopped'; return this.state }
    await this.killStale()
    this.plan = plan
    const child: ChildProcess = this.spawnImpl(process.execPath, ['--max-old-space-size=192', ...plan.command.args], {
      env: plan.env as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', ...(plan.onTokenUpdate ? ['pipe' as const] : [])],
      cwd: plan.command.cwd,
    })
    this.child = child
    if (plan.onTokenUpdate) readTokenUpdates(child.stdio?.[4] as NodeJS.ReadableStream | null, plan.onTokenUpdate)
    this.startedAt = this.now()
    child.stdout?.on('data', (d: Buffer) => this.log(d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => this.log(d.toString('utf8')))
    child.on('error', (e: Error) => this.log(`[supervisor] spawn failed: ${e.message}`))
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => this.onExit(child, code, signal))
    const fd3 = child.stdio?.[3] as NodeJS.WritableStream | null | undefined
    fd3?.on?.('error', () => { /* the child closed it early: its own log says why */ })
    fd3?.end(plan.credentials)
    plan.credentials = ''
    this.writePid(child.pid)
    this.state = 'running'
    this.watchMemory()
    this.log(`[supervisor] started email gateway ${plan.version} (pid ${child.pid}, port ${plan.port})`)
    return this.state
  }

  /** SIGTERM, then SIGKILL after 10 s */
  async stop(): Promise<void> {
    this.stopping = true
    this.clearRestart()
    if (this.starting) await this.starting.catch(() => undefined)
    if (this.memoryTimer) { clearInterval(this.memoryTimer); this.memoryTimer = null }
    const child = this.child
    if (!child) { this.state = 'stopped'; return }
    await new Promise<void>(resolve => {
      const kill = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, STOP_GRACE_MS)
      child.once('exit', () => { clearTimeout(kill); resolve() })
      try { child.kill('SIGTERM') } catch { clearTimeout(kill); resolve() }
    })
    this.removePid()
    this.state = 'stopped'
  }

  private pidFile(): string { return this.deps.pidFile?.() ?? path.join(gatewayDir(), 'gateway.pid') }
  private writePid(pid: number | undefined): void {
    try { if (pid) writePrivate(this.pidFile(), String(pid)) } catch { /* best effort */ }
  }
  private removePid(): void { try { fs.rmSync(this.pidFile(), { force: true }) } catch { /* best effort */ } }

  /** A gateway left behind by a server that died without stopping it: stop it before a second one reads the mailbox */
  private async killStale(): Promise<void> {
    let pid: number
    try { pid = Number(fs.readFileSync(this.pidFile(), 'utf8').trim()) } catch { return }
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return this.removePid()
    const isOurs = await (this.deps.isGatewayPid ?? isGatewayProcess)(pid)
    if (isOurs) {
      this.log(`[supervisor] stopping a gateway left from an earlier run (pid ${pid})`)
      try { process.kill(pid, 'SIGTERM') } catch { /* gone */ }
      for (let i = 0; i < 20 && (await (this.deps.isGatewayPid ?? isGatewayProcess)(pid)); i++) await new Promise(r => setTimeout(r, 500))
    }
    this.removePid()
  }

  async restart(opts: { firstRun?: boolean; byHand?: boolean } = {}): Promise<SupervisorState> {
    await this.stop()
    return this.start(opts)
  }

  private recentExits(): number {
    const since = this.now() - CRASH_WINDOW_MS
    this.exits = this.exits.filter(t => t >= since)
    return this.exits.length
  }

  private onExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) return
    this.child = null
    this.removePid()
    if (this.memoryTimer) { clearInterval(this.memoryTimer); this.memoryTimer = null }
    const at = this.now()
    this.lastExit = { code, signal, at }
    if (this.stopping) return
    this.log(`[supervisor] email gateway exited (code ${code}, signal ${signal})`)
    if (this.startedAt !== null && at - this.startedAt >= STABLE_MS) this.failuresInRow = 0
    this.exits.push(at)
    if (this.recentExits() >= CRASH_LIMIT) {
      this.state = 'failing'
      this.log(`[supervisor] ${CRASH_LIMIT} exits in 10 minutes: not restarted until Restart`)
      return
    }
    const wait = BACKOFF_MS[Math.min(this.failuresInRow, BACKOFF_MS.length - 1)]
    this.failuresInRow++
    this.state = 'stopped'
    this.nextRestartAt = at + wait
    this.restartTimer = setTimeout(() => { this.restartTimer = null; this.nextRestartAt = null; void this.start() }, wait)
    this.restartTimer.unref?.()
  }

  private clearRestart(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
    this.nextRestartAt = null
  }

  private watchMemory(): void {
    if (this.memoryTimer) clearInterval(this.memoryTimer)
    this.memoryTimer = setInterval(() => { void this.checkMemory() }, 60_000)
    this.memoryTimer.unref?.()
  }

  /** Public for the tests: one memory check */
  async checkMemory(): Promise<boolean> {
    const pid = this.child?.pid
    if (!pid) return false
    const kb = await this.rssKb(pid)
    if (kb === null || kb <= MEMORY_LIMIT_KB) return false
    this.log(`[supervisor] email gateway uses ${Math.round(kb / 1024)} MB (limit 320 MB): restarting`)
    await this.restart()
    return true
  }

  private log(text: string): void {
    for (const line of text.split('\n').filter(Boolean)) {
      this.lines.push(line.slice(0, 500))
      if (this.lines.length > 20) this.lines.shift()
    }
    const file = this.deps.logFile?.() ?? path.join(gatewayDir(), 'logs', 'gateway.log')
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      if (this.logBytes < 0) this.logBytes = fs.existsSync(file) ? fs.statSync(file).size : 0
      if (this.logBytes > LOG_CAP_BYTES) {
        fs.renameSync(file, `${file}.1`)
        this.logBytes = 0
      }
      const chunk = text.endsWith('\n') ? text : `${text}\n`
      fs.appendFileSync(file, chunk, { mode: 0o600 })
      this.logBytes += Buffer.byteLength(chunk)
    } catch { /* a full disk must not stop the supervisor */ }
  }
}

// ---------- the one instance ----------

const KEY = '__aimEmailGateway'
type Holder = { supervisor?: GatewaySupervisor; prepare?: SupervisorDeps['prepare'] }
const holder = (): Holder => ((globalThis as any)[KEY] ??= {})

/** The service registers how to build a start (it holds the vault and the settings) */
export function setGatewayPrepare(prepare: SupervisorDeps['prepare']): void {
  holder().prepare = prepare
}

export function gatewaySupervisor(): GatewaySupervisor {
  const h = holder()
  return (h.supervisor ??= new GatewaySupervisor({
    prepare: opts => (h.prepare ? h.prepare(opts) : Promise.resolve(null)),
  }))
}

/** A free port on loopback, chosen at start */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port
      srv.close(() => resolve(port))
    })
  })
}

// ---------- the gateway's HTTP API (loopback, admin token) ----------

export async function gatewayFetch(port: number, p: string, token: string | null, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<{ status: number; body: any }> {
  const res = await fetchImpl(`http://127.0.0.1:${port}${p}`, {
    ...init,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(5000),
  })
  const body = await res.json().catch(() => null)
  return { status: res.status, body }
}
