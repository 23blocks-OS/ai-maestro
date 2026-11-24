/**
 * The Jarvis agent type's parts (the cerebellum) are not in this repo: they come from a private module that a host may
 * have, a jarvisbot checkout. Without it, a Jarvis agent answers at its devices through its main session, like a Lola
 * agent. Contract: the module exports `apiVersion` (JARVIS_API) and `createSpeakingSides(deps)`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'

export const JARVIS_API = 1

export function jarvisModulePath(env = process.env, home = os.homedir()) {
  return env.AIMAESTRO_JARVIS_MODULE || path.join(home, '.aimaestro', 'modules', 'jarvisbot', 'aimaestro', 'index.mjs')
}

export function jarvisModulePresent(file = jarvisModulePath()) {
  return fs.existsSync(file)
}

/** The module, or null with the reason: not on this host, the wrong apiVersion, or it failed to load */
export async function loadJarvisModule(file = jarvisModulePath()) {
  if (!jarvisModulePresent(file)) return { module: null, why: `no Jarvis module at ${file}` }
  try {
    const loaded = await import(pathToFileURL(file).href)
    if (loaded.apiVersion !== JARVIS_API) return { module: null, why: `the Jarvis module at ${file} is apiVersion ${loaded.apiVersion}, this AI Maestro needs ${JARVIS_API}` }
    if (typeof loaded.createSpeakingSides !== 'function') return { module: null, why: `the Jarvis module at ${file} has no createSpeakingSides` }
    return { module: loaded, why: '' }
  } catch (err) {
    return { module: null, why: `the Jarvis module at ${file} failed to load: ${err?.message}` }
  }
}
