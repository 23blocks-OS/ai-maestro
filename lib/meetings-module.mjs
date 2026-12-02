/**
 * The live meeting room (F108, its coach and presence) is not in this repo: it comes from a private module a host may
 * have, an aimaestro-meetings checkout. Without it there is no /meet page and agents are never held for a meeting.
 * Contract: the module exports `apiVersion` (MEETINGS_API) and `async createParts(deps)`, which returns
 * { handleRequest, say, deviceOps, start } (types/globals.d.ts PrivateParts). deps: `app(rel)` imports one of this
 * checkout's files by its path (lib/..., services/...), and `appDir` is the checkout.
 */
import os from 'os'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { loadOptionalModule } from './jarvis-module.mjs'

export const MEETINGS_API = 1

const APP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

export function meetingsModulePath(env = process.env, home = os.homedir()) {
  return env.AIMAESTRO_MEETINGS_MODULE || path.join(home, '.aimaestro', 'modules', 'meetings', 'index.mjs')
}

/** The module's parts, or null with the reason (no module on this host is not an error) */
export async function createMeetingsParts(file = meetingsModulePath(), appDir = APP_DIR) {
  const { module, why } = await loadOptionalModule(file, MEETINGS_API, 'meetings module')
  if (!module) return { parts: null, why }
  const app = (rel) => import(/* webpackIgnore: true */ pathToFileURL(path.join(appDir, rel)).href)
  return { parts: await module.createParts({ app, appDir }), why: '' }
}
