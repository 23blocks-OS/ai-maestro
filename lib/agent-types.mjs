/**
 * Custom agent types (F133). A type is a folder, usually a repo checkout, with an agent-type.json at its root:
 *
 *   { "agentType": 1, "name": "acme-voice", "label": "Acme Voice", "description": "…", "extends": "jarvis",
 *     "prompts": { "talk": "prompts/talk.md" }, "startPhrases": { "look": "…" }, "model": "…", "overridesSafety": false }
 *
 * `extends` names a built-in type (simple, lola, jarvis; lib/agent-brain.mjs) or another custom type. What a Jarvis-based
 * type may replace is decided by the Jarvis module (resolveConfig): voice parts yes, safety parts only when this host's
 * operator allowed that type (allowSafety in the list below, and overridesSafety in its manifest), protocol parts never.
 *
 * The host's list is ~/.aimaestro/agent-types.json: [{ name, dir, repo?, commit?, allowSafety?, addedAt? }].
 * Server only (reads files); the browser gets the list from GET /api/agent-types.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { AGENT_TYPES, AGENT_TYPE_INFO } from './agent-brain.mjs'

export const MANIFEST = 'agent-type.json'
const NAME_RE = /^[a-z][a-z0-9-]{1,31}$/
const MAX_CHAIN = 8

export const typesFile = (home = os.homedir()) => path.join(home, '.aimaestro', 'agent-types.json')
/** Where types added from a repo are cloned, one folder per type */
export const typesDir = (home = os.homedir()) => path.join(home, '.aimaestro', 'agent-types')

/** The file, if it is inside the folder after links are followed */
function fileInside(dir, file) {
  try {
    const root = fs.realpathSync(dir)
    const real = fs.realpathSync(path.resolve(root, file))
    return real.startsWith(root + path.sep) && fs.statSync(real).isFile() ? real : null
  } catch { return null }
}

/** The folder, if it is inside the type's folder after links are followed */
function dirInside(dir, sub) {
  try {
    const root = fs.realpathSync(dir)
    const real = fs.realpathSync(path.resolve(root, sub))
    return real.startsWith(root + path.sep) && fs.statSync(real).isDirectory() ? real : null
  } catch { return null }
}
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/** What is wrong with a type's manifest, [] when nothing */
export function manifestProblems(m, dir) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return [`${MANIFEST} is not an object`]
  const p = []
  if (m.agentType !== 1) p.push('agentType must be 1')
  if (typeof m.name !== 'string' || !NAME_RE.test(m.name)) p.push('name: 2 to 32 lowercase letters, digits and dashes, starting with a letter')
  else if (AGENT_TYPES.includes(m.name)) p.push(`name: ${m.name} is a built-in type`)
  if (typeof m.extends !== 'string' || !m.extends) p.push('extends: the type it is built on')
  if (m.label !== undefined && typeof m.label !== 'string') p.push('label: text')
  if (m.description !== undefined && typeof m.description !== 'string') p.push('description: text')
  if (m.prompts !== undefined && (typeof m.prompts !== 'object' || Array.isArray(m.prompts))) p.push('prompts: an object of part name to file')
  for (const [part, file] of Object.entries(m.prompts ?? {})) {
    if (typeof file !== 'string' || !fileInside(dir, file)) p.push(`prompts.${part}: a file inside the type's folder`)
  }
  if (m.startPhrases !== undefined && (typeof m.startPhrases !== 'object' || Array.isArray(m.startPhrases) || Object.values(m.startPhrases).some((v) => typeof v !== 'string'))) p.push('startPhrases: an object of text')
  if (m.model !== undefined && typeof m.model !== 'string') p.push('model: text')
  if (m.overridesSafety !== undefined && typeof m.overridesSafety !== 'boolean') p.push('overridesSafety: true or false')
  if (m.skills !== undefined && !Array.isArray(m.skills)) p.push('skills: a list of skill folders')
  const mods = m.requires?.modules
  if (m.requires !== undefined && (typeof m.requires !== 'object' || Array.isArray(m.requires) || !m.requires)) p.push('requires: an object')
  else if (mods !== undefined && (typeof mods !== 'object' || Array.isArray(mods) || !mods || Object.entries(mods).some(([n, v]) => !/^[a-z][a-z0-9-]{1,39}$/.test(n) || !Number.isInteger(v) || v < 1))) p.push('requires.modules: module names to major versions, as { "jarvisbot": 1 }')
  const seen = new Set()
  for (const sk of Array.isArray(m.skills) ? m.skills : []) {
    const name = typeof sk === 'string' ? path.basename(sk) : ''
    const real = typeof sk === 'string' ? dirInside(dir, sk) : null
    if (!real || !fs.existsSync(path.join(real, 'SKILL.md'))) p.push(`skills: ${sk} must be a folder with a SKILL.md inside the type's folder`)
    else if (!SKILL_NAME_RE.test(name)) p.push(`skills: ${name} must be lowercase letters, digits and dashes`)
    else if (seen.has(name)) p.push(`skills: ${name} is listed twice`)
    seen.add(name)
  }
  return p
}

function writeList(list, home) {
  const file = typesFile(home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 2))
  fs.renameSync(`${file}.tmp`, file)
}

function readList(home) {
  try {
    const list = JSON.parse(fs.readFileSync(typesFile(home), 'utf8'))
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

/**
 * The custom types this host has: { name: { name, label, description, extends, base, chain, dir, allowSafety, manifest } }.
 * chain is the type and every custom type under it, the type first. A broken type is left out with a warning.
 */
export function installedTypes(home = os.homedir(), warn = (m) => console.warn(`[AgentTypes] ${m}`)) {
  const raw = {}
  for (const e of readList(home)) {
    if (!e || typeof e.dir !== 'string') continue
    try {
      const m = JSON.parse(fs.readFileSync(path.join(e.dir, MANIFEST), 'utf8'))
      const problems = manifestProblems(m, e.dir)
      if (problems.length) { warn(`${e.name ?? e.dir}: ${problems.join('; ')}`); continue }
      if (m.name !== e.name) { warn(`${e.dir}: its manifest says ${m.name}, the list says ${e.name}`); continue }
      raw[m.name] = { entry: e, manifest: m }
    } catch (err) { warn(`${e.name ?? e.dir}: ${err.message}`) }
  }
  const out = {}
  for (const name of Object.keys(raw)) {
    const chain = []
    let cur = name
    while (!AGENT_TYPES.includes(cur) && raw[cur] && !chain.includes(cur) && chain.length < MAX_CHAIN) { chain.push(cur); cur = raw[cur].manifest.extends }
    if (!AGENT_TYPES.includes(cur)) { warn(`${name}: it is not built on simple, lola or jarvis (extends ${cur}, missing or a loop)`); continue }
    const { entry, manifest } = raw[name]
    out[name] = {
      name, label: manifest.label || name, description: manifest.description || '', extends: manifest.extends, base: cur, chain,
      dir: entry.dir, repo: entry.repo, commit: entry.commit, overridesSafety: manifest.overridesSafety === true,
      // The modules every type in the chain needs (the type closest to the agent wins a version)
      modules: Object.assign({}, ...[...chain].reverse().map((n) => raw[n].manifest.requires?.modules || {})),
      // shortcut: one switch for the whole chain; per-part checks stay in the module (resolveConfig), which knows which parts are safety
      allowSafety: chain.some((n) => raw[n].manifest.overridesSafety === true) && chain.every((n) => raw[n].manifest.overridesSafety !== true || raw[n].entry.allowSafety === true),
      manifest,
    }
  }
  return out
}

/** { 'acme-voice': 'jarvis' }: what agent-brain.mjs's checks take as `installed` */
export function installedBases(types = installedTypes()) {
  return Object.fromEntries(Object.values(types).map((t) => [t.name, t.base]))
}

/** The modules loaded in this server, name to major version; null outside the server (nothing to compare with) */
export function loadedModuleMajors(records = globalThis._modules) {
  if (!Array.isArray(records)) return null
  return Object.fromEntries(records.filter((r) => r.parts && !r.error).map((r) => [r.name, parseInt(String(r.manifest?.version), 10)]))
}

/** The modules a type needs: its built-in base's, then its chain's */
const modulesNeeded = (t) => ({ ...(AGENT_TYPE_INFO[t.base]?.requires?.modules || {}), ...(t.modules || {}) })

/** "jarvisbot 1 (not on this host)" for each needed module this server has not loaded, at that major version */
function missingModules(needed, loaded) {
  if (!loaded) return undefined
  return Object.entries(needed).filter(([n, v]) => loaded[n] !== v).map(([n, v]) => `${n} ${v}${n in loaded ? ` (this host has ${loaded[n]})` : ' (not on this host)'}`)
}

/** Every type for the pickers: the built-ins, then the installed ones (GET /api/agent-types) */
export function typeList(types = installedTypes(), loaded = loadedModuleMajors()) {
  const info = (needed) => ({ requiresModules: needed, missingModules: missingModules(needed, loaded) })
  return [
    ...AGENT_TYPES.map((name) => ({ name, label: AGENT_TYPE_INFO[name].label, description: AGENT_TYPE_INFO[name].hint, base: name, builtIn: true, ...info({ ...(AGENT_TYPE_INFO[name].requires?.modules || {}) }) })),
    ...Object.values(types).map((t) => ({ name: t.name, label: t.label, description: t.description, base: t.base, extends: t.extends, builtIn: false, allowSafety: t.allowSafety, overridesSafety: t.overridesSafety, repo: t.repo, commit: t.commit, ...info(modulesNeeded(t)) })),
  ]
}

/**
 * What the Jarvis module's deps.configFor returns for an agent: the prompt parts, start phrases and model its custom type
 * sets, the type closest to the agent winning. Undefined for a built-in type, or a custom type this host does not have.
 */
export function typeConfigFor(agent, types = installedTypes()) {
  const t = agent?.customType ? types[agent.customType] : null
  if (!t || t.base !== (agent.type || 'simple')) return undefined
  const config = { parts: {}, startPhrases: {}, allowSafety: t.allowSafety }
  for (const name of [...t.chain].reverse()) {
    const { manifest, dir } = types[name]
    for (const [part, file] of Object.entries(manifest.prompts ?? {})) {
      const real = fileInside(dir, file)
      if (real) config.parts[part] = fs.readFileSync(real, 'utf8')
    }
    Object.assign(config.startPhrases, manifest.startPhrases)
    if (manifest.model) config.model = manifest.model
  }
  return config
}

// ---------------------------------------------------------------------------------------------------------------------
// Adding, updating and removing types from a repo. Git runs with argv (never a shell) and never asks for a password: a
// private repo works when this host's git can already read it (SSH key or credential helper).

const execFileP = promisify(execFile)
const git = (args, cwd) => execFileP('git', args, { cwd, timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  .then((r) => r.stdout.trim())
  .catch((err) => { throw new Error((err.stderr || err.message || 'git failed').toString().trim().split('\n').slice(-2).join(' ')) })

export const REPO_RE = /^(https:\/\/|ssh:\/\/|git@)[^\s]+$/
export const REF_RE = /^[\w][\w.\/-]{0,199}$/
const SHA_RE = /^[0-9a-f]{7,40}$/

export class AgentTypeError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}

const entryOf = (name, home) => {
  const e = readList(home).find((x) => x?.name === name)
  if (!e) throw new AgentTypeError(`No agent type named ${name} on this host`, 404)
  return e
}

/** The manifest at a folder, or an AgentTypeError that says what is wrong */
function checkedManifest(dir) {
  let m
  try { m = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8')) } catch { throw new AgentTypeError(`The repo has no readable ${MANIFEST} at its root`) }
  const problems = manifestProblems(m, dir)
  if (problems.length) throw new AgentTypeError(`${MANIFEST}: ${problems.join('; ')}`)
  return m
}

/** Clone a type's repo at a ref (default: its default branch), check it, and add it to this host's list, pinned to that commit */
export async function addTypeFromRepo({ repo, ref } = {}, home = os.homedir(), { allowFileUrl = false } = {}) {
  // allowFileUrl: tests only; the API never sets it, so a request cannot make the host clone its own folders
  if (typeof repo !== 'string' || !(REPO_RE.test(repo.trim()) || (allowFileUrl && /^file:\/\/\/\S+$/.test(repo.trim())))) throw new AgentTypeError('repo must be an https://, ssh:// or git@ address')
  if (ref !== undefined && ref !== '' && (typeof ref !== 'string' || !REF_RE.test(ref))) throw new AgentTypeError('ref must be a branch, tag or commit')
  repo = repo.trim()
  const root = typesDir(home)
  fs.mkdirSync(root, { recursive: true })
  const tmp = fs.mkdtempSync(path.join(root, '.adding-'))
  try {
    await git(['clone', '--quiet', '--', repo, tmp])
    if (ref) await git(['checkout', '--quiet', '--detach', ref], tmp)
    const commit = await git(['rev-parse', 'HEAD'], tmp)
    const m = checkedManifest(tmp)
    if (readList(home).some((e) => e?.name === m.name)) throw new AgentTypeError(`${m.name} is already on this host: update it instead`, 409)
    const dir = path.join(root, m.name)
    if (fs.existsSync(dir)) throw new AgentTypeError(`${dir} already exists; remove it first`, 409)
    fs.renameSync(tmp, dir)
    const entry = { name: m.name, dir, repo, commit, addedAt: new Date().toISOString() }
    writeList([...readList(home), entry], home)
    return entry
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

/** Whether the repo has a newer commit on its default branch, and what changed; nothing is applied */
export async function checkTypeUpdate(name, home = os.homedir()) {
  const e = entryOf(name, home)
  if (!e.repo) throw new AgentTypeError(`${name} was not added from a repo`)
  await git(['fetch', '--quiet', 'origin'], e.dir)
  const latest = (await git(['ls-remote', 'origin', 'HEAD'], e.dir)).split(/\s+/)[0]
  if (!SHA_RE.test(latest || '')) throw new AgentTypeError('could not read the repo\'s default branch')
  const changes = latest === e.commit ? [] : (await git(['log', '--oneline', '--no-decorate', '-n', '20', `${e.commit}..${latest}`], e.dir)).split('\n').filter(Boolean)
  return { name, commit: e.commit, latest, updateAvailable: latest !== e.commit, changes }
}

/** Move a type to a commit (the operator chose it after checkTypeUpdate); a commit whose manifest fails is not applied */
export async function updateTypeTo(name, commit, home = os.homedir()) {
  const e = entryOf(name, home)
  if (!e.repo) throw new AgentTypeError(`${name} was not added from a repo`)
  if (typeof commit !== 'string' || !SHA_RE.test(commit)) throw new AgentTypeError('commit must be a commit id')
  await git(['checkout', '--quiet', '--detach', commit], e.dir)
  try {
    const m = checkedManifest(e.dir)
    if (m.name !== name) throw new AgentTypeError(`that commit renames the type to ${m.name}`)
  } catch (err) {
    await git(['checkout', '--quiet', '--detach', e.commit], e.dir).catch(() => {})
    throw err
  }
  const full = await git(['rev-parse', 'HEAD'], e.dir)
  writeList(readList(home).map((x) => (x?.name === name ? { ...x, commit: full, updatedAt: new Date().toISOString() } : x)), home)
  return { ...e, commit: full }
}

/** The operator's switch: may this type replace the safety parts it asks to (overridesSafety)? */
export function setTypeAllowSafety(name, allow, home = os.homedir()) {
  if (typeof allow !== 'boolean') throw new AgentTypeError('allowSafety must be true or false')
  entryOf(name, home)
  writeList(readList(home).map((x) => (x?.name === name ? { ...x, allowSafety: allow } : x)), home)
  return { name, allowSafety: allow }
}

/** Take a type off this host. Its folder is deleted only when AI Maestro cloned it; its agents run as their base type */
export function removeType(name, home = os.homedir()) {
  const e = entryOf(name, home)
  writeList(readList(home).filter((x) => x?.name !== name), home)
  const root = path.resolve(typesDir(home))
  if (path.resolve(e.dir).startsWith(root + path.sep)) fs.rmSync(e.dir, { recursive: true, force: true })
  return { name, removed: true }
}

// ---------------------------------------------------------------------------------------------------------------------
// Skills a type ships. Each is copied into the agent's folder (.claude/skills/<name>/, where Claude Code reads project
// skills) with a marker file. Only folders with the marker are ever replaced or removed: a skill the agent or its
// person made is never touched, even when it has the same name (then the type's copy is skipped).

export const SKILL_MARKER = '.aimaestro-agent-type'

/** Install the skills of the agent's custom type and its chain, and take away the ones an earlier type installed */
export function applyTypeSkills(agent, types = installedTypes()) {
  const wd = agent?.workingDirectory || agent?.sessions?.[0]?.workingDirectory
  const out = { installed: [], removed: [], skipped: [] }
  if (!wd || !path.isAbsolute(wd) || !fs.existsSync(wd)) return out
  const root = path.join(wd, '.claude', 'skills')
  const t = agent.customType ? types[agent.customType] : null
  const wanted = new Map() // skill name -> { src, type, commit }, the type closest to the agent winning
  if (t && t.base === (agent.type || 'simple')) {
    for (const name of [...t.chain].reverse()) {
      const x = types[name]
      for (const sk of x.manifest.skills ?? []) {
        const src = dirInside(x.dir, sk)
        if (src) wanted.set(path.basename(sk), { src, type: name, commit: x.commit ?? null })
      }
    }
  }
  const markerOf = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, SKILL_MARKER), 'utf8')) } catch { return null } }
  // Skills from a type the agent no longer has
  for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const dir = path.join(root, name)
    if (!wanted.has(name) && markerOf(dir)) { fs.rmSync(dir, { recursive: true, force: true }); out.removed.push(name) }
  }
  for (const [name, w] of wanted) {
    const dest = path.join(root, name)
    if (fs.existsSync(dest) && !markerOf(dest)) { out.skipped.push(name); continue }
    fs.rmSync(dest, { recursive: true, force: true })
    fs.mkdirSync(root, { recursive: true })
    // Links are not copied: a type cannot point an agent at files outside its own repo
    fs.cpSync(w.src, dest, { recursive: true, filter: (p) => !fs.lstatSync(p).isSymbolicLink() && path.basename(p) !== '.git' })
    fs.writeFileSync(path.join(dest, SKILL_MARKER), JSON.stringify({ type: w.type, commit: w.commit }) + '\n')
    out.installed.push(name)
  }
  return out
}
