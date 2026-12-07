// F136: attach the OSC 7501 reader to each local agent whose program reports its status unasked (Codex today).
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { tmux } from './tmux-safe.mjs'
import { pipePaneArgs, reportsUnasked } from './osc7501.mjs'

const READER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'osc7501-reader.mjs')

export async function attachStatusReaders(registryPath = path.join(os.homedir(), '.aimaestro', 'agents', 'registry.json')) {
  let agents
  try { agents = JSON.parse(fs.readFileSync(registryPath, 'utf8')) } catch { return 0 }
  let attached = 0
  for (const a of agents) {
    const name = a.name || a.alias
    if (!name || a.deletedAt || !reportsUnasked(a.program)) continue
    try { await tmux(pipePaneArgs(name, process.execPath, READER, process.env.PORT || 23000)); attached++ } catch { /* no session, or not a valid name */ }
  }
  return attached
}
