/**
 * The token of an agent that runs in a container (agent-container/agent-server.js). One random token per agent,
 * kept in a file in the agent's own folder, ~/.aimaestro/agents/<agent id>/agent-token (mode 0600), never in the
 * registry. That folder is mounted into the container, which reads the file through AGENT_TOKEN_FILE.
 *
 * The host presents the token when it opens the agent's terminal (server.mjs), and the heartbeat route checks it
 * for an agent that has one (app/api/agents/[id]/heartbeat/route.ts). Comparison: sameToken, lib/access-token.mjs.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Path of the agent's token file, or null for an id that is not a plain id */
export function agentTokenFile(agentId, home = os.homedir()) {
  if (typeof agentId !== 'string' || !SAFE_ID.test(agentId)) return null
  return path.join(home, '.aimaestro', 'agents', agentId, 'agent-token')
}

/** The agent's token, or '' when it has none */
export function readAgentToken(agentId, home = os.homedir()) {
  const file = agentTokenFile(agentId, home)
  if (!file) return ''
  try { return fs.readFileSync(file, 'utf8').split('\n')[0].trim() } catch { return '' }
}

/**
 * Make a new random token for the agent and write its file (0600); returns the token.
 *
 * The container reads the file as its own user (uid 1000 in the image). A host running as root gives the file to
 * that uid (`ownerUid`). Any other host keeps it as its own user, which works when the host user's uid is the
 * container's, the same condition the other mounts in this folder already need (the container writes its AMP keys
 * there); on a mismatch the agent server cannot read the token and refuses to start rather than run open.
 * @param {string} agentId
 * @param {string} [home]
 * @param {{ ownerUid?: number }} [opts]
 */
export function createAgentToken(agentId, home = os.homedir(), { ownerUid } = {}) {
  const file = agentTokenFile(agentId, home)
  if (!file) throw new Error('unsafe agent id')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const token = crypto.randomBytes(32).toString('hex')
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 })
  fs.chmodSync(file, 0o600)
  if (typeof ownerUid === 'number' && typeof process.getuid === 'function' && process.getuid() === 0) {
    fs.chownSync(file, ownerUid, -1)
  }
  return token
}
