/**
 * An agent's type and its brain parts, read in one place (plain JS: server.mjs and the speaking side read it too).
 *
 *   simple  one session: the agent's program in its terminal. Missing type means simple.
 *   lola    one session that runs the lolabot framework (its brain folder, memory and habits); AI Maestro runs it like simple.
 *   jarvis  a composite agent: the main session plus brain parts beside it (jarvisbot docs/aimaestro/AGENT-BRAIN.md, private).
 *           brain.cerebellum: the fast part that talks at the agent's devices, 'when-used' or 'always' warm.
 */

export const AGENT_TYPES = ['simple', 'lola', 'jarvis']
export const CEREBELLUM_WARMTH = ['when-used', 'always']

/** Names and one-line hints for the type pickers (wizard, profile) */
export const AGENT_TYPE_INFO = {
  simple: { label: 'Simple', hint: 'One session: the agent you know' },
  lola: { label: 'Lola', hint: 'One session on the lolabot framework' },
  // requires.modules: the AI Maestro Modules a type's code lives in (docs/SPEC-MODULES.md); without one the agent runs, slower
  jarvis: { label: 'Jarvis', hint: 'The session plus a cerebellum, a fast voice at its devices', requires: { modules: { jarvisbot: 1 } } },
}

/**
 * Custom types (lib/agent-types.mjs) are built on one of these. `installed` maps each custom type this host has to its
 * built-in base ({ 'acme-voice': 'jarvis' }); the browser passes nothing. An agent of a custom type is stored as its base plus
 * customType, so a host without that type still runs it as the base.
 */
const baseOf = (type, installed = {}) => (AGENT_TYPES.includes(type) ? type : installed[type])

/** Why a requested type (and brain) is refused, or null. Used by every create path and the update path */
export function typeProblem(type, brain, installed = {}) {
  if (type !== undefined && !baseOf(type, installed)) return `type must be one of: ${[...AGENT_TYPES, ...Object.keys(installed)].join(', ')}`
  if (brain !== undefined && (baseOf(type, installed) !== 'jarvis' || typeof brain !== 'object' || !CEREBELLUM_WARMTH.includes(brain?.cerebellum))) {
    return `brain needs a Jarvis type and brain.cerebellum ${CEREBELLUM_WARMTH.map(w => `'${w}'`).join(' or ')}`
  }
  return null
}

/** Docker and cloud agents: a Jarvis agent's parts expect a terminal session on a host, so no Jarvis-based type for now */
export function containerTypeProblem(type, installed = {}) {
  return typeProblem(type, undefined, installed) ?? (baseOf(type, installed) === 'jarvis' ? 'Jarvis agents run in a terminal session on a host for now; use simple or lola' : null)
}

/** The type fields to store on an agent: unknown types store nothing, a Jarvis-based agent always gets a cerebellum setting */
export function typeFields(type, brain, installed = {}) {
  const base = baseOf(type, installed) ?? 'simple'
  const custom = AGENT_TYPES.includes(type) || !installed[type] ? {} : { customType: type }
  if (base === 'simple') return custom
  if (base !== 'jarvis') return { type: base, ...custom }
  return { type: base, ...custom, brain: { cerebellum: CEREBELLUM_WARMTH.includes(brain?.cerebellum) ? brain.cerebellum : 'when-used' } }
}

export function agentType(agent) {
  return AGENT_TYPES.includes(agent?.type) ? agent.type : 'simple'
}

/** false, 'when-used' or 'always'. Only a Jarvis agent has parts */
export function cerebellumOf(agent) {
  if (agentType(agent) !== 'jarvis') return false
  const c = agent.brain?.cerebellum
  return CEREBELLUM_WARMTH.includes(c) ? c : false
}

/** The old switch (experiments.speakingSide, before 0.106.290) becomes the type and its part. True when it changed the agent */
export function migrateExperiments(agent) {
  const side = agent?.experiments?.speakingSide
  if (!agent?.experiments) return false
  if (side && !agent.type) {
    agent.type = 'jarvis'
    agent.brain = { ...agent.brain, cerebellum: side === 'always' ? 'always' : 'when-used' }
  }
  delete agent.experiments
  return true
}
