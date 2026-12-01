/**
 * An agent's Claude sign-in as environment variables: the one mapping for every way AI Maestro starts Claude Code.
 * The terminal launchers (scripts/aim-launch.sh, scripts/windows/aim-launch.mjs) must set the same names; the
 * test tests/agent-credential-env.test.ts reads both and fails when they drift.
 * No secret value is ever logged: AIM_CREDENTIAL_REF is the vault name or the folder.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile, execFileSync } from 'child_process'
import { fileURLToPath } from 'url'

/** Variables that decide which account Claude Code signs in with; cleared before an agent's own credential is set */
export const AUTH_VARS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'CLAUDE_CONFIG_DIR']

/** The variable that carries the secret, per credential kind */
export const SECRET_VAR = { 'oauth-token': 'CLAUDE_CODE_OAUTH_TOKEN', 'api-key': 'ANTHROPIC_API_KEY', gateway: 'ANTHROPIC_AUTH_TOKEN' }

/**
 * The env for a credential. `secret` is the value read from the vault (unused for config-dir). Returns null when the
 * setting is incomplete or the secret is empty, so the caller falls back to the computer's login.
 */
export function credentialEnv(credential, secret) {
  const kind = credential?.kind
  const ref = kind === 'config-dir' ? credential.dir : credential?.secret
  if (!ref) return null
  // The hook reports these back: the live credential check on the agent card
  const env = { AIM_CREDENTIAL_VIA: kind, AIM_CREDENTIAL_REF: ref }
  if (kind === 'config-dir') return { ...env, CLAUDE_CONFIG_DIR: credential.dir }
  const value = String(secret ?? '').replace(/\s+/g, '') // a pasted token can carry spaces or line breaks
  if (!SECRET_VAR[kind] || !value) return null
  env[SECRET_VAR[kind]] = value
  if (kind === 'gateway') {
    if (!credential.baseUrl) return null
    env.ANTHROPIC_BASE_URL = credential.baseUrl
    if (credential.model) env.ANTHROPIC_MODEL = credential.model
  }
  return env
}

const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts')

/**
 * Claude Code reads a config folder's settings.json and skills/, not ~/.claude: put the AI Maestro hook and skills
 * there, as the terminal launcher does. Returns what failed (empty when all went well); never throws.
 */
export async function prepareConfigDir(dir, run = runBash) {
  const failed = []
  for (const [script, args, what] of [
    ['claude-hooks/install-hooks.sh', ['-y', '--claude-config-dir', dir], 'add the AI Maestro hook'],
    ['sync-agent-skills.sh', [dir], 'copy the AI Maestro skills'],
  ]) {
    try { await run(path.join(SCRIPTS, script), args) } catch { failed.push(what) }
  }
  return failed
}

function runBash(script, args) {
  return new Promise((resolve, reject) => execFile('bash', [script, ...args], { timeout: 60_000 }, err => err ? reject(err) : resolve()))
}

/** The plain-file token for servers that cannot reach the login (B020: outside the vault) */
export const HEADLESS_TOKEN_FILE = path.join(os.homedir(), '.aimaestro', 'claude-oauth-token')

let loginCache = null
/**
 * Can Claude Code started by this server use the computer's own login? On macOS the login is in the Keychain, which
 * only a process in the user's login session (launchd manager "Aqua") can read; elsewhere it is ~/.claude/.credentials.json.
 */
/** @param {{ platform?: string, managerName?: string, home?: string }} [opts] */
export function loginReachable({ platform = process.platform, managerName = undefined, home = os.homedir() } = {}) {
  if (platform === 'darwin') {
    if (managerName === undefined) {
      if (loginCache !== null) return loginCache
      try { managerName = execFileSync('launchctl', ['managername'], { encoding: 'utf-8', timeout: 3000 }).trim() } catch { managerName = '' }
      return (loginCache = managerName === 'Aqua')
    }
    return managerName === 'Aqua'
  }
  return fs.existsSync(path.join(home, '.claude', '.credentials.json'))
}

/** Use the headless token file only when the login is out of reach, or when AIMAESTRO_USE_TOKEN_FILE=1 asks for it */
/** @param {Record<string, string | undefined>} [env] */
export function headlessTokenFileAllowed(env = process.env, reachable = loginReachable) {
  return env.AIMAESTRO_USE_TOKEN_FILE === '1' || !reachable()
}
