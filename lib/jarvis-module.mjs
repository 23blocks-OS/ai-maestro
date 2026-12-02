/**
 * The Jarvis agent type's parts (the cerebellum) are not in this repo: they come from a private module that a host may
 * have, a jarvisbot checkout. Without it, a Jarvis agent answers at its devices through its main session, like a Lola
 * agent. Contract: the module exports `apiVersion` (JARVIS_API) and `async createParts(deps)`, where deps holds AI Maestro's
 * general services only (packages by name, the environment to run a model as an agent, devices, voice); which packages
 * the parts use, and how, stays in the module.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'

export const JARVIS_API = 2

export function jarvisModulePath(env = process.env, home = os.homedir()) {
  return env.AIMAESTRO_JARVIS_MODULE || path.join(home, '.aimaestro', 'modules', 'jarvisbot', 'aimaestro', 'index.mjs')
}

export function jarvisModulePresent(file = jarvisModulePath()) {
  return fs.existsSync(file)
}

/** The module, or null with the reason: not on this host, the wrong apiVersion, or it failed to load */
export async function loadJarvisModule(file = jarvisModulePath()) {
  return loadOptionalModule(file, JARVIS_API, 'Jarvis module')
}

/** Any optional module with the same contract (apiVersion, createParts): Jarvis here, meetings in lib/meetings-module.mjs */
export async function loadOptionalModule(file, api, label) {
  if (!fs.existsSync(file)) return { module: null, why: `no ${label} at ${file}` }
  try {
    const loaded = await import(/* webpackIgnore: true */ pathToFileURL(file).href)
    if (loaded.apiVersion !== api) return { module: null, why: `the ${label} at ${file} is apiVersion ${loaded.apiVersion}, this AI Maestro needs ${api}` }
    if (typeof loaded.createParts !== 'function') return { module: null, why: `the ${label} at ${file} has no createParts` }
    return { module: loaded, why: '' }
  } catch (err) {
    return { module: null, why: `the ${label} at ${file} failed to load: ${err?.message}` }
  }
}
