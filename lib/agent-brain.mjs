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
