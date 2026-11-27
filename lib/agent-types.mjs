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
import { AGENT_TYPES, AGENT_TYPE_INFO } from './agent-brain.mjs'

export const MANIFEST = 'agent-type.json'
const NAME_RE = /^[a-z][a-z0-9-]{1,31}$/
const MAX_CHAIN = 8

export const typesFile = (home = os.homedir()) => path.join(home, '.aimaestro', 'agent-types.json')

/** The file, if it is inside the folder after links are followed */
function fileInside(dir, file) {
  try {
    const root = fs.realpathSync(dir)
    const real = fs.realpathSync(path.resolve(root, file))
    return real.startsWith(root + path.sep) && fs.statSync(real).isFile() ? real : null
  } catch { return null }
}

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
  return p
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
      dir: entry.dir,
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

/** Every type for the pickers: the built-ins, then the installed ones (GET /api/agent-types) */
export function typeList(types = installedTypes()) {
  return [
    ...AGENT_TYPES.map((name) => ({ name, label: AGENT_TYPE_INFO[name].label, description: AGENT_TYPE_INFO[name].hint, base: name, builtIn: true })),
    ...Object.values(types).map((t) => ({ name: t.name, label: t.label, description: t.description, base: t.base, extends: t.extends, builtIn: false, allowSafety: t.allowSafety })),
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
