/**
 * F162: an agent type's parts (the Jarvis cerebellum) in the agent's own machine, beside its session, with no AI Maestro
 * here. The module is the same one a host loads (docs/SPEC-MODULES.md): it exports createParts(host) and uses only
 * host.agentParts. This file builds that object with the keys of lib/jarvis-deps.mjs (tests/agent-container-parts.test.ts
 * holds them equal). What needs this machine (the login, the transcript, the packages) is here; what needs a host (the
 * devices, the voice, the calls, the agent's status and chat) is a call to the managing host, as this agent.
 */
import fs from 'fs'
import path from 'path'
import { relayNote } from './device-relay.mjs'

const WARMTH = ['when-used', 'always']

/** false, 'when-used' or 'always', as lib/agent-brain.mjs cerebellumOf */
export function cerebellumOf(agent) {
  return agent?.type === 'jarvis' && WARMTH.includes(agent.brain?.cerebellum) ? agent.brain.cerebellum : false
}

/**
 * The module that provides the Jarvis parts in `dir` (one folder per module, each with aimaestro-module.json):
 * { name, folder, entry }, or { why } when there is none. Only the manifest fields this needs are checked; the entry
 * must stay inside its folder.
 */
export function findPartsModule(dir) {
  let names
  try { names = fs.readdirSync(dir).sort() } catch { return { why: `no modules folder at ${dir}` } }
  for (const name of names) {
    const folder = path.join(dir, name)
    let m
    try { m = JSON.parse(fs.readFileSync(path.join(folder, 'aimaestro-module.json'), 'utf8')) } catch { continue }
    if (m?.module !== 1 || m.requires?.hostApi !== 1 || !Array.isArray(m.provides?.agentTypeParts) || !m.provides.agentTypeParts.includes('jarvis')) continue
    if (typeof m.entry !== 'string' || !m.entry) continue
    const entry = path.resolve(folder, m.entry)
    if (!entry.startsWith(folder + path.sep)) continue
    return { name: typeof m.name === 'string' ? m.name : name, folder, entry }
  }
  return { why: `no module in ${dir} provides the Jarvis parts` }
}

/**
 * The host object for createParts(host).
 *   call(op, args)       POST /api/agents/<id>/parts on the managing host; resolves with its value
 *   env()                the environment a model process runs with (this machine's login)
 *   transcriptPath(agent), configOf(agent), dataDir, log
 */
export function buildPartsHost({ name, call, env, transcriptPath, configOf, dataDir, log = console }) {
  const tag = `[${name}]`
  const ask = (op) => (...args) => call(op, args)
  // Nobody waits for these: a host that cannot be reached must not end this process with an unhandled rejection
  const tell = (op) => (...args) => { call(op, args).catch((err) => log.warn(tag, `${op} did not reach the host: ${err.message}`)) }
  return {
    apiVersion: 1,
    name,
    dataDir: () => { fs.mkdirSync(dataDir, { recursive: true }); return dataDir },
    log: { info: (...a) => log.log(tag, ...a), warn: (...a) => log.warn(tag, ...a), error: (...a) => log.error(tag, ...a) },
    agentParts: {
      cerebellumOf, relayNote,
      // From the agent server's own node_modules (the image installs the Agent SDK and zod there)
      importPackage: (pkg) => import(pkg),
      // The login of this machine is the agent's: nothing to load
      agentEnv: { ready: () => true, prepare: async () => {}, env: () => env() },
      configFor: (agent) => configOf(agent),
      say: (...args) => call('say', args).catch((err) => { log.warn(tag, `say did not reach the host: ${err.message}`); return { played: false } }),
      prefetch: tell('prefetch'),
      turnDone: tell('turnDone'),
      partStatus: tell('partStatus'),
      log: tell('log'),
      transcriptPath: (agent) => transcriptPath(agent),
      device: { look: ask('look'), show: ask('show'), showImage: ask('showImage'), express: ask('express'), health: ask('health'), listen: ask('listen') },
    },
  }
}
