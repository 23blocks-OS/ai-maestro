/**
 * AI Maestro Modules (docs/SPEC-MODULES.md, F134): one loader for code that adds features to AI Maestro.
 *
 * A module is a folder in ~/.aimaestro/modules/ (or AIMAESTRO_MODULES_DIR) with aimaestro-module.json. The loader reads
 * every manifest before it runs any code, orders modules by what they require, and calls `createParts(host)` with the
 * host API (lib/module-host.mjs). What the parts may add is what the manifest declared (`provides`). A module that
 * fails never stops the server: it is listed with the reason (GET /api/modules, Settings → Modules, the doctor).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { REPO_RE, REF_RE } from './agent-types.mjs'

export const MANIFEST = 'aimaestro-module.json'
export const MODULE_SCHEMA = 1
/** The host API versions this core serves (lib/module-host.mjs) */
export const HOST_APIS = [1]
const NAME_RE = /^[a-z][a-z0-9-]{1,39}$/
const POINTS = ['routes', 'lifecycle', 'deviceKeys', 'agentTypeParts', 'capabilities', 'services', 'settings', 'verifier', 'signInRoutes']
const CREATE_MS = 30_000

export const modulesDir = (env = process.env, home = os.homedir()) => env.AIMAESTRO_MODULES_DIR || path.join(home, '.aimaestro', 'modules')

const strings = (v) => Array.isArray(v) && v.every(x => typeof x === 'string')
const versions = (v) => v === undefined || (v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, n]) => NAME_RE.test(k) && Number.isInteger(n) && n > 0))

/** The problems with a manifest, as plain sentences; empty when it is good */
export function checkManifest(m, folderName) {
  const bad = []
  if (!m || typeof m !== 'object') return ['the manifest is not a JSON object']
  if (m.module !== MODULE_SCHEMA) bad.push(`"module" must be ${MODULE_SCHEMA}`)
  if (!NAME_RE.test(m.name || '')) bad.push('"name" must be lower case letters, digits and -, 2 to 40 long')
  else if (folderName && m.name !== folderName) bad.push(`"name" is ${m.name} but the folder is ${folderName}`)
  if (typeof m.version !== 'string' || !m.version) bad.push('"version" is missing')
  if (m.license !== undefined && (typeof m.license !== 'string' || !/^[A-Za-z0-9.+()\- ]{1,80}$/.test(m.license))) bad.push('"license" must be an SPDX name, as MIT')
  if (typeof m.entry !== 'string' || !m.entry || path.isAbsolute(m.entry) || m.entry.split(/[\\/]/).includes('..')) bad.push('"entry" must be a file inside the module')
  if (!Number.isInteger(m.requires?.hostApi)) bad.push('"requires.hostApi" is missing')
  if (!versions(m.requires?.modules) || !versions(m.optional?.modules)) bad.push('"requires.modules" and "optional.modules" map names to major versions')
  for (const k of ['secrets']) for (const where of [m.requires, m.optional]) if (where?.[k] !== undefined && !strings(where[k])) bad.push(`"${k}" must be a list of names`)
  for (const k of Object.keys(m.provides || {})) if (!POINTS.includes(k)) bad.push(`"provides.${k}" is not an extension point (${POINTS.join(', ')})`)
  for (const k of ['routes', 'deviceKeys', 'agentTypeParts', 'capabilities']) if (m.provides?.[k] !== undefined && !strings(m.provides[k])) bad.push(`"provides.${k}" must be a list`)
  // The access token gate (F058) asks one module whether a credential is valid: a flag, true
  if (m.provides?.verifier !== undefined && m.provides.verifier !== true) bad.push('"provides.verifier" is true or absent')
  // The verifier module's sign-in routes (its start page, an OAuth callback) are the only paths the gate opens for it: a list
  // of paths under its own routes, and only with a verifier. Its settings page and API stay behind the gate
  const signIn = m.provides?.signInRoutes
  if (signIn !== undefined) {
    if (!m.provides?.verifier) bad.push('"provides.signInRoutes" needs "provides.verifier": true')
    else if (!strings(signIn) || !signIn.every(p => p.startsWith('/') && !p.includes('..') && (m.provides.routes || []).some(r => p === r || p.startsWith(r.endsWith('/') ? r : `${r}/`)))) bad.push('"provides.signInRoutes" must be paths under the module\'s "routes"')
  }
  // A Settings panel is one of the module's own pages, shown in a frame: it must sit under a route the module declared
  const panel = m.provides?.settings
  if (panel !== undefined && (typeof panel !== 'string' || !panel.startsWith('/') || panel.includes('..') || !(m.provides.routes || []).some(r => panel.startsWith(r)))) bad.push('"provides.settings" must be a path under one of the module\'s "routes"')
  return bad
}

/** Every module folder with its manifest, or with why it cannot load. No module code runs here */
export function discoverModules(dir = modulesDir()) {
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name).sort() } catch { return [] }
  const out = []
  for (const folder of names) {
    const root = path.join(dir, folder)
    const file = path.join(root, MANIFEST)
    if (!fs.existsSync(file)) continue
    let manifest = null
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (err) { out.push({ name: folder, dir: root, manifest: null, error: `${MANIFEST} does not parse: ${err.message}` }); continue }
    const bad = checkManifest(manifest, folder)
    if (bad.length) { out.push({ name: folder, dir: root, manifest, error: bad.join('; ') }); continue }
    if (!HOST_APIS.includes(manifest.requires.hostApi)) { out.push({ name: folder, dir: root, manifest, error: `needs host API ${manifest.requires.hostApi}; this AI Maestro serves ${HOST_APIS.join(', ')}` }); continue }
    if (!fs.existsSync(path.join(root, manifest.entry))) { out.push({ name: folder, dir: root, manifest, error: `no entry file ${manifest.entry}` }); continue }
    out.push({ name: folder, dir: root, manifest })
  }
  return out
}

/**
 * The modules on disk that declare a verifier, by name, from the manifests alone and before any code runs. The access
 * token gate (F058) turns on from the first request when this is not empty, so a host that relies on a sign-in module
 * is never open while the module loads or after it fails to load. Every parsed manifest with `verifier: true` counts,
 * whatever its other errors (a wrong signInRoutes, a host API mismatch, a missing entry file): the owner installed a
 * sign-in module, so the host must stay closed until it loads, and a broken one never loads (review of PR 975).
 */
export function verifierDeclared(dir = modulesDir()) {
  return discoverModules(dir).filter(r => r.manifest?.provides?.verifier === true).map(r => r.name)
}

const major = (v) => parseInt(String(v), 10)

/**
 * The order to create them: what a module requires first. Modules that provide agent-type parts come after the rest,
 * because those parts take the device operations other modules add (a meeting room). A missing or wrong-version
 * requirement, a clash (two modules claim one route, capability or device key), or a cycle marks a module failed.
 */
export function orderModules(records) {
  const ok = new Map(records.filter(r => !r.error).map(r => [r.name, r]))
  const fail = (r, why) => { r.error = why; ok.delete(r.name) }
  // Requirements, until nothing changes (a failed one fails what needs it)
  for (let changed = true; changed;) {
    changed = false
    for (const r of [...ok.values()]) {
      for (const [need, v] of Object.entries(r.manifest.requires?.modules || {})) {
        const dep = ok.get(need)
        if (!dep) { fail(r, `requires the module ${need}, which is not loaded here`); changed = true; break }
        if (major(dep.manifest.version) !== v) { fail(r, `requires ${need} ${v}.x, this host has ${dep.manifest.version}`); changed = true; break }
      }
    }
  }
  // One owner per route prefix, capability, device key and agent type, and one verifier per host
  const owners = new Map()
  for (const r of ok.values()) {
    for (const k of ['routes', 'capabilities', 'deviceKeys', 'agentTypeParts', 'verifier']) {
      const claims = k === 'verifier' ? (r.manifest.provides?.verifier ? ['*'] : []) : (r.manifest.provides?.[k] || [])
      for (const v of claims) {
        const key = `${k}:${v}`
        const other = owners.get(key)
        if (other && ok.has(other)) { fail(r, `${k} "${v}" is already provided by ${other}`); break }
        owners.set(key, r.name)
      }
      if (r.error) break
    }
  }
  // Topological order over required and present optional modules
  const order = []
  const state = new Map()
  const visit = (r, trail) => {
    if (state.get(r.name) === 'done' || r.error) return
    if (state.get(r.name) === 'visiting') { fail(r, `a cycle: ${[...trail, r.name].join(' -> ')}`); return }
    state.set(r.name, 'visiting')
    const deps = [...Object.keys(r.manifest.requires?.modules || {}), ...Object.keys(r.manifest.optional?.modules || {})]
    for (const d of deps) { const dep = ok.get(d); if (dep) visit(dep, [...trail, r.name]) }
    state.set(r.name, 'done')
    if (!r.error) order.push(r)
  }
  const parts = (r) => (r.manifest.provides?.agentTypeParts?.length ? 1 : 0)
  for (const r of [...ok.values()].sort((a, b) => parts(a) - parts(b))) visit(r, [])
  const pos = new Map(order.map((r, i) => [r, i]))
  return order.sort((a, b) => parts(a) - parts(b) || pos.get(a) - pos.get(b))
}

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} took longer than ${ms / 1000} s`)), ms).unref?.())])

/**
 * Discover, order and create every module. `hostFor(record, modules)` builds its host API. Returns every record,
 * loaded or not, with `parts`.
 * @param {{ dir?: string, createMs?: number, hostFor: (record: any, loaded: Map<string, any>) => any }} opts
 * @returns {Promise<any[]>}
 */
export async function loadModules({ dir = modulesDir(), hostFor, createMs = CREATE_MS }) {
  const records = discoverModules(dir)
  const order = orderModules(records)
  const loaded = new Map()
  for (const r of order) {
    try {
      const mod = await import(/* webpackIgnore: true */ pathToFileURL(path.join(r.dir, r.manifest.entry)).href)
      if (typeof mod.createParts !== 'function') throw new Error(`${r.manifest.entry} has no createParts`)
      const host = await hostFor(r, loaded)
      const parts = (await withTimeout(Promise.resolve(mod.createParts(host)), createMs, 'createParts')) || {}
      const missing = (r.manifest.optional && Object.keys(r.manifest.optional.modules || {}).filter(n => !loaded.has(n))) || []
      r.parts = parts
      r.services = parts.services && r.manifest.provides?.services ? parts.services : undefined
      r.loadedAt = Date.now()
      if (missing.length) r.note = `without ${missing.join(', ')} (optional, not loaded here)`
      loaded.set(r.name, r)
    } catch (err) {
      r.error = err?.message || String(err)
    }
  }
  for (const r of records) if (r.error) console[r.error.startsWith('apiVersion') ? 'error' : 'warn'](`[Modules] ${r.name} not loaded: ${r.error}`)
  if (loaded.size) console.log(`[Modules] loaded: ${[...loaded.values()].map(r => `${r.name} ${r.manifest.version}`).join(', ')}`)
  return records
}

/**
 * One view over the loaded modules for the rest of the server (globalThis._privateParts): routes, device speech and
 * operations, the credential verifier, start and stop. Only what each manifest declared is used.
 */
export function combineParts(records) {
  const loaded = records.filter(r => r.parts && !r.error)
  const by = (point) => loaded.filter(r => r.manifest.provides?.[point] && (point !== 'lifecycle' || r.manifest.provides.lifecycle))
  const routed = by('routes')
  const keyed = by('deviceKeys')
  const verifier = by('verifier').find(r => typeof r.parts.verify === 'function') || null
  return {
    /** The access token gate (F058, lib/access-token.mjs) asks the one verifier module about a credential the shared token did not match */
    hasVerifier: !!verifier,
    verifierName: verifier?.name || null,
    /** The verifier module's declared sign-in routes (its start page, an OAuth callback): the gate leaves them open. Nothing else */
    verifierOpenPaths: verifier ? [...(verifier.manifest.provides.signInRoutes || [])] : [],
    async verify(credential, req) {
      if (!verifier) return null
      const v = await verifier.parts.verify(credential, req)
      return v && typeof v === 'object' ? v : { ok: false }
    },
    async handleRequest(req, res, pathname) {
      for (const r of routed) {
        if (!r.parts.handleRequest || !r.manifest.provides.routes.some(p => pathname === p || pathname?.startsWith(p.endsWith('/') ? p : `${p}/`))) continue
        if (await r.parts.handleRequest(req, res, pathname)) return true
      }
      return false
    },
    say(agentId, key, text) {
      const r = keyed.find(x => x.manifest.provides.deviceKeys.some(p => String(key).startsWith(p)))
      return r?.parts.say?.(agentId, key, text)
    },
    deviceOps() {
      return Object.assign({}, ...keyed.map(r => r.parts.deviceOps?.() ?? {}))
    },
    async start(ctx) {
      for (const r of by('lifecycle')) {
        try { await r.parts.start?.(ctx) } catch (err) { r.error = `start failed: ${err.message}`; console.error(`[Modules] ${r.name} ${r.error}`) }
      }
    },
    async stop() {
      for (const r of [...by('lifecycle')].reverse()) {
        try { await withTimeout(Promise.resolve(r.parts.stop?.()), 10_000, 'stop') } catch (err) { console.error(`[Modules] ${r.name} stop: ${err.message}`) }
      }
    },
  }
}

/** The parts of an agent type (the module that provides it), or null */
export const agentTypeParts = (records, type) => records.find(r => r.parts && !r.error && r.manifest.provides?.agentTypeParts?.includes(type))?.parts ?? null

/** What GET /api/modules shows: no code, no parts */
export function describeModules(records = globalThis._modules || []) {
  return records.map(r => ({
    name: r.name,
    label: r.manifest?.label || r.name,
    version: r.manifest?.version || null,
    description: r.manifest?.description || '',
    license: r.manifest?.license || null,
    loaded: !!r.parts && !r.error,
    error: r.error || null,
    note: r.note || null,
    requires: r.manifest?.requires || {},
    optional: r.manifest?.optional || {},
    provides: r.manifest?.provides || {},
    commit: gitHead(r.dir),
    package: fromPackage(r.dir),
    loadedAt: r.loadedAt || null,
  }))
}

/** The package a module was installed from (lib/module-package.mjs writes this file), or null */
function fromPackage(dir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, '.aimaestro-package-source.json'), 'utf8'))
    return { version: s.version, publisher: s.publisher, installedAt: s.installedAt }
  } catch { return null }
}

function gitHead(dir) {
  try {
    const head = fs.readFileSync(path.join(dir, '.git', 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref: ')) return head.slice(0, 12)
    return fs.readFileSync(path.join(dir, '.git', head.slice(5)), 'utf8').trim().slice(0, 12)
  } catch { return null }
}

// ── Adding a module from a repo (phase 3, `aimaestro-agent.sh module add`) ───────────────────────────────────────


const run = promisify(execFile)
const git = (args, cwd) => run('git', args, { cwd, timeout: 180_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })

export class ModuleError extends Error { constructor(message, status = 400) { super(message); this.status = status } }

/**
 * Clone a module into the modules folder, pinned to a commit, after its manifest checks. Its packages are installed
 * without install scripts. It loads at the next start of AI Maestro: modules are created once, at startup.
 * `allowFileUrl`: tests only; the API never sets it, so a request cannot make the host clone its own folders.
 */
export async function addModuleFromRepo({ repo, ref } = {}, { dir = modulesDir(), allowFileUrl = false, install = true } = {}) {
  if (typeof repo !== 'string' || !(REPO_RE.test(repo.trim()) || (allowFileUrl && /^file:\/\/\/\S+$/.test(repo.trim())))) throw new ModuleError('repo must be an https://, ssh:// or git@ address')
  if (ref !== undefined && ref !== '' && (typeof ref !== 'string' || !REF_RE.test(ref))) throw new ModuleError('ref must be a branch, tag or commit')
  fs.mkdirSync(dir, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(dir, '.adding-'))
  try {
    await git(['clone', '--quiet', '--', repo.trim(), tmp])
    // Detached at a commit, so update-aimaestro.sh (which pulls modules on a branch) never moves it: only the operator does
    await git(['checkout', '--quiet', '--detach', ref || 'HEAD'], tmp)
    const commit = (await git(['rev-parse', 'HEAD'], tmp)).stdout.trim()
    let manifest
    try { manifest = JSON.parse(fs.readFileSync(path.join(tmp, MANIFEST), 'utf8')) } catch { throw new ModuleError(`the repo has no readable ${MANIFEST} at its root`) }
    const bad = checkManifest(manifest)
    if (bad.length) throw new ModuleError(`${MANIFEST}: ${bad.join('; ')}`)
    if (!HOST_APIS.includes(manifest.requires.hostApi)) throw new ModuleError(`it needs host API ${manifest.requires.hostApi}; this AI Maestro serves ${HOST_APIS.join(', ')}`)
    const target = path.join(dir, manifest.name)
    if (fs.existsSync(target)) throw new ModuleError(`${manifest.name} is already on this host (${target})`, 409)
    if (install) await installPackages(tmp)
    fs.renameSync(tmp, target)
    return { name: manifest.name, version: manifest.version, dir: target, repo: repo.trim(), commit, restartNeeded: true }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

/** A module's packages, without install scripts (a module's code runs only when AI Maestro loads it) */
export async function installPackages(dir) {
  if (!fs.existsSync(path.join(dir, 'package.json'))) return
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  if (!Object.keys(pkg.dependencies || {}).length) return
  const yarn = fs.existsSync(path.join(dir, 'yarn.lock'))
  await run(yarn ? 'yarn' : 'npm', yarn ? ['install', '--frozen-lockfile', '--production', '--ignore-scripts', '--silent'] : ['install', '--omit=dev', '--ignore-scripts', '--silent'], { cwd: dir, timeout: 600_000, maxBuffer: 16 * 1024 * 1024 })
    .catch(err => { throw new ModuleError(`its packages did not install: ${String(err.stderr || err.message).slice(0, 300)}`) })
}

const SHA_RE = /^[0-9a-f]{40}$/

/** The folder of an installed module that is a git checkout */
function moduleCheckout(name, dir) {
  if (!NAME_RE.test(name || '')) throw new ModuleError('no such module', 404)
  const at = path.join(dir, name)
  if (!fs.existsSync(at)) throw new ModuleError(`${name} is not on this host`, 404)
  if (!fs.existsSync(path.join(at, '.git'))) throw new ModuleError(`${name} is not a git checkout; update it by hand`)
  return at
}

/**
 * Whether the module's repo has a newer commit on its default branch, and what changed; nothing is applied.
 * `follows` names the branch a checkout is on: update-aimaestro.sh keeps those current (our own modules).
 */
export async function checkModuleUpdate(name, { dir = modulesDir() } = {}) {
  const at = moduleCheckout(name, dir)
  const commit = (await git(['rev-parse', 'HEAD'], at)).stdout.trim()
  const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], at).catch(() => ({ stdout: '' }))).stdout.trim() || null
  await git(['fetch', '--quiet', 'origin'], at)
  const latest = (await git(['ls-remote', 'origin', 'HEAD'], at)).stdout.split(/\s+/)[0]
  if (!SHA_RE.test(latest || '')) throw new ModuleError('could not read the repo\'s default branch')
  const changes = latest === commit ? [] : (await git(['log', '--oneline', '--no-decorate', '-n', '20', `${commit}..${latest}`], at)).stdout.split('\n').filter(Boolean)
  return { name, commit, latest, updateAvailable: latest !== commit, changes, follows: branch }
}

/**
 * Move a module to a commit the operator chose. The manifest at that commit is checked before anything moves; a
 * checkout on a branch only fast-forwards, so it stays on that branch. It loads at the next restart.
 */
export async function updateModuleTo(name, commit, { dir = modulesDir(), install = true } = {}) {
  const at = moduleCheckout(name, dir)
  if (typeof commit !== 'string' || !SHA_RE.test(commit)) throw new ModuleError('commit must be a full commit id')
  await git(['cat-file', '-e', `${commit}^{commit}`], at).catch(() => git(['fetch', '--quiet', 'origin'], at).catch(() => {}))
  let manifest
  try { manifest = JSON.parse((await git(['show', `${commit}:${MANIFEST}`], at)).stdout) } catch { throw new ModuleError(`that commit has no readable ${MANIFEST}`) }
  const bad = checkManifest(manifest, name)
  if (bad.length) throw new ModuleError(`${MANIFEST} at that commit: ${bad.join('; ')}`)
  if (!HOST_APIS.includes(manifest.requires.hostApi)) throw new ModuleError(`that commit needs host API ${manifest.requires.hostApi}; this AI Maestro serves ${HOST_APIS.join(', ')}`)
  const onBranch = !!(await git(['symbolic-ref', '--quiet', 'HEAD'], at).catch(() => null))
  await git(onBranch ? ['merge', '--quiet', '--ff-only', commit] : ['checkout', '--quiet', '--detach', commit], at)
    .catch(err => { throw new ModuleError(`git could not move it: ${String(err.stderr || err.message).slice(0, 300)}`) })
  if (install) await installPackages(at)
  return { name, version: manifest.version, commit, restartNeeded: true }
}

/** Take a module off this host (its folder, its data included). It stops at the next restart */
export function removeModule(name, { dir = modulesDir() } = {}) {
  if (!NAME_RE.test(name || '')) throw new ModuleError('no such module', 404)
  const at = path.join(dir, name)
  if (!fs.existsSync(at)) throw new ModuleError(`${name} is not on this host`, 404)
  fs.rmSync(at, { recursive: true, force: true })
  return { name, removed: true, restartNeeded: true }
}
