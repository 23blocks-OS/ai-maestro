/**
 * Agents Transfer Service
 *
 * Business logic for agent export, import, and transfer operations.
 * Routes are thin wrappers that call these functions.
 */

import { typeFields } from '@/lib/agent-brain.mjs'
import { deletedAmpDirOf, getAgent, getAgentByAlias, getAgentByName, getAgentSkills, loadAgents, saveAgents, folderOwner, folderTakenMessage, dropAgentDevices, nameTakenElsewhere } from '@/lib/agent-registry'
import { getSkillById } from '@/lib/marketplace-skills'
import { isRemoteAgent } from '@/lib/remote-agent-client'

export const REMOTE_EXPORT_REFUSED = 'A remote agent lives in its own machine and cannot be exported or transferred. Move or copy that machine instead.'
import { saveKeyPair, calculateFingerprint, getKeysDir } from '@/lib/amp-keys'
import { checkKnownKey } from '@/lib/amp-known-keys'
import { isRevokedForGood, endDeregistration } from '@/lib/amp-revocation'
import { getOrganization } from '@/lib/hosts-config'
import { updateIndex, removeFromIndex } from '@/lib/amp-inbox-writer'
import { claudeProjectFolders, encodeClaudeProjectDir } from '@/lib/claude-projects'
import { seal, openSealed, takeSealKey, ed25519PublicHex, ed25519PublicHexOfPrivate, proveKeyInstalled, checkKeyProof, type SealedBox } from '@/lib/transfer-seal'
import { getSelfHost, getSelfHostId, getHostById, isSelfHost } from '@/lib/hosts-config'
import { loadDirectory, saveDirectory, writeLocal, entryKey } from '@/lib/mesh-directory'
import { isSafeAgentId } from '@/lib/safe-ids'
import { listSchedulesByAgent, addAgentSchedules, deleteSchedulesByAgent } from '@/lib/schedule-registry'
import { getRuntime } from '@/lib/agent-runtime'
import { unloadAgent } from '@/services/agents-core-service'
import { computeSessionName } from '@/types/agent'
import archiver from 'archiver'
import yauzl from 'yauzl'
import fs from 'fs'
import { pipeline } from 'stream/promises'
import { Transform } from 'stream'
import path from 'path'
import os from 'os'
import { v4 as uuidv4 } from 'uuid'
import { execSync, execFileSync } from 'child_process'
import type { Agent, Repository } from '@/types/agent'
import type { AgentExportManifest, AgentImportOptions, AgentImportResult, PortableRepository, RepositoryImportResult } from '@/types/portable'
import { agentParty, governanceCheck } from '@/lib/policy-check'
import { pauseExternalPull, resumeExternalPull } from '@/lib/external-pull'
import { policyDeniedResult, type PolicyParty } from '@/lib/policy'
import { type ServiceResult, notFound, missingField, invalidField, invalidRequest, operationFailed, isServiceError, serviceError } from '@/services/service-errors'
import { importedMcp } from '@/services/agent-mcp-service'
import { planEstate, tarEntries, estatePathRefusal, estateReportLines, ESTATE_FILE, ESTATE_PACKAGE_DIR, type EstatePlan } from '@/lib/agent-estate'

// ── Constants ───────────────────────────────────────────────────────────────

const VERSION_FILE = path.join(process.cwd(), 'version.json')
const AIMAESTRO_DIR = path.join(os.homedir(), '.aimaestro')
const AGENTS_DIR = path.join(AIMAESTRO_DIR, 'agents')
const MESSAGES_DIR = path.join(AIMAESTRO_DIR, 'messages')
const AMP_AGENTS_DIR = path.join(os.homedir(), '.agent-messaging', 'agents')
const CLAUDE_PROJECTS_DIR = () => path.join(os.homedir(), '.claude', 'projects')
/** The most a transfer carries of the working folder, without the excluded folders. */
const WORKING_FOLDER_CAP = 2 * 1024 * 1024 * 1024
/** Rebuilt from package.json / the build on the other side; never the work itself. */
const TAR_EXCLUDES = ['node_modules', '.next']

export interface TransferRequest {
  /** A peer in hosts.json; the agent goes to its URL */
  targetHostId: string
  /** Ignored: a request cannot choose where the agent's key goes */
  targetHostUrl?: string
  mode: 'move' | 'clone'
  newAlias?: string
  cloneRepositories?: boolean
  /** Carry the working folder's files (default true). false: only the git clone, when cloneRepositories is set. */
  workingFolder?: boolean
}

export interface TransferResult {
  success: boolean
  mode: string
  newAgentId?: string
  newAlias?: string
  targetHost: string
  warning?: string
  importResult?: AgentImportResult
}

export interface TranscriptExportRequest {
  format: string
  sessionId?: string
  startDate?: string
  endDate?: string
  includeMetadata?: boolean
}

export interface ExportZipResult {
  /** The zip on disk, in a temp folder of its own: send it, then removeExport(filePath). */
  filePath: string
  size: number
  filename: string
  agentId: string
  agentName: string
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function getAIMaestroVersion(): string {
  try {
    const data = fs.readFileSync(VERSION_FILE, 'utf-8')
    const { version } = JSON.parse(data)
    return version || '0.15.0'
  } catch {
    return '0.15.0'
  }
}

function countJsonFiles(dirPath: string): number {
  try {
    if (!fs.existsSync(dirPath)) return 0
    const files = fs.readdirSync(dirPath)
    return files.filter(f => f.endsWith('.json')).length
  } catch {
    return 0
  }
}

function readJsonFile(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf-8')) } catch { return null }
}

function readTextFile(file: string): string | null {
  try { return fs.readFileSync(file, 'utf-8') } catch { return null }
}

/** Bytes in a folder without TAR_EXCLUDES, `skip` (relative paths) and symlinks; stops counting once past `stopAt`. */
function folderSize(dir: string, stopAt: number, skip: string[] = []): number {
  let total = 0
  const walk = (d: string) => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (total > stopAt) return
      if (TAR_EXCLUDES.includes(e.name)) continue
      const full = path.join(d, e.name)
      if (skip.includes(path.relative(dir, full))) continue
      if (e.isDirectory()) walk(full)
      else if (e.isFile()) { try { total += fs.statSync(full).size } catch { /* gone */ } }
    }
  }
  walk(dir)
  return total
}

/** The real path of `p`, also when its end does not exist yet (symlinks in the part that exists are followed). */
function realPathOf(p: string): string {
  const abs = path.resolve(p)
  if (fs.existsSync(abs)) return fs.realpathSync(abs)
  const parent = path.dirname(abs)
  return parent === abs ? abs : path.join(realPathOf(parent), path.basename(abs))
}

/** A folder under this user's home and not inside a dot-folder (~/.ssh, ~/.config, ~/.aimaestro ...). */
export function isOrdinaryHomeFolder(dir: string, home: string = os.homedir()): boolean {
  const realHome = realPathOf(home), real = realPathOf(dir)
  if (!isInsideDir(realHome, real)) return false
  return !path.relative(realHome, real).split(path.sep).some(seg => seg.startsWith('.'))
}

/**
 * Unpack a working-folder tar into a missing or empty folder. tar (bsdtar and GNU) refuses absolute and ".." member
 * names; bsdtar also refuses to extract through a symlink, and GNU tar creates risky symlinks last. After the unpack,
 * a symlink whose target is absolute, has a ".." segment, or does not resolve is refused, since its meaning can change
 * once later files exist (`s -> .` with `a -> s/../x` reads as <dir>/x but is <parent>/x); then everything written
 * is removed and this throws.
 */
function unpackWorkingFolder(tarPath: string, dir: string): void {
  const created = !fs.existsSync(dir)
  fs.mkdirSync(dir, { recursive: true })
  try {
    execFileSync('tar', ['-xf', tarPath, '--no-same-owner', '--no-same-permissions', '-C', dir], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 600000 })
    const root = fs.realpathSync(dir)
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name)
        if (e.isSymbolicLink()) {
          const target = fs.readlinkSync(full)
          let real = ''
          try { real = fs.realpathSync(full) } catch { /* dangling: refused below */ }
          if (path.isAbsolute(target) || target.split(/[\\/]/).includes('..') || !real || (real !== root && !isInsideDir(root, real))) {
            throw new Error(`the symlink ${path.relative(root, full)} -> ${target} can lead outside the folder`)
          }
        } else if (e.isDirectory()) walk(full)
      }
    }
    walk(root)
  } catch (error) {
    if (created) fs.rmSync(dir, { recursive: true, force: true })
    else for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true })
    throw error
  }
}

/** Write a folder with 0700 folders and 0600 files (the AMP dir holds the agent's private key). */
function copyPrivate(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 })
  fs.chmodSync(dest, 0o700)
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dest, e.name)
    if (e.isDirectory()) copyPrivate(s, d)
    else if (e.isFile()) { fs.copyFileSync(s, d); fs.chmodSync(d, 0o600) }
  }
}

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

function detectGitRepo(dirPath: string): PortableRepository | null {
  try {
    const gitDir = path.join(dirPath, '.git')
    if (!fs.existsSync(gitDir)) {
      return null
    }

    let remoteUrl = ''
    try {
      remoteUrl = execSync('git config --get remote.origin.url', {
        cwd: dirPath,
        encoding: 'utf-8',
        timeout: 5000
      }).trim()
    } catch {
      // No remote configured
    }

    if (!remoteUrl) {
      return null
    }

    let defaultBranch = 'main'
    try {
      // argv, no shell (there is no /bin/bash on Windows); -q: no message and exit 1 when there is no origin HEAD
      let remoteBranch = ''
      try {
        remoteBranch = execFileSync('git', ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'], {
          cwd: dirPath, encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
      } catch { /* no origin HEAD */ }
      if (remoteBranch) {
        defaultBranch = remoteBranch.replace('refs/remotes/origin/', '')
      } else {
        defaultBranch = execSync('git rev-parse --abbrev-ref HEAD', {
          cwd: dirPath,
          encoding: 'utf-8',
          timeout: 5000
        }).trim()
      }
    } catch {
      // Use default
    }

    const name = path.basename(dirPath) || path.basename(remoteUrl.replace(/\.git$/, ''))

    return {
      name,
      remoteUrl,
      defaultBranch,
      isPrimary: true,
      originalPath: dirPath
    }
  } catch (error) {
    console.error(`Error detecting git repo for ${dirPath}:`, error)
    return null
  }
}

const BRANCH_RE = /^[A-Za-z0-9._/-]{1,200}$/

/** A branch name that cannot be read as an option or climb out of refs (B010). */
export function isSafeGitBranch(branch: unknown): branch is string {
  return typeof branch === 'string' && BRANCH_RE.test(branch) && !branch.startsWith('-') && !branch.includes('..')
}

/**
 * Remote URLs from an imported manifest are untrusted. Allow https, http, ssh and
 * scp-like `git@host:path`; no spaces or control characters, no leading hyphen.
 */
export function isSafeGitRemoteUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048) return false
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return false
  if (/^(https?|ssh):\/\/[^/\s]+/i.test(url)) return true
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s:][^\s]*$/.test(url) && !url.startsWith('-')
}

/** The name-derived default clone target must stay inside its parent. */
export function isInsideDir(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function cloneRepository(
  repo: PortableRepository,
  targetPath: string
): RepositoryImportResult {
  try {
    const branch = repo.defaultBranch || 'main'
    if (!isSafeGitBranch(branch)) {
      return { name: repo.name, remoteUrl: repo.remoteUrl, status: 'failed', localPath: targetPath, error: 'Refusing to clone: unsafe branch name' }
    }
    if (!isSafeGitRemoteUrl(repo.remoteUrl)) {
      return { name: repo.name, remoteUrl: repo.remoteUrl, status: 'failed', localPath: targetPath, error: 'Refusing to clone: unsupported or unsafe remote URL' }
    }
    if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) {
      return { name: repo.name, remoteUrl: repo.remoteUrl, status: 'failed', localPath: targetPath, error: 'Refusing to clone: target path must be absolute' }
    }

    if (fs.existsSync(targetPath)) {
      const gitDir = path.join(targetPath, '.git')
      if (fs.existsSync(gitDir)) {
        try {
          const existingRemote = execSync('git config --get remote.origin.url', {
            cwd: targetPath,
            encoding: 'utf-8',
            timeout: 5000
          }).trim()

          if (existingRemote === repo.remoteUrl) {
            return {
              name: repo.name,
              remoteUrl: repo.remoteUrl,
              status: 'exists',
              localPath: targetPath
            }
          }
        } catch {
          // Not a valid git repo or no remote
        }
      }
      return {
        name: repo.name,
        remoteUrl: repo.remoteUrl,
        status: 'failed',
        localPath: targetPath,
        error: `Directory ${targetPath} already exists`
      }
    }

    ensureDir(path.dirname(targetPath))

    execFileSync('git', ['clone', '--branch', branch, '--', repo.remoteUrl, targetPath], {
      encoding: 'utf-8',
      timeout: 300000,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return {
      name: repo.name,
      remoteUrl: repo.remoteUrl,
      status: 'cloned',
      localPath: targetPath
    }
  } catch (error) {
    return {
      name: repo.name,
      remoteUrl: repo.remoteUrl,
      status: 'failed',
      localPath: targetPath,
      error: error instanceof Error ? error.message : 'Clone failed'
    }
  }
}

async function extractZip(zipPath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
      if (err) {
        return reject(err)
      }

      if (!zipfile) {
        return reject(new Error('Failed to open ZIP file'))
      }

      zipfile.readEntry()

      zipfile.on('entry', (entry) => {
        const fullPath = path.join(destDir, entry.fileName)

        // A symlink entry would become a plain file that holds the link's target
        if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) {
          zipfile.readEntry()
          return
        }

        if (/\/$/.test(entry.fileName)) {
          ensureDir(fullPath)
          zipfile.readEntry()
          return
        }

        ensureDir(path.dirname(fullPath))

        zipfile.openReadStream(entry, (err, readStream) => {
          if (err) {
            return reject(err)
          }
          if (!readStream) {
            return reject(new Error('Failed to open read stream'))
          }

          const writeStream = fs.createWriteStream(fullPath)
          readStream.pipe(writeStream)

          writeStream.on('close', () => {
            zipfile.readEntry()
          })

          writeStream.on('error', reject)
        })
      })

      zipfile.on('end', () => resolve())
      zipfile.on('error', reject)
    })
  })
}

/** The regular files under a folder, as relative paths: no symlinks, and nothing skip() refuses. */
function regularFiles(root: string, skip: (rel: string) => boolean, sub = ''): string[] {
  const dir = path.join(root, sub)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const rel = path.join(sub, entry.name)
    if (skip(rel)) return []
    if (entry.isDirectory()) return regularFiles(root, skip, rel)
    return entry.isFile() ? [rel] : []
  })
}

/** The regular files of a canvas folder, as relative paths: no symlinks, and no interactions/ (old clicks). */
const canvasFilePaths = (canvasDir: string) => regularFiles(canvasDir, rel => rel === 'interactions')

// Top-level entries of ~/.aimaestro/agents/<id>/ that do not go in agent-folder/: they travel on their own paths
// (agent.db, schedule, avatar, canvas, devices only when asked, skills, hooks), or hold secrets that must not travel in
// clear (the AMP keys and API keys go sealed from the AMP folder; a cloud agent's logins are set up again), or are
// this host's state (status.json, SQLite side files).
const AGENT_FOLDER_OWN_PATHS = new Set(['agent.db', 'schedule.json', 'avatar', 'canvas', 'devices', 'skills', 'hooks'])
const AGENT_FOLDER_NEVER = new Set(['estate-secrets', 'keys', 'registrations', 'gh-config', 'claude-home.json', 'status.json', 'agent-token', 'claude-credentials.json', 'codex-auth.json', 'gemini-oauth-creds.json'])
const SECRET_NAME = /credential|secret|token|auth|private|api_?key|password|cookie|id_rsa|id_ed25519|\.env|\.netrc|\.pem$|\.key$|\.p12$|\.pfx$/i
const TRANSIENT_NAME = /\.(lock|sock|pid|tmp)$|^agent\.db-|~$/i

/**
 * The agent's own data in its folder (task board, speaking/, memory-recalls, brain/ and whatever comes next), as
 * relative paths. A deny-list, not an allow-list: a file type added later travels by default instead of being lost
 * in a move; only what is named above (or looks like a secret) stays.
 */
export function agentFolderFiles(agentDir: string, secretsLeft: string[] = []): string[] {
  return regularFiles(agentDir, rel => {
    const name = path.basename(rel)
    if (TRANSIENT_NAME.test(name)) return true
    if (SECRET_NAME.test(name)) return !!secretsLeft.push(rel)
    // lowercased: on a case-insensitive disk (macOS) Agent.db or Devices/ is the real agent.db or devices/
    const lower = name.toLowerCase()
    return rel === name && (AGENT_FOLDER_OWN_PATHS.has(lower) || AGENT_FOLDER_NEVER.has(lower))
  })
}

/**
 * The files of an estate item carried from outside the working folder (F168), as paths under the home folder: regular
 * files only, without node_modules, host state, dot-folders (the import would refuse them) and files that look like
 * secrets; what is left out lands in `left` with its reason.
 */
function estateItemFiles(rel: string, left: { path: string; reason: string }[]): string[] {
  const home = os.homedir()
  const st = fs.lstatSync(path.join(home, rel), { throwIfNoEntry: false })
  const skip = (r: string) => {
    const name = path.basename(r)
    if (TAR_EXCLUDES.includes(name) || TRANSIENT_NAME.test(name)) return true
    if (SECRET_NAME.test(name)) return !!left.push({ path: `~/${r}`, reason: 'looks like a secret: place it on the new host' })
    const refusal = estatePathRefusal(r)
    return refusal ? !!left.push({ path: `~/${r}`, reason: refusal }) : false
  }
  if (st?.isDirectory()) return regularFiles(home, skip, rel)
  return st?.isFile() && !skip(rel) ? [rel] : []
}

/** The most the secret items of an estate may hold: they travel inside the sealed box, which is read into memory */
const ESTATE_SECRET_CAP = 64 * 1024 * 1024
/** In the agent's folder: where secret estate items arrive; never exported in clear (AGENT_FOLDER_NEVER) */
const ESTATE_SECRETS_DIR = 'estate-secrets'

/**
 * Why an estate item from a package may not be written at ~/<root> here, 'exists' when something is there already,
 * or null. Only a new path, not through a symlink, not inside a git repository (a crafted CLAUDE.md or conftest.py
 * would be picked up) nor inside an agent's working folder.
 */
function estateRootRefusal(home: string, root: string, workingFolders: string[]): string | null {
  const target = path.join(home, root)
  if (!isInsideDir(home, target)) return 'not a path under the home folder'
  if (fs.lstatSync(target, { throwIfNoEntry: false })) return 'exists'
  for (let p = path.dirname(target); p !== home && isInsideDir(home, p); p = path.dirname(p)) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) return 'a symlink on the way'
    if (fs.existsSync(path.join(p, '.git'))) return 'inside a git repository here'
  }
  if (workingFolders.some(w => w === target || isInsideDir(w, target))) return 'inside an agent\'s working folder'
  return null
}

/**
 * A secret: true estate item for the sealed box (F168): every regular file as `estate/<path under home>` (base64), and
 * the modes of its files and folders in `estate-modes.json`, so 600/700 stay 600/700. No secret-name filter: the item
 * is secret by design. Symlinks and paths estatePathRefusal(…, true) refuses are left out. Never logged.
 */
function sealedEstateItem(rel: string, out: Record<string, string>, modes: Record<string, number>, budget: number): number {
  const home = os.homedir()
  const st = fs.lstatSync(path.join(home, rel), { throwIfNoEntry: false })
  const skip = (r: string) => !!estatePathRefusal(r, true)
  const files = st?.isDirectory() ? regularFiles(home, skip, rel) : st?.isFile() && !skip(rel) ? [rel] : []
  // sizes first: nothing is read into memory past the budget
  let total = 0
  for (const f of files) if ((total += fs.statSync(path.join(home, f)).size) > budget) return -1
  let bytes = 0
  for (const f of files) {
    const data = fs.readFileSync(path.join(home, f))
    bytes += data.length
    out[path.posix.join(ESTATE_PACKAGE_DIR, ...f.split(path.sep))] = data.toString('base64')
    for (let p = f; p && p !== '.' && (p === rel || isInsideDir(path.join(home, rel), path.join(home, p))); p = path.dirname(p)) {
      modes[p.split(path.sep).join('/')] = fs.statSync(path.join(home, p)).mode & 0o777
      if (p === rel) break
    }
  }
  return bytes
}

/** Copy a folder's files (canvas pages by default) into another one, replacing files that exist. Returns the paths it could not write. */
function copyCanvas(src: string, dest: string, files = canvasFilePaths(src)): string[] {
  const refused: string[] = []
  for (const rel of files) {
    try {
      const target = path.join(dest, rel)
      // a symlink already in the canvas must not take the file outside it
      for (let p = target; p !== dest; p = path.dirname(p)) {
        if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('symlink')
      }
      ensureDir(path.dirname(target))
      fs.copyFileSync(path.join(src, rel), target)
    } catch {
      refused.push(rel)
    }
  }
  return refused
}

/** The Ed25519 public key in a PEM file as hex; undefined when there is none, 'unreadable' when it does not parse */
function publicHexIn(file: string): string | undefined {
  const pem = readTextFile(file)
  if (!pem?.trim()) return undefined
  try { return ed25519PublicHex(pem) } catch { return 'unreadable' }
}

/** Copy an exported devices folder into an agent's own, only for this user. Throws when a file in it is not readable. */
function importDevices(src: string, dest: string): void {
  // identity.json is written last: without it nothing is used
  const files = ['state.json', 'setup.json', 'identity.json'].filter(f => fs.existsSync(path.join(src, f)))
  const texts = files.map(f => {
    const text = fs.readFileSync(path.join(src, f), 'utf-8')
    const json = JSON.parse(text)
    if (f === 'identity.json' && (typeof json?.key !== 'string' || typeof json?.secret !== 'string')) throw new Error('not a device key')
    return text
  })
  const shots = path.join(src, 'snapshots')
  fs.mkdirSync(path.join(dest, 'snapshots'), { recursive: true, mode: 0o700 })
  for (const f of fs.existsSync(shots) ? fs.readdirSync(shots) : []) {
    if (!fs.lstatSync(path.join(shots, f)).isFile()) continue
    fs.copyFileSync(path.join(shots, f), path.join(dest, 'snapshots', f))
    fs.chmodSync(path.join(dest, 'snapshots', f), 0o600)
  }
  files.forEach((f, i) => fs.writeFileSync(path.join(dest, f), texts[i], { mode: 0o600 }))
}

/**
 * Resolve an agent by ID, name, or alias (deprecated).
 */
function resolveAgent(idOrName: string): Agent | null {
  return getAgent(idOrName) || getAgentByName(idOrName) || getAgentByAlias(idOrName) || null
}

// ── Public Functions ────────────────────────────────────────────────────────

/**
 * Export an agent as a ZIP buffer.
 *
 * Returns the ZIP buffer, filename, and agent metadata for the route
 * to set response headers.
 *
 * `devices` adds the agent's devices and the key they trust: whoever holds it can control them, so only when asked.
 * `sealTo` (a transfer only) seals the agent's private key and provider registrations to the target's one-time key.
 * Without it the package never holds a private key. `workingFolder` adds the working folder's files as workdir.tar.
 */
/** Agents from early 2026 have a flat config.json: the address at the top, no "agent". Read it as today's layout. */
function currentAmpConfig(config: any, agentId: string, agentName: string): any {
  if (!config || config.agent?.address || typeof config.address !== 'string' || !config.address.includes('@')) return config
  const { address } = config
  return {
    version: '1.1',
    agent: {
      name: agentName, address, id: agentId, fingerprint: config.fingerprint, createdAt: config.created_at,
      tenant: config.tenant || address.match(/@([^.]+)\.aimaestro\.local$/)?.[1],
    },
    provider: { domain: 'aimaestro.local', maestro_url: 'http://localhost:23000' },
  }
}

export async function exportAgentZip(agentIdOrName: string, opts: { devices?: boolean; sealTo?: { keyId: string; publicKey: string }; workingFolder?: boolean; maxWorkingFolderBytes?: number; estate?: boolean } = {}): Promise<ServiceResult<ExportZipResult>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) {
    return notFound('Agent', agentIdOrName)
  }
  // A remote agent lives in its own machine: an export would turn it into a local agent and leave its
  // REMOTE_AGENT_<ID>_* vault entries behind
  if (isRemoteAgent(agent)) return invalidRequest(REMOTE_EXPORT_REFUSED)

  const agentName = agent.name || agent.alias
  if (!agentName) {
    return invalidRequest('Agent has no name configured')
  }

  // Paths to agent data
  const agentDbDir = path.join(AGENTS_DIR, agent.id)
  const agentDbFile = path.join(agentDbDir, 'agent.db')
  const inboxDir = path.join(MESSAGES_DIR, 'inbox', agentName)
  const sentDir = path.join(MESSAGES_DIR, 'sent', agentName)
  const archivedDir = path.join(MESSAGES_DIR, 'archived', agentName)

  // Check what data exists
  const hasDatabase = fs.existsSync(agentDbFile)
  const hasInbox = fs.existsSync(inboxDir)
  const hasSent = fs.existsSync(sentDir)
  const hasArchived = fs.existsSync(archivedDir)
  const hasMessages = hasInbox || hasSent || hasArchived

  // Count messages
  const inboxCount = countJsonFiles(inboxDir)
  const sentCount = countJsonFiles(sentDir)
  const archivedCount = countJsonFiles(archivedDir)

  // Get skills configuration
  const skills = getAgentSkills(agent.id)
  const hasSkills = !!(skills && (
    skills.marketplace.length > 0 ||
    skills.custom.length > 0 ||
    (skills.aiMaestro.enabled && skills.aiMaestro.skills.length > 0)
  ))

  const hasHooks = !!(agent.hooks && Object.keys(agent.hooks).length > 0)
  const devicesDir = path.join(AGENTS_DIR, agent.id, 'devices')
  const hasDevices = fs.existsSync(path.join(devicesDir, 'identity.json'))

  // Detect git repositories
  const repositories: PortableRepository[] = []
  const workingDir = agent.workingDirectory || agent.preferences?.defaultWorkingDirectory
  if (workingDir && fs.existsSync(workingDir)) {
    const detectedRepo = detectGitRepo(workingDir)
    if (detectedRepo) {
      repositories.push(detectedRepo)
    }
  }
  if (agent.tools.repositories) {
    for (const repo of agent.tools.repositories) {
      if (repositories.some(r => r.remoteUrl === repo.remoteUrl)) {
        continue
      }
      repositories.push({
        name: repo.name,
        remoteUrl: repo.remoteUrl,
        defaultBranch: repo.defaultBranch,
        isPrimary: repo.isPrimary,
        originalPath: repo.localPath
      })
    }
  }

  // Create manifest
  const manifest: AgentExportManifest = {
    version: '1.3.0',
    exportedAt: new Date().toISOString(),
    exportedFrom: {
      hostname: os.hostname(),
      platform: os.platform(),
      aiMaestroVersion: getAIMaestroVersion()
    },
    agent: {
      id: agent.id,
      name: agentName,
      label: agent.label,
      alias: agent.alias
    },
    contents: {
      hasRegistry: true,
      hasDatabase,
      hasMessages,
      messageStats: {
        inbox: inboxCount,
        sent: sentCount,
        archived: archivedCount
      },
      hasSkills,
      skillStats: hasSkills ? {
        marketplace: skills?.marketplace.length || 0,
        aiMaestro: skills?.aiMaestro.enabled ? skills.aiMaestro.skills.length : 0,
        custom: skills?.custom.length || 0
      } : undefined,
      hasHooks,
      devices: hasDevices ? (opts.devices ? 'included' : 'left-out') : undefined
    },
    repositories: repositories.length > 0 ? repositories : undefined
  }

  // Create sanitized agent for export
  const exportableAgent = {
    ...agent,
    name: agentName,
    deployment: {
      type: 'local' as const
    },
    sessions: (agent.sessions || []).map(s => ({
      ...s,
      status: 'offline' as const
    })),
    workingDirectory: agent.workingDirectory,
    status: 'offline' as const,
    metrics: {
      ...agent.metrics,
    }
  }

  // The real AMP identity lives in the AMP dir; ~/.aimaestro/agents/<id>/keys only holds the public key the provider saw
  const ampDir = path.join(AMP_AGENTS_DIR, agent.id)
  const ampConfig = currentAmpConfig(readJsonFile(path.join(ampDir, 'config.json')), agent.id, agentName)
  const ampPublicPem = readTextFile(path.join(ampDir, 'keys', 'public.pem'))
  const ampPrivatePem = readTextFile(path.join(ampDir, 'keys', 'private.pem'))
  let ampPublicHex: string | undefined
  try { if (ampPublicPem) ampPublicHex = ed25519PublicHex(ampPublicPem) } catch { /* no usable identity */ }
  const hasAmpIdentity = !!(ampConfig?.agent?.address && ampPublicHex)
  // A key without a readable identity would stay behind: the target would get a keyless agent and this host keep the real one
  if (!hasAmpIdentity && opts.sealTo && ampPrivatePem?.trim()) {
    return invalidRequest(`The agent has a private key in ${path.join(ampDir, 'keys')}, but its config.json has no address or its public key cannot be read: its messaging identity cannot travel. Nothing was sent.`)
  }
  if (hasAmpIdentity && opts.sealTo) {
    // Refuse here rather than send a package the target must refuse
    let ok = false
    try { ok = !!ampPrivatePem && ed25519PublicHexOfPrivate(ampPrivatePem) === ampPublicHex } catch { /* below */ }
    if (!ok) return invalidRequest(`The agent's private key in ${path.join(ampDir, 'keys')} is missing, empty or does not match its public key: it cannot travel with its identity`)
  }
  manifest.contents.hasKeys = hasAmpIdentity && !!opts.sealTo
  if (hasAmpIdentity) {
    manifest.contents.amp = {
      address: ampConfig.agent.address,
      tenant: ampConfig.agent.tenant,
      publicKeyHex: ampPublicHex!,
      fingerprint: calculateFingerprint(ampPublicHex!),
      sealed: !!opts.sealTo,
    }
  }

  const schedulePath = path.join(agentDbDir, 'schedule.json')
  const hasSchedule = fs.existsSync(schedulePath)
  manifest.contents.hasSchedule = hasSchedule
  // Schedules made through /api/agents/{id}/schedules live in the host-wide schedules.json (lib/schedule-registry)
  const hostSchedules = listSchedulesByAgent(agent.id)
  if (hostSchedules.length) manifest.contents.hostSchedules = hostSchedules.length

  const transcriptsDir = workingDir ? claudeProjectFolders(CLAUDE_PROJECTS_DIR(), [workingDir])[0] : undefined
  if (transcriptsDir) manifest.contents.transcriptsFrom = workingDir

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimaestro-export-'))
  // F168: the agent's estate.yaml, read only when the working folder travels (a transfer)
  let estate: EstatePlan | null = null
  let estateFiles: string[] = []
  const estateSealed: Record<string, string> = {}
  try {
    if (opts.workingFolder && workingDir && fs.existsSync(workingDir)) {
      const cap = opts.maxWorkingFolderBytes ?? WORKING_FOLDER_CAP
      estate = opts.estate === false ? null : planEstate(workingDir, agent.id)
      if (estate) {
        const left: { path: string; reason: string }[] = []
        estateFiles = estate.carried.flatMap(rel => {
          try { return estateItemFiles(rel, left) } catch { left.push({ path: `~/${rel}`, reason: 'not readable' }); return [] }
        })
        estate.refused.push(...left)
      }
      // One cap for the working folder and what estate.yaml carries from outside it
      let estateBytes = 0
      estateFiles = estateFiles.filter(rel => {
        try { estateBytes += fs.statSync(path.join(os.homedir(), rel)).size; return true } catch { return false } // gone since
      })
      // secret: true items travel only in the sealed box of a move, never in clear
      if (estate?.secrets.length) {
        estate.secretCarried = []
        const modes: Record<string, number> = {}
        let secretBytes = 0
        for (const item of estate.secrets) {
          if (!opts.sealTo) { estate.refused.push({ path: item.path, reason: 'secret: it travels only sealed, in a move' }); continue }
          const one: Record<string, string> = {}
          const itemModes: Record<string, number> = {}
          let bytes = -1
          try { bytes = sealedEstateItem(item.rel, one, itemModes, ESTATE_SECRET_CAP - secretBytes) } catch {
            estate.refused.push({ path: item.path, reason: 'not readable' })
            continue
          }
          if (bytes < 0) { estate.refused.push({ path: item.path, reason: `secret items over ${ESTATE_SECRET_CAP / 1048576} MB` }); continue }
          secretBytes += bytes
          Object.assign(estateSealed, one)
          Object.assign(modes, itemModes)
          estate.secretCarried.push(item.path)
        }
        if (Object.keys(modes).length) estateSealed['estate-modes.json'] = Buffer.from(JSON.stringify(modes)).toString('base64')
        estateBytes += secretBytes
      }
      const size = estateBytes + folderSize(workingDir, cap, estate?.excludes)
      if (size > cap) {
        fs.rmSync(tempDir, { recursive: true, force: true })
        return invalidRequest(`The working folder ${workingDir}${estateBytes ? ' and the paths its estate.yaml carries' : ''} hold more than ${Math.round(cap / 1048576)} MB (without node_modules, .next and what estate.yaml marks transfer: exclude), more than a transfer carries. Make it smaller, mark what the agent rebuilds with transfer: exclude in estate.yaml, or commit and push it and transfer with workingFolder: false and cloneRepositories: true.`)
      }
      // argv, no shell. .git goes too: uncommitted work, stashes and unpushed branches live only there.
      // COPYFILE_DISABLE: macOS bsdtar adds a ._<name> AppleDouble file per file with metadata; GNU tar ignores it
      // (--no-mac-metadata does the same on macOS, but GNU tar refuses the flag)
      const entries = tarEntries(workingDir, estate?.excludes ?? [])
      let members = entries
      if (entries.length !== 1 || entries[0] !== '.') {
        // The list goes in a file, NUL-separated: a folder can have more entries than argv takes
        fs.writeFileSync(path.join(tempDir, 'workdir.list'), entries.join('\0'))
        members = ['--null', '-T', path.join(tempDir, 'workdir.list')]
      }
      execFileSync('tar', ['-cf', path.join(tempDir, 'workdir.tar'), ...TAR_EXCLUDES.flatMap(e => ['--exclude', e]), '-C', workingDir, ...members], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 600000, env: { ...process.env, COPYFILE_DISABLE: '1' } })
      fs.rmSync(path.join(tempDir, 'workdir.list'), { force: true })
      manifest.contents.workingFolder = workingDir
      if (estate) {
        const { excludes: _excludes, secrets: _secrets, ...report } = estate
        manifest.contents.estate = report
      }
    }

    // Create ZIP archive, written to disk: agent.db alone can be GBs
    const filePath = path.join(tempDir, `${agentName}.zip`)
    const out = fs.createWriteStream(filePath, { mode: 0o600 })
    const archive = archiver('zip', { zlib: { level: 9 } })
    const archiveComplete = new Promise<void>((resolve, reject) => {
      out.on('close', resolve)
      out.on('error', reject)
      archive.on('error', reject)
    })
    archive.pipe(out)

    archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' })
    archive.append(JSON.stringify(exportableAgent, null, 2), { name: 'registry.json' })

    if (hasDatabase) {
      archive.file(agentDbFile, { name: 'agent.db' })
    }
    if (hasSchedule) archive.file(schedulePath, { name: 'schedule.json' })
    if (hostSchedules.length) archive.append(JSON.stringify(hostSchedules, null, 2), { name: 'host-schedules.json' })

    // Living-avatar loops (lib/avatar-loops.ts): precompiled once, on a machine
    // that can render them, then they travel with the agent. The destination
    // only plays them, so it never needs to render anything.
    const avatarLoopsDir = path.join(agentDbDir, 'avatar')
    if (fs.existsSync(avatarLoopsDir)) archive.directory(avatarLoopsDir, 'avatar')

    const canvasDir = path.join(agentDbDir, 'canvas')
    for (const rel of canvasFilePaths(canvasDir)) archive.file(path.join(canvasDir, rel), { name: path.posix.join('canvas', ...rel.split(path.sep)) })
    const secretsLeft: string[] = []
    for (const rel of agentFolderFiles(agentDbDir, secretsLeft)) archive.file(path.join(agentDbDir, rel), { name: path.posix.join('agent-folder', ...rel.split(path.sep)) })
    if (secretsLeft.length) console.warn(`[Export] ${agent.id}: left out files that look like secrets: ${secretsLeft.join(', ')}`)

    if (hasInbox) archive.directory(inboxDir, 'messages/inbox')
    if (hasSent) archive.directory(sentDir, 'messages/sent')
    if (hasArchived) archive.directory(archivedDir, 'messages/archived')

    // Add skills
    if (hasSkills && skills) {
      for (const marketplaceSkill of skills.marketplace) {
        const skill = await getSkillById(marketplaceSkill.id, true)
        if (skill?.content) {
          const skillPath = `skills/marketplace/${marketplaceSkill.marketplace}/${marketplaceSkill.plugin}/${marketplaceSkill.name}/SKILL.md`
          archive.append(skill.content, { name: skillPath })
        }
      }
      for (const customSkill of skills.custom) {
        const customSkillDir = path.join(AGENTS_DIR, agent.id, customSkill.path)
        if (fs.existsSync(customSkillDir)) {
          archive.directory(customSkillDir, `skills/custom/${customSkill.name}`)
        }
      }
    }

    // Add hooks
    if (hasHooks && agent.hooks) {
      archive.append(JSON.stringify(agent.hooks, null, 2), { name: 'hooks/hooks.json' })
      for (const [_event, scriptPath] of Object.entries(agent.hooks)) {
        if (scriptPath && scriptPath.startsWith('./')) {
          const fullPath = path.join(AGENTS_DIR, agent.id, scriptPath.slice(2))
          if (fs.existsSync(fullPath)) {
            archive.file(fullPath, { name: `hooks/${path.basename(scriptPath)}` })
          }
        }
      }
    }

    // The AMP dir in clear without its secrets: keys/private.pem, registrations/ (API keys) and the device key go only sealed
    const sealedFiles: Record<string, string> = { ...estateSealed }
    if (hasAmpIdentity) {
      archive.append(JSON.stringify(ampConfig, null, 2), { name: 'amp/config.json' })
      archive.append(ampPublicPem!, { name: 'amp/keys/public.pem' })
      if (fs.existsSync(path.join(ampDir, 'IDENTITY.md'))) archive.file(path.join(ampDir, 'IDENTITY.md'), { name: 'amp/IDENTITY.md' })
      for (const sub of ['messages/inbox', 'messages/sent', 'attachments']) {
        if (fs.existsSync(path.join(ampDir, sub))) archive.directory(path.join(ampDir, sub), `amp/${sub}`)
      }
      if (opts.sealTo) {
        sealedFiles['keys/private.pem'] = Buffer.from(ampPrivatePem!).toString('base64')
        const regDir = path.join(ampDir, 'registrations')
        // A registration with this host's own provider (any .local domain, as amp-send reads it) names this host's
        // URL and an API key only it accepts: the target registers again on the first send
        for (const f of fs.existsSync(regDir) ? fs.readdirSync(regDir) : []) {
          if (!f.endsWith('.json') || f.replace(/\.json$/, '').endsWith('.local')) continue
          const full = path.join(regDir, f)
          if (fs.lstatSync(full).isFile()) sealedFiles[`registrations/${f}`] = fs.readFileSync(full).toString('base64')
        }
      }
    }

    if (transcriptsDir) archive.directory(transcriptsDir, 'transcripts')
    if (manifest.contents.workingFolder) archive.file(path.join(tempDir, 'workdir.tar'), { name: 'workdir.tar', store: true } as archiver.ZipEntryData)
    for (const rel of estateFiles) archive.file(path.join(os.homedir(), rel), { name: path.posix.join(ESTATE_PACKAGE_DIR, ...rel.split(path.sep)) })

    if (hasDevices && opts.devices) {
      // In a move the device key goes in the sealed box; a plain export asked for it in clear (the import asks again)
      if (opts.sealTo) sealedFiles['devices/identity.json'] = fs.readFileSync(path.join(devicesDir, 'identity.json')).toString('base64')
      archive.directory(devicesDir, 'devices', e => (opts.sealTo && e.name === 'identity.json' ? false : e))
    }
    if (opts.sealTo && Object.keys(sealedFiles).length) {
      archive.append(JSON.stringify(seal(opts.sealTo, Buffer.from(JSON.stringify({ files: sealedFiles })), agent.id)), { name: 'amp/sealed.json' })
    }

    await archive.finalize()
    await archiveComplete
    fs.rmSync(path.join(tempDir, 'workdir.tar'), { force: true })

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const filename = `${agentName}-export-${timestamp}.zip`

    return {
      data: {
        filePath,
        size: fs.statSync(filePath).size,
        filename,
        agentId: agent.id,
        agentName
      },
      status: 200
    }
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true })
    throw error
  }
}

/** After a move: the agent's folder goes to agents/.transferred/<id>-<time>/ (0700), not deleted, so a file the package did not carry is never lost. */
export function moveAgentFolderAside(agentId: string): string | undefined {
  const folder = path.join(AGENTS_DIR, agentId)
  if (!fs.existsSync(folder)) return undefined
  const aside = path.join(AGENTS_DIR, '.transferred')
  fs.mkdirSync(aside, { recursive: true, mode: 0o700 })
  fs.chmodSync(aside, 0o700) // mkdir's mode is masked by umask and ignored when the folder exists
  const dest = path.join(aside, `${agentId}-${Date.now()}`)
  fs.renameSync(folder, dest)
  return dest
}

/** Delete an export's temp folder once it has been sent. */
export function removeExport(filePath: string): void {
  fs.rmSync(path.dirname(filePath), { recursive: true, force: true })
}

/**
 * Create a transcript export job.
 */
export function createTranscriptExportJob(
  agentIdOrName: string,
  body: TranscriptExportRequest
): ServiceResult<Record<string, unknown>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) {
    return notFound('Agent', agentIdOrName)
  }

  const { format, sessionId, startDate, endDate } = body

  if (!format) {
    return missingField('format')
  }

  if (!['json', 'markdown', 'plaintext'].includes(format)) {
    return invalidField('format', 'Invalid format. Must be: json, markdown, or plaintext')
  }

  if (startDate && isNaN(Date.parse(startDate))) {
    return invalidField('startDate', 'Invalid startDate format. Must be ISO 8601 timestamp')
  }

  if (endDate && isNaN(Date.parse(endDate))) {
    return invalidField('endDate', 'Invalid endDate format. Must be ISO 8601 timestamp')
  }

  if (sessionId && !agent.sessions?.some(s => s.index === parseInt(sessionId))) {
    return notFound('Session')
  }

  console.log(
    `[Transcript Export] Agent: ${agentIdOrName}, Format: ${format}, Session: ${sessionId || 'all'}`
  )

  const jobId = `export-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`

  const exportJob = {
    id: jobId,
    agentId: agent.id,
    agentName: agent.name || agent.alias,
    sessionId,
    format,
    status: 'pending',
    createdAt: new Date().toISOString(),
    progress: 0,
    filePath: null
  }

  return {
    data: {
      success: true,
      job: exportJob,
      message: 'Transcript export job created successfully'
    },
    status: 200
  }
}

/**
 * Import an agent from a ZIP: a buffer, or the path of a file on disk (a large upload streamed there; the caller deletes it).
 */
/** An uploaded avatar is a path with the agent's id in it; an import under a new id points it at the new id. */
export function avatarForImportedId(avatar: string | undefined, oldId: string, newId: string): string | undefined {
  if (!avatar || oldId === newId) return avatar
  const prefix = `/api/agents/${oldId}/avatar`
  return avatar.startsWith(prefix + '?') || avatar === prefix ? `/api/agents/${newId}/avatar${avatar.slice(prefix.length)}` : avatar
}

export async function importAgent(
  zip: Buffer | string,
  options: AgentImportOptions = {}
): Promise<ServiceResult<AgentImportResult>> {
  const warnings: string[] = []
  const errors: string[] = []
  const stats: AgentImportResult['stats'] = {
    registryImported: false,
    databaseImported: false,
    messagesImported: {
      inbox: 0,
      sent: 0,
      archived: 0
    },
    repositoriesCloned: 0,
    repositoriesSkipped: 0,
    keysImported: false,
    keysGenerated: false,
    registrationsImported: 0
  }
  const repositoryResults: RepositoryImportResult[] = []

  let tempDir: string | null = null
  let zipDir: string | null = null
  let identityProof: string | undefined

  try {
    // Private keys pass through it: only this user reads it, and it goes whatever happens below
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimaestro-import-'))

    let zipPath = typeof zip === 'string' ? zip : ''
    if (typeof zip !== 'string') {
      zipDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimaestro-import-zip-'))
      zipPath = path.join(zipDir, 'package.zip')
      fs.writeFileSync(zipPath, zip, { mode: 0o600 })
    }
    await extractZip(zipPath, tempDir)

    // Read manifest
    const manifestPath = path.join(tempDir, 'manifest.json')
    if (!fs.existsSync(manifestPath)) {
      return invalidRequest('Invalid agent export: missing manifest.json')
    }

    const manifest: AgentExportManifest = JSON.parse(
      fs.readFileSync(manifestPath, 'utf-8')
    )

    const supportedVersions = ['1.0.0', '1.1.0', '1.2.0', '1.3.0']
    if (!manifest.version || !supportedVersions.includes(manifest.version)) {
      warnings.push(`Unknown manifest version: ${manifest.version}. Import may have issues.`)
    }

    // Read registry
    const registryPath = path.join(tempDir, 'registry.json')
    if (!fs.existsSync(registryPath)) {
      return invalidRequest('Invalid agent export: missing registry.json')
    }

    const importedAgent: Agent = JSON.parse(
      fs.readFileSync(registryPath, 'utf-8')
    )

    const importedAgentName = importedAgent.name || importedAgent.alias
    if (!importedAgentName) {
      return invalidRequest('Invalid agent export: agent has no name')
    }

    // Check for name conflict
    const newAgentName = options.newName || options.newAlias || importedAgentName
    const existingAgent = getAgentByName(newAgentName) || getAgentByAlias(newAgentName)
    // The same agent from another computer is a move: only another agent with the name blocks it
    const takenOn = existingAgent ? null : nameTakenElsewhere(newAgentName, options.newId ? undefined : importedAgent.id)
    if (takenOn) {
      return { data: { success: false, error: 'name_taken', warnings, errors: [`An agent named "${newAgentName}" is already on ${takenOn}. Agent names are unique across your computers: import it with another name.`], stats } as AgentImportResult, status: 409 }
    }
    if (existingAgent && !options.overwrite) {
      return {
        data: {
          success: false,
          warnings,
          errors: [`Agent with name "${newAgentName}" already exists. Use overwrite option to replace.`],
          stats,
          existingAgentId: existingAgent.id
        } as AgentImportResult & { existingAgentId: string },
        status: 409
      }
    }

    // Prepare agent for import
    const newAgentId = options.newId ? uuidv4() : importedAgent.id
    // The id becomes ~/.aimaestro/agents/<id>: a manifest cannot choose a path (B010).
    if (!isSafeAgentId(newAgentId)) {
      return invalidField('agent.id', 'The imported agent id is not a plain name')
    }

    // The agent's AMP identity is checked before anything is written: a package that cannot keep it is refused
    const refuse = (code: string, message: string, status = 400): ServiceResult<AgentImportResult> =>
      ({ data: { success: false, error: code, message, warnings, errors: [message], stats } as AgentImportResult, status })
    const ampSrc = path.join(tempDir, 'amp')
    const packagePublicPem = readTextFile(path.join(ampSrc, 'keys', 'public.pem')) ?? readTextFile(path.join(tempDir, 'keys', 'public.pem'))
    // The sealed box of a move: the private key, external registrations and the device key, opened once with this
    // host's one-time key. Without keys, or as a new agent, it is left closed
    const sealed: Record<string, Buffer> = {}
    const sealedEstate: Record<string, Buffer> = {} // F168: secret: true items, by path under the home folder
    let keyId: string | undefined
    const sealedPath = path.join(ampSrc, 'sealed.json')
    if (fs.existsSync(sealedPath) && !options.skipKeys && !options.newId) {
      const box = readJsonFile(sealedPath) as SealedBox | null
      const openFailed = () => refuse('seal_open_failed', 'The sealed keys in this package do not open with this host\'s one-time key: they were sealed to another key, or changed on the way.')
      if (typeof box?.keyId !== 'string') return openFailed()
      const key = takeSealKey(box.keyId)
      if (!key) return refuse('seal_key_unknown', 'This package was sealed to a one-time key this host does not have: used already, expired, or issued by another host. Start the transfer again.')
      try {
        const files = JSON.parse(openSealed(box, key, importedAgent.id).toString('utf-8')).files as Record<string, string>
        for (const [name, b64] of Object.entries(files || {})) {
          if (name === 'keys/private.pem' || name === 'devices/identity.json' || /^registrations\/[A-Za-z0-9._@-]+\.json$/.test(name)) sealed[name] = Buffer.from(b64, 'base64')
          else if (name === 'estate-modes.json' || name.startsWith(`${ESTATE_PACKAGE_DIR}/`)) sealedEstate[name] = Buffer.from(String(b64), 'base64')
        }
      } catch {
        return openFailed()
      }
      keyId = box.keyId
    }
    const allowUnsealed = options.allowUnsealedKey === true
    let keyRaced = false
    let identity: { privatePem: string; publicPem: string; publicHex: string; config: any; org: string | undefined; orgChanged: boolean; address: string; ampHex: string | undefined; secrets: Record<string, Buffer>; keyId?: string } | null = null
    if (packagePublicPem && !options.skipKeys && !options.newId) {
      let privatePem = ''
      const secrets: Record<string, Buffer> = Object.fromEntries(Object.entries(sealed).filter(([name]) => name.startsWith('registrations/')))
      if (keyId) {
        privatePem = sealed['keys/private.pem']?.toString('utf-8') ?? ''
      } else {
        // A package from before v1.3.0 carries the key in clear: anyone who had the file can sign as the agent.
        // Taken only when the person asks, for this one import
        privatePem = readTextFile(path.join(tempDir, 'keys', 'private.pem')) ?? ''
        if (privatePem.trim() && !allowUnsealed) {
          return refuse('unsealed_key_refused', `This package carries the private key of "${importedAgentName}" unsealed, so anyone who had the file can sign as the agent. Move the agent with Transfer to send its key sealed (or update the source host), import it with skipKeys to give it a new identity, or import it with allowUnsealedKey to accept this key for this one import.`)
        }
      }
      let publicHex = ''
      try { publicHex = ed25519PublicHex(packagePublicPem) } catch {
        return refuse('key_invalid', 'The agent\'s public key in this package is not an Ed25519 key.')
      }
      if (!privatePem.trim()) {
        return refuse('key_missing', `This package carries no private key for "${importedAgentName}" (a plain export never does). Move the agent with Transfer to keep its identity, or import it with skipKeys to give it a new one, which peers that know the old key will refuse.`)
      }
      let derived = ''
      try { derived = ed25519PublicHexOfPrivate(privatePem) } catch { /* below */ }
      const announced = manifest.contents?.amp?.publicKeyHex
      if (derived !== publicHex || (announced && announced !== publicHex)) {
        return refuse('key_mismatch', `The private key in this package does not match the public key of "${importedAgentName}". Nothing was imported.`)
      }
      const config = readJsonFile(path.join(ampSrc, 'config.json'))
      const packageOrg: string | undefined = config?.agent?.tenant || manifest.contents?.amp?.tenant || undefined
      const hereOrg = getOrganization() || undefined
      const orgChanged = !!(packageOrg && hereOrg && packageOrg !== hereOrg)
      if (orgChanged && !options.renameOrganization) {
        return refuse('organization_mismatch', `"${importedAgentName}" belongs to the organization "${packageOrg}" and this host to "${hereOrg}". Import it with renameOrganization to move its address to "${hereOrg}"; peers will see a new address.`, 409)
      }
      const org = orgChanged ? hereOrg : (packageOrg || hereOrg)
      const oldAddress: string = config?.agent?.address || ''
      const domain = orgChanged || !oldAddress.includes('@') ? `${org || 'default'}.aimaestro.local` : oldAddress.split('@')[1]
      const address = `${newAgentName}@${domain}`
      const fingerprint = calculateFingerprint(publicHex)
      const ampHex = publicHexIn(path.join(AMP_AGENTS_DIR, importedAgent.id, 'keys', 'public.pem'))
      // An import never replaces a key this host knows for the agent. Only when the key is installed: the package keeps
      // its id (no other agent has it, or it is the one an overwrite replaces). Otherwise it imports as a copy with a
      // new id and no key, as before
      const replaced = options.overwrite && existingAgent ? existingAgent : null
      const holder = loadAgents().find(a => a.id === importedAgent.id && a.id !== replaced?.id)
      // A move that would end as a keyless copy is no move
      if (holder && !holder.deletedAt && keyId && !options.overwrite) {
        return refuse('id_taken', `"${holder.name}" on this host has the same agent id, so "${importedAgentName}" cannot keep its messaging identity here. Nothing was imported. Delete the one you do not want, then move it again.`, 409)
      }
      // One deleted here is the same agent coming back
      if (!holder || holder.deletedAt) {
        if (isRevokedForGood(fingerprint)) {
          console.warn(`[Import] key_revoked for agent ${importedAgent.id}: fingerprint ${fingerprint}`)
          return refuse('key_revoked', `The key of "${importedAgentName}" in this package is revoked on this host. Nothing was imported. Import it with skipKeys to give it a new identity.`, 409)
        }
        const sources: Array<[string, string | undefined]> = []
        for (const id of new Set([importedAgent.id, replaced?.id].filter((x): x is string => !!x))) {
          sources.push(
            ['registry', getAgent(id, true)?.ampIdentity?.publicKeyHex],
            ['AMP folder', id === importedAgent.id ? ampHex : publicHexIn(path.join(AMP_AGENTS_DIR, id, 'keys', 'public.pem'))],
            ['provider record', publicHexIn(path.join(getKeysDir(id), 'public.pem'))],
            ['deleted agent', publicHexIn(path.join(deletedAmpDirOf(id), 'keys', 'public.pem'))],
          )
        }
        if ([address, oldAddress].some(a => a && checkKnownKey(a, fingerprint).status === 'conflict')) sources.push(['known-keys ledger', 'conflict'])
        const conflict = sources.find(([, hex]) => hex && hex.toLowerCase() !== publicHex.toLowerCase())
        if (conflict) {
          console.warn(`[Import] key_conflict for agent ${importedAgent.id} (${address}): the package's key ${fingerprint} is not the one in the ${conflict[0]}`)
          return refuse('key_conflict', `This host already knows "${importedAgentName}" with another key (${conflict[0]}), and an import never replaces an agent's key. Nothing was imported. Import it with skipKeys or newId to give it a new identity, or rotate the agent's key first.`, 409)
        }
      }
      if (!keyId) {
        console.warn(`[Import] Unsealed private key accepted (allowUnsealedKey) for agent ${importedAgent.id}, fingerprint ${fingerprint}`)
        warnings.push('The agent\'s private key came unsealed and was accepted for this one import (allowUnsealedKey)')
      }
      identity = { privatePem, publicPem: packagePublicPem, publicHex, config, org, orgChanged, address, ampHex, secrets, keyId }
    }
    // The device key controls the agent's devices: in clear only from a host that sealed this move, or when asked
    if (fs.existsSync(path.join(tempDir, 'devices', 'identity.json')) && !sealed['devices/identity.json'] && !options.skipKeys && !options.newId) {
      if (!keyId && !allowUnsealed) {
        return refuse('unsealed_key_refused', `This package carries the device key of "${importedAgentName}" unsealed, so anyone who had the file can control its devices. Move the agent with Transfer to send it sealed (or update the source host), import it with skipKeys to leave the devices behind, or import it with allowUnsealedKey to accept it for this one import.`)
      }
      if (!keyId) console.warn(`[Import] Unsealed device key accepted (allowUnsealedKey) for agent ${importedAgent.id}`)
    }

    // The export carries the source host and its home folder: the agent now lives here (#856)
    const self = getSelfHost()
    const workingDirectory = mapHomeFolder(importedAgent.workingDirectory)
    if (workingDirectory !== importedAgent.workingDirectory) {
      warnings.push(`Working folder ${importedAgent.workingDirectory} is not on this host; using ${workingDirectory}`)
    }
    // The package names the folder its files go into: only an ordinary folder of this user's
    if (fs.existsSync(path.join(tempDir, 'workdir.tar')) && workingDirectory && !isOrdinaryHomeFolder(workingDirectory)) {
      return refuse('working_folder_refused', `The package would unpack its working folder into ${workingDirectory}. Only a folder under your home, and not inside a dot-folder such as ~/.ssh, takes one.`)
    }
    // An export from another host or version may carry a type this host does not know: it becomes simple. A custom type
    // stays named even when this host does not have it: the agent runs as its base until the type is installed
    // The messaging identity is never taken from registry.json: the key block below writes it when the key is
    // installed here. Kept, a copy would inherit the original's fingerprint (its session gets name_taken), and a
    // crafted package could mark an agent registered, external (amp-v1-api) or give it a delivery webhook
    const { type: _importedType, brain: _importedBrain, customType: importedCustom, ampIdentity: _ampIdentity, ampRegistered: _ampRegistered, mcp: rawMcp, ...importedRest } = importedAgent
    // MCP servers pass the REST writer's checks again: vault names only, AIM_MCP_ ones, owned by api here
    const mcpIn = importedMcp(rawMcp)
    if (mcpIn.dropped.length) {
      console.warn(`[Import] ${importedAgentName}: MCP servers left out: ${mcpIn.dropped.join(', ')}`)
      warnings.push(`MCP servers left out (a token name that is not AIM_MCP_, or an invalid entry): ${mcpIn.dropped.join(', ')}`)
    }
    const { amp: _packageAmp, ...importedMetadata } = importedAgent.metadata || {}
    const agentToImport: Agent = {
      ...importedRest,
      ...(mcpIn.mcp && { mcp: mcpIn.mcp }),
      metadata: importedMetadata,
      ...typeFields(importedAgent.type, importedAgent.brain),
      ...(typeof importedCustom === 'string' && /^[a-z][a-z0-9-]{1,31}$/.test(importedCustom) ? { customType: importedCustom } : {}),
      id: newAgentId,
      name: newAgentName,
      alias: newAgentName,
      hostId: self.id,
      hostName: self.name,
      hostUrl: self.url,
      workingDirectory,
      ...(importedAgent.preferences?.defaultWorkingDirectory && {
        preferences: { ...importedAgent.preferences, defaultWorkingDirectory: mapHomeFolder(importedAgent.preferences.defaultWorkingDirectory) },
      }),
      deployment: {
        type: 'local',
        local: {
          hostname: os.hostname(),
          platform: os.platform()
        }
      },
      sessions: (importedAgent.sessions || []).map(s => ({
        ...s,
        ...(s.workingDirectory && { workingDirectory: mapHomeFolder(s.workingDirectory) }),
        status: 'offline' as const
      })),
      status: 'offline',
      lastActive: new Date().toISOString()
    }

    // Import to registry
    // The same agent, deleted here before, comes back with its key: its old entry gives way
    const deletedHere = identity ? loadAgents().find(a => a.id === agentToImport.id && a.deletedAt) : undefined
    const agents = loadAgents().filter(a => a.id !== deletedHere?.id)

    const folderTakenBy = folderOwner(agentToImport.workingDirectory, existingAgent && options.overwrite ? existingAgent.id : undefined, agents)
    if (folderTakenBy) {
      return {
        data: { success: false, warnings, errors: [folderTakenMessage(agentToImport.workingDirectory!, folderTakenBy)], stats } as AgentImportResult,
        status: 409
      }
    }

    if (existingAgent && options.overwrite) {
      // Overwrite replaces the agent with that name, never another agent that has the package's id
      if (agents.some(a => a.id === agentToImport.id && a.id !== existingAgent.id)) {
        agentToImport.id = uuidv4()
        warnings.push(`Agent ID was changed to avoid conflict`)
      }
      agentToImport.avatar = avatarForImportedId(agentToImport.avatar, importedAgent.id, agentToImport.id)
      const filteredAgents = agents.filter(a => a.id !== existingAgent.id)
      filteredAgents.push(agentToImport)
      saveAgents(filteredAgents)
      warnings.push(`Overwrote existing agent with name "${newAgentName}"`)
    } else {
      const existingById = agents.find(a => a.id === newAgentId)
      if (existingById) {
        agentToImport.id = uuidv4()
        warnings.push(`Agent ID was changed to avoid conflict`)
      }
      agentToImport.avatar = avatarForImportedId(agentToImport.avatar, importedAgent.id, agentToImport.id)
      agents.push(agentToImport)
      saveAgents(agents)
    }
    stats.registryImported = true
    if (deletedHere && fs.existsSync(deletedAmpDirOf(deletedHere.id))) {
      // Its old mail is kept, where a move keeps it: no entry is left to restore it from
      const aside = path.join(AMP_AGENTS_DIR, '.transferred')
      fs.mkdirSync(aside, { recursive: true, mode: 0o700 })
      const kept = path.join(aside, `${deletedHere.id}-${Date.now()}`)
      fs.renameSync(deletedAmpDirOf(deletedHere.id), kept)
      warnings.push(`This agent was deleted here before; the messages it had then are in ${kept}`)
    }

    // Import database
    const dbPath = path.join(tempDir, 'agent.db')
    if (fs.existsSync(dbPath)) {
      const targetDbDir = path.join(AGENTS_DIR, agentToImport.id)
      ensureDir(targetDbDir)
      const targetDbPath = path.join(targetDbDir, 'agent.db')
      fs.copyFileSync(dbPath, targetDbPath)
      stats.databaseImported = true
    } else if (manifest.contents.hasDatabase) {
      warnings.push('Manifest indicated database exists but agent.db not found in archive')
    }

    // Living-avatar loops and an uploaded picture travel with the agent (precompiled; no rendering here)
    const avatarSrc = path.join(tempDir, 'avatar')
    if (fs.existsSync(avatarSrc)) {
      const avatarDest = path.join(AGENTS_DIR, agentToImport.id, 'avatar')
      ensureDir(avatarDest)
      for (const f of fs.readdirSync(avatarSrc).filter(f => /^(idle|working|waiting|sleeping)\.mp4$|^custom(-128|-256)?\.webp$/.test(f))) {
        fs.copyFileSync(path.join(avatarSrc, f), path.join(avatarDest, f))
      }
    }

    // Canvas pages. An overwrite may give the agent a new id: the pages of the one it replaces stay
    const canvasDest = path.join(AGENTS_DIR, agentToImport.id, 'canvas')
    const canvasSources = [path.join(tempDir, 'canvas')]
    if (existingAgent && options.overwrite && existingAgent.id !== agentToImport.id) canvasSources.unshift(path.join(AGENTS_DIR, existingAgent.id, 'canvas'))
    for (const src of canvasSources) {
      const refused = copyCanvas(src, canvasDest)
      if (refused.length) warnings.push(`Canvas pages not imported: ${refused.join(', ')}`)
    }

    // The rest of its folder: task board, speaking/, memory-recalls and the like. Filtered again: a crafted package
    // must not put keys or an agent.db here. Its task board and commit index name its id, so a new id takes them along
    const folderSrc = path.join(tempDir, 'agent-folder')
    const folderDest = path.join(AGENTS_DIR, agentToImport.id)
    const secretsLeft: string[] = []
    const folderFiles = agentFolderFiles(folderSrc, secretsLeft)
    if (secretsLeft.length) warnings.push(`Agent folder files that look like secrets were not imported: ${secretsLeft.join(', ')}`)
    if (folderFiles.length) {
      ensureDir(folderDest)
      const refused = copyCanvas(folderSrc, folderDest, folderFiles)
      if (refused.length) warnings.push(`Agent folder files not imported: ${refused.join(', ')}`)
      if (agentToImport.id !== importedAgent.id) {
        for (const f of fs.readdirSync(folderDest).filter(f => /^(tasks(-[^/]+)?|commits)\.json$/.test(f) && folderFiles.includes(f))) {
          const file = path.join(folderDest, f)
          fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').split(importedAgent.id).join(agentToImport.id))
        }
      }
    }

    // Import messages
    if (!options.skipMessages) {
      const messagesDir = path.join(tempDir, 'messages')
      if (fs.existsSync(messagesDir)) {
        for (const folder of ['inbox', 'sent', 'archived'] as const) {
          const src = path.join(messagesDir, folder)
          if (fs.existsSync(src)) {
            const dest = path.join(MESSAGES_DIR, folder, newAgentName)
            ensureDir(dest)
            const files = fs.readdirSync(src).filter(f => f.endsWith('.json'))
            for (const file of files) {
              fs.copyFileSync(path.join(src, file), path.join(dest, file))
              stats.messagesImported[folder]++
            }
          }
        }
      }
    }

    const targetDir = agentToImport.workingDirectory
    // Its working folder's files (before any clone: they hold the uncommitted work), into a folder that is missing or empty: never over someone's files
    const workdirTar = path.join(tempDir, 'workdir.tar')
    if (fs.existsSync(workdirTar) && targetDir) {
      if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
        warnings.push(`${targetDir} already has files here, so the working folder in the package was not unpacked`)
      } else {
        try {
          unpackWorkingFolder(workdirTar, targetDir)
          stats.workingFolderImported = true
        } catch (error) {
          warnings.push(`The working folder was not unpacked: ${error instanceof Error ? error.message : error}`)
        }
      }
    }

    // F168: the items from outside the working folder its estate.yaml carried, under this home folder. Checked again (a
    // package can be crafted): an item is written only where nothing is yet, never in a dot-folder, ~/Library or a
    // node_modules, never through a symlink, never inside a git repository or an agent's working folder
    const estateSrc = path.join(tempDir, ESTATE_PACKAGE_DIR)
    const estateIn = manifest.contents?.estate
    const writtenRoots: string[] = [] // the report names what was written here, not what the package claims
    if (fs.existsSync(estateSrc)) {
      const home = os.homedir()
      const roots = (Array.isArray(estateIn?.carried) ? estateIn.carried : []).filter((r): r is string => typeof r === 'string' && !estatePathRefusal(r))
      const workingFolders = loadAgents().map(a => a.workingDirectory).filter((w): w is string => !!w)
      const kept: string[] = [], notWritten: string[] = []
      let written = 0
      for (const root of new Set(roots)) {
        try {
          const refusal = estateRootRefusal(home, root, workingFolders)
          if (refusal === 'exists') { kept.push(`~/${root}`); continue }
          if (refusal) { notWritten.push(`~/${root} (${refusal})`); continue }
          const st = fs.lstatSync(path.join(estateSrc, root), { throwIfNoEntry: false })
          const files = st?.isDirectory() ? regularFiles(estateSrc, rel => (estatePathRefusal(rel) ? !!notWritten.push(`~/${rel}`) : false), root) : st?.isFile() ? [root] : []
          const failed = copyCanvas(estateSrc, home, files)
          written += files.length - failed.length
          if (files.length > failed.length) writtenRoots.push(root)
          notWritten.push(...failed.map(f => `~/${f}`))
        } catch (error) {
          notWritten.push(`~/${root} (${error instanceof Error ? error.message : error})`)
        }
      }
      stats.estateFilesImported = written
      if (kept.length) warnings.push(`Already on this host, kept as they are (estate.yaml): ${kept.join(', ')}`)
      if (notWritten.length) warnings.push(`Not written (estate.yaml): ${notWritten.join(', ')}`)
    }
    // Secret items, from the sealed box only. A sealed box proves nothing about the sender (anyone on the network can
    // ask for a one-time key), so they are never written into place here, where a crafted one could plant a config that
    // runs: they land in the agent's own estate-secrets/ (0700, never exported in clear), modes kept, and the agent puts
    // them in place itself. Named by count, never by file
    const secretNames = Object.keys(sealedEstate).filter(n => n !== 'estate-modes.json')
    let secretsAt: string | undefined
    if (secretNames.length) {
      const staging = path.join(AGENTS_DIR, agentToImport.id, ESTATE_SECRETS_DIR)
      let modes: Record<string, unknown> = {}
      try { modes = JSON.parse(sealedEstate['estate-modes.json']?.toString('utf-8') || '{}') } catch { /* defaults below */ }
      // owner bits only: a secret never comes out wider than it went in, and never readable by others here
      const modeOf = (rel: string, fallback: number) => (typeof modes[rel] === 'number' ? (modes[rel] as number) & 0o700 : fallback)
      let written = 0, kept = 0, refused = 0
      try {
        if (fs.lstatSync(path.join(AGENTS_DIR, agentToImport.id), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('symlink')
        fs.mkdirSync(staging, { recursive: true, mode: 0o700 })
        if (fs.lstatSync(staging).isSymbolicLink()) throw new Error('symlink')
        fs.chmodSync(staging, 0o700)
      } catch { refused = secretNames.length }
      for (const name of refused ? [] : secretNames) {
        const rel = name.slice(ESTATE_PACKAGE_DIR.length + 1)
        const target = path.join(staging, ...rel.split('/'))
        try {
          if (estatePathRefusal(rel, true) || !isInsideDir(staging, target)) { refused++; continue }
          let onTheWay = false
          for (let p = path.dirname(target); p !== staging && isInsideDir(staging, p); p = path.dirname(p)) {
            if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) onTheWay = true
          }
          if (onTheWay) { refused++; continue }
          if (fs.lstatSync(target, { throwIfNoEntry: false })) { kept++; continue }
          const segs = rel.split('/')
          for (let i = 1; i < segs.length; i++) {
            const dir = path.join(staging, ...segs.slice(0, i))
            if (fs.existsSync(dir)) continue
            fs.mkdirSync(dir)
            fs.chmodSync(dir, modeOf(segs.slice(0, i).join('/'), 0o700) | 0o700)
          }
          fs.writeFileSync(target, sealedEstate[name], { mode: 0o600, flag: 'wx' })
          fs.chmodSync(target, modeOf(rel, 0o600))
          written++
        } catch { refused++ }
      }
      if (written) secretsAt = staging
      if (written) warnings.push(`Secret items (estate.yaml) arrived sealed, ${written} file(s) with their modes, in ${staging}: the agent puts them in place`)
      if (kept) warnings.push(`${kept} secret file(s) were already there and were kept as they are (estate.yaml)`)
      if (refused) warnings.push(`${refused} secret file(s) were not written (estate.yaml): a refused path or a symlink on the way`)
    } else if ((estateIn?.secretCarried?.length ?? 0) > 0 && (options.newId || options.skipKeys)) {
      warnings.push('The secret items in estate.yaml travel only with the agent itself (a move): a copy does not get them')
    }
    warnings.push(...estateReportLines({ ...(estateIn && typeof estateIn === 'object' ? estateIn : {}), carried: writtenRoots }))

    // Clone repositories
    const clonedRepos: Repository[] = []
    if (options.cloneRepositories && manifest.repositories && manifest.repositories.length > 0) {
      for (const repo of manifest.repositories) {
        const mapping = options.repositoryMappings?.find(m => m.remoteUrl === repo.remoteUrl)
        if (mapping?.skip) {
          repositoryResults.push({
            name: repo.name,
            remoteUrl: repo.remoteUrl,
            status: 'skipped'
          })
          stats.repositoriesSkipped = (stats.repositoriesSkipped || 0) + 1
          continue
        }

        let targetPath: string
        if (mapping?.localPath) {
          targetPath = mapping.localPath
        } else if (repo.originalPath) {
          targetPath = repo.originalPath
        } else {
          // The name comes from the manifest: keep the clone inside ~/repos.
          const reposDir = path.join(os.homedir(), 'repos')
          targetPath = path.join(reposDir, String(repo.name))
          if (!isInsideDir(reposDir, targetPath)) {
            repositoryResults.push({
              name: repo.name,
              remoteUrl: repo.remoteUrl,
              status: 'failed',
              error: 'Refusing to clone: repository name leaves the repos directory'
            })
            continue
          }
        }

        const result = cloneRepository(repo, targetPath)
        repositoryResults.push(result)

        if (result.status === 'cloned') {
          stats.repositoriesCloned = (stats.repositoriesCloned || 0) + 1
          clonedRepos.push({
            name: repo.name,
            remoteUrl: repo.remoteUrl,
            localPath: result.localPath!,
            defaultBranch: repo.defaultBranch,
            isPrimary: repo.isPrimary,
            lastSynced: new Date().toISOString()
          })
        } else if (result.status === 'exists') {
          clonedRepos.push({
            name: repo.name,
            remoteUrl: repo.remoteUrl,
            localPath: result.localPath!,
            defaultBranch: repo.defaultBranch,
            isPrimary: repo.isPrimary
          })
          warnings.push(`Repository ${repo.name} already exists at ${result.localPath}`)
        } else if (result.status === 'failed') {
          warnings.push(`Failed to clone ${repo.name}: ${result.error}`)
        }
      }

      if (clonedRepos.length > 0) {
        const agents = loadAgents()
        const agentIndex = agents.findIndex(a => a.id === agentToImport.id)
        if (agentIndex >= 0) {
          agents[agentIndex].tools.repositories = clonedRepos
          const primaryRepo = clonedRepos.find(r => r.isPrimary) || clonedRepos[0]
          if (primaryRepo && !agents[agentIndex].workingDirectory) {
            agents[agentIndex].workingDirectory = primaryRepo.localPath
            if (!agents[agentIndex].preferences) {
              agents[agentIndex].preferences = {}
            }
            agents[agentIndex].preferences!.defaultWorkingDirectory = primaryRepo.localPath
          }
          saveAgents(agents)
          agentToImport.tools.repositories = clonedRepos
        }
      }
    }

    // Import skills
    const skillsDir = path.join(tempDir, 'skills')
    if (fs.existsSync(skillsDir) && !options.skipSkills) {
      const targetSkillsDir = path.join(AGENTS_DIR, agentToImport.id, 'skills')
      ensureDir(targetSkillsDir)

      const customSkillsDir = path.join(skillsDir, 'custom')
      if (fs.existsSync(customSkillsDir)) {
        const skillFolders = fs.readdirSync(customSkillsDir, { withFileTypes: true })
          .filter(d => d.isDirectory())

        for (const skillFolder of skillFolders) {
          const srcPath = path.join(customSkillsDir, skillFolder.name)
          const destPath = path.join(targetSkillsDir, skillFolder.name)
          ensureDir(destPath)

          const files = fs.readdirSync(srcPath)
          for (const file of files) {
            fs.copyFileSync(path.join(srcPath, file), path.join(destPath, file))
          }
        }
      }
    }

    // Import hooks
    const hooksDir = path.join(tempDir, 'hooks')
    if (fs.existsSync(hooksDir) && !options.skipHooks) {
      const targetHooksDir = path.join(AGENTS_DIR, agentToImport.id, 'hooks')
      ensureDir(targetHooksDir)

      const hooksManifestPath = path.join(hooksDir, 'hooks.json')
      if (fs.existsSync(hooksManifestPath)) {
        const hooksManifest = JSON.parse(fs.readFileSync(hooksManifestPath, 'utf-8'))

        const hookFiles = fs.readdirSync(hooksDir).filter(f => f !== 'hooks.json')
        for (const file of hookFiles) {
          fs.copyFileSync(path.join(hooksDir, file), path.join(targetHooksDir, file))
        }

        const agents = loadAgents()
        const agentIndex = agents.findIndex(a => a.id === agentToImport.id)
        if (agentIndex >= 0) {
          const updatedHooks: Record<string, string> = {}
          for (const [event, _scriptPath] of Object.entries(hooksManifest)) {
            const hookFile = hookFiles.find(f => f === path.basename(_scriptPath as string))
            if (hookFile) {
              updatedHooks[event] = `./hooks/${hookFile}`
            }
          }
          agents[agentIndex].hooks = updatedHooks
          saveAgents(agents)
          agentToImport.hooks = updatedHooks
        }
      }
    }

    // The AMP folder may have changed since the check above: a key that appeared in between is never written over.
    // The rest is imported already, so the key is left out: no proof goes back, and a move keeps the agent at its source
    const nowHex = identity && agentToImport.id === importedAgent.id ? publicHexIn(path.join(AMP_AGENTS_DIR, agentToImport.id, 'keys', 'public.pem'))?.toLowerCase() : undefined
    if (identity && nowHex && nowHex !== identity.ampHex?.toLowerCase() && nowHex !== identity.publicHex.toLowerCase()) {
      console.warn(`[Import] key_conflict for agent ${agentToImport.id}: another key appeared in its AMP folder during the import; the package's key was not installed`)
      warnings.push('Another key appeared in the agent\'s AMP folder during the import, so the package\'s key and devices were not installed. The agent was imported without its messaging identity; a move keeps it on the source host too.')
      identity = null
      keyRaced = true
    }

    // The AMP identity: the same keys, the same address, written where the agent's AMP tools read them (0700/0600).
    // Its private key is there before it wakes, so the wake does not run amp-init
    if (identity && agentToImport.id === importedAgent.id) {
      const oldAddress: string = identity.config?.agent?.address || ''
      const address = identity.address
      const staging = path.join(tempDir, 'amp-out')
      if (fs.existsSync(ampSrc)) copyPrivate(ampSrc, staging)
      fs.rmSync(path.join(staging, 'sealed.json'), { force: true })
      // registrations (API keys) travel only sealed: a clear copy in the package is not trusted
      fs.rmSync(path.join(staging, 'registrations'), { recursive: true, force: true })
      if (options.skipMessages) fs.rmSync(path.join(staging, 'messages'), { recursive: true, force: true })
      fs.mkdirSync(path.join(staging, 'keys'), { recursive: true, mode: 0o700 })
      fs.writeFileSync(path.join(staging, 'keys', 'private.pem'), identity.privatePem, { mode: 0o600 })
      fs.writeFileSync(path.join(staging, 'keys', 'public.pem'), identity.publicPem, { mode: 0o600 })
      const fingerprint = calculateFingerprint(identity.publicHex)
      const config = identity.config || { version: '1.1', provider: { domain: 'aimaestro.local', maestro_url: 'http://localhost:23000' } }
      config.agent = { ...(config.agent || {}), name: newAgentName, address, tenant: identity.org, fingerprint, id: agentToImport.id }
      fs.writeFileSync(path.join(staging, 'config.json'), JSON.stringify(config, null, 2), { mode: 0o600 })
      if (!options.skipRegistrations) {
        for (const [name, bytes] of Object.entries(identity.secrets)) {
          fs.mkdirSync(path.join(staging, 'registrations'), { recursive: true, mode: 0o700 })
          fs.writeFileSync(path.join(staging, name), bytes, { mode: 0o600 })
          stats.registrationsImported = (stats.registrationsImported || 0) + 1
        }
      }
      copyPrivate(staging, path.join(AMP_AGENTS_DIR, agentToImport.id))
      updateIndex(newAgentName, agentToImport.id)
      endDeregistration(fingerprint) // it was deleted here once, and the operator brings it back
      // The provider's record of the key, as /api/v1/register keeps it (public key only)
      saveKeyPair(agentToImport.id, { privatePem: '', publicPem: identity.publicPem, publicHex: identity.publicHex, fingerprint })

      const agents = loadAgents()
      const agentIndex = agents.findIndex(a => a.id === agentToImport.id)
      if (agentIndex >= 0) {
        agents[agentIndex].ampIdentity = {
          fingerprint,
          publicKeyHex: identity.publicHex,
          keyAlgorithm: 'Ed25519',
          createdAt: identity.config?.agent?.createdAt || new Date().toISOString(),
          ampAddress: address,
          tenant: identity.org || 'default'
        }
        // The key is registered here, as /api/v1/register records it: without registeredVia the name counts as
        // unregistered, so only the agent's own session may claim it and amp-send from elsewhere gets name_taken
        // instead of proof_required. 'transfer', not 'amp-v1-api': that one marks an external agent (pullsFromRelay)
        // Only what this host vouches for: nothing from the package (no delivery webhook, did or old API key hash)
        agents[agentIndex].ampRegistered = true
        agents[agentIndex].metadata = {
          ...agents[agentIndex].metadata,
          amp: { address, tenant: identity.org || 'default', fingerprint, registeredVia: 'transfer', registeredAt: new Date().toISOString() },
        }
        saveAgents(agents)
        agentToImport.ampIdentity = agents[agentIndex].ampIdentity
        agentToImport.metadata = agents[agentIndex].metadata
      }
      stats.keysImported = true
      // The source deletes its copy only on this proof that the key is installed here (lib/transfer-seal)
      if (identity.keyId) identityProof = proveKeyInstalled(identity.privatePem, identity.keyId, agentToImport.id)
      if (address !== oldAddress) warnings.push(`The agent's address is now ${address}${oldAddress ? ` (was ${oldAddress})` : ''}`)
    } else if (identity) {
      warnings.push('The agent got a new id here, so its messaging identity stayed behind: it makes a new one when it wakes')
    } else if (packagePublicPem && !keyRaced) {
      warnings.push('Imported without the agent\'s messaging identity: it makes a new one when it wakes, and peers that know the old key will refuse it until they trust the new one')
    }

    // Its schedule (lib/agent-schedule): readSchedule sets the agent id it reads
    if (fs.existsSync(path.join(tempDir, 'schedule.json'))) {
      ensureDir(path.join(AGENTS_DIR, agentToImport.id))
      fs.copyFileSync(path.join(tempDir, 'schedule.json'), path.join(AGENTS_DIR, agentToImport.id, 'schedule.json'))
    }
    // Its schedules from the old host's schedules.json. Only for the same agent: a copy under a new id would run the
    // same prompts a second time, so they are left out (it can be given its own)
    const hostSchedules = readJsonFile(path.join(tempDir, 'host-schedules.json'))
    if (Array.isArray(hostSchedules) && hostSchedules.length) {
      if (agentToImport.id === importedAgent.id) {
        stats.schedulesImported = addAgentSchedules(agentToImport.id, newAgentName, hostSchedules)
        if (stats.schedulesImported < hostSchedules.length) warnings.push(`${hostSchedules.length - stats.schedulesImported} of the agent's schedules were not added: already here, or not valid`)
      } else {
        warnings.push(`The agent's ${hostSchedules.length} schedule(s) were not copied: this is another agent (a new id), and it would run them a second time`)
      }
    }

    // Claude Code transcripts, renamed to the folder the new working directory gives (lib/claude-projects)
    const transcriptsSrc = path.join(tempDir, 'transcripts')
    if (fs.existsSync(transcriptsSrc) && targetDir) {
      const encoded = encodeClaudeProjectDir(targetDir)
      if (encoded.length > 200) {
        warnings.push(`The conversations were not imported: Claude Code names the folder for ${targetDir} with a hash this host cannot reproduce`)
      } else {
        // force false: a conversation already here is kept
        fs.cpSync(transcriptsSrc, path.join(CLAUDE_PROJECTS_DIR(), encoded), { recursive: true, force: false, errorOnExist: false })
        stats.transcriptsImported = true
      }
    }

    // Its devices (ADP) and the key they trust. A copy under a new id, or an import without keys, must not sign as it
    if (!options.skipKeys && !keyRaced && agentToImport.id === importedAgent.id) {
      const devicesSrc = path.join(tempDir, 'devices')
      const devicesDest = path.join(AGENTS_DIR, agentToImport.id, 'devices')
      if (sealed['devices/identity.json']) {
        fs.mkdirSync(devicesSrc, { recursive: true, mode: 0o700 })
        fs.writeFileSync(path.join(devicesSrc, 'identity.json'), sealed['devices/identity.json'], { mode: 0o600 })
      }
      if (fs.existsSync(path.join(devicesSrc, 'identity.json'))) {
        if (fs.existsSync(path.join(devicesDest, 'identity.json'))) {
          warnings.push('This host already has a device key for this agent: it is kept, and the devices in the export were not imported')
        } else {
          try {
            importDevices(devicesSrc, devicesDest)
            stats.devicesImported = true
            warnings.push('The agent\'s devices came with it. A device that connects to its host by itself, such as a phone or a board, must be set up again for this host')
          } catch (error) {
            warnings.push(`The agent's devices were not imported: ${error instanceof Error ? error.message : error}`)
          }
        }
      } else if (manifest.contents?.devices === 'left-out') {
        warnings.push('This agent has devices, but the export was made without them')
      }
    }

    // Registrations hold API keys: they travel only sealed (above). A clear copy from an older package is not trusted
    if (fs.existsSync(path.join(tempDir, 'registrations'))) {
      warnings.push('The package\'s provider registrations were not imported (they come only sealed in a move); the agent registers again when it first sends')
    }

    // F168: an agent with an estate checks itself, in its own session: the server never runs its scripts
    if (targetDir && (fs.existsSync(path.join(targetDir, ESTATE_FILE)) || fs.existsSync(path.join(targetDir, 'tools', 'estate.sh')))) {
      try {
        await tellMovedAgent(agentToImport, manifest.contents?.estate, secretsAt)
      } catch (error) {
        warnings.push(`The agent was not told to check its estate (${error instanceof Error ? error.message : error}): ask it to run tools/estate.sh check`)
      }
    }

    const result: AgentImportResult = {
      success: true,
      agent: agentToImport,
      warnings,
      errors,
      stats,
      repositoryResults: repositoryResults.length > 0 ? repositoryResults : undefined,
      ...(identityProof ? { identityProof } : {})
    }

    return { data: result, status: 200 }

  } catch (error) {
    console.error('Failed to import agent:', error)
    errors.push(error instanceof Error ? error.message : 'Unknown error')

    const result: AgentImportResult = {
      success: false,
      warnings,
      errors,
      stats
    }

    return { data: result, status: 500 }
  } finally {
    try {
      if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
      if (zipDir) fs.rmSync(zipDir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * The message a moved agent finds in its inbox when it next runs (F168). The server tells it to run its own
 * bootstrap and estate check rather than running them: they are files the agent can write, and the server would run
 * them with its own rights. The agent reads the message in its own session, through the usual wake paths.
 */
async function tellMovedAgent(agent: Agent, estate: unknown, secretsAt?: string): Promise<void> {
  const { sendFromUI } = await import('@/lib/message-send')
  const restore = estateReportLines({ restoredByAgent: (estate as { restoredByAgent?: unknown } | undefined)?.restoredByAgent }).map(l => `- ${l}`)
  await sendFromUI({
    // a name no agent can have (names are [a-zA-Z0-9_-]), so it never resolves to one; this host vouches for it
    from: 'aimaestro:transfer',
    fromAlias: 'AI Maestro',
    fromVerified: true,
    to: agent.id,
    toAlias: agent.name,
    subject: 'You arrived on this host: check your estate',
    content: {
      type: 'request',
      message: [
        'AI Maestro moved or copied you to this host (Transfer or Import). Before other work:',
        '1. Run tools/bootstrap.sh if you have it (it rebuilds what the move did not carry).',
        '2. Run tools/estate.sh check.',
        '3. Report the result to the operator. The old host keeps its copy of your files until the operator deletes it, so say plainly whether the check passed.',
        ...(secretsAt ? ['', `Your secret items (estate.yaml secret: true) arrived in ${secretsAt}, laid out as under your home folder, with their modes. Move each one into place yourself (mkdir -p, then mv; never over a file that is there), then delete that folder.`] : []),
        ...(restore.length ? ['', 'Not carried by the transfer, for you to restore:', ...restore] : []),
      ].join('\n'),
    },
    priority: 'high',
    fromParty: { kind: 'system' },
  } as Parameters<typeof sendFromUI>[0])
}

/** The most a multipart upload (the old form) may hold: both import routes read it into memory. */
export const MULTIPART_IMPORT_CAP = 400 * 1024 * 1024
export const MULTIPART_TOO_BIG = `This package is larger than ${MULTIPART_IMPORT_CAP / 1048576} MB, more than a multipart upload carries. Send it as the request body with Content-Type: application/zip (options as JSON in X-Import-Options); the transfer and the Import dialog do.`

/** The most a streamed package may hold: AIMAESTRO_IMPORT_MAX_BYTES, default 50 GB (a memory database can be GBs). */
export function importMaxBytes(): number {
  const n = Number(process.env.AIMAESTRO_IMPORT_MAX_BYTES)
  return Number.isFinite(n) && n > 0 ? n : 50 * 1024 ** 3
}

/** X-Import-Options / the form's options: a JSON object, else null (the routes answer 400). */
export function parseImportOptions(text: string | null | undefined): AgentImportOptions | null {
  if (!text) return {}
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? v as AgentImportOptions : null
  } catch {
    return null
  }
}

const tooLarge = (message: string, status = 413): ServiceResult<AgentImportResult> =>
  ({ data: { success: false, error: status === 413 ? 'too_large' : 'no_space', message, warnings: [], errors: [message], stats: { registryImported: false, databaseImported: false, messagesImported: { inbox: 0, sent: 0, archived: 0 } } } as AgentImportResult, status })

/**
 * Import a package sent as the request body: streamed to a private temp file, never held in memory. Stops past
 * importMaxBytes(), and refuses before reading when the temp folder lacks room for the zip and its unpacked copy.
 */
export async function importAgentFromStream(body: NodeJS.ReadableStream, options: AgentImportOptions = {}, contentLength?: number): Promise<ServiceResult<AgentImportResult>> {
  const max = importMaxBytes()
  const tooBig = `This package is larger than ${Math.round(max / 1048576)} MB, the most this host takes (set AIMAESTRO_IMPORT_MAX_BYTES to raise it).`
  if (contentLength && contentLength > max) return tooLarge(tooBig)
  if (contentLength) {
    // the zip, then its unpacked copy, both in the temp folder
    const { bavail, bsize } = fs.statfsSync(os.tmpdir())
    const need = 2 * contentLength + 512 * 1024 * 1024
    if (bavail * bsize < need) return tooLarge(`Not enough free space in ${os.tmpdir()} for this package: it needs about ${Math.round(need / 1048576)} MB.`, 507)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimaestro-upload-'))
  try {
    const file = path.join(dir, 'package.zip')
    let seen = 0
    let over = false
    const count = new Transform({
      transform(chunk: Buffer, _enc, done) {
        seen += chunk.length
        if (seen > max) { over = true; return done(new Error('too large')) }
        done(null, chunk)
      }
    })
    try {
      await pipeline(body, count, fs.createWriteStream(file, { mode: 0o600 }))
    } catch (error) {
      if (over) return tooLarge(tooBig)
      throw error
    }
    return await importAgent(file, options)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Transfer an agent to another AI Maestro instance.
 */
export async function transferAgent(
  agentIdOrName: string,
  body: TransferRequest,
  caller?: PolicyParty
): Promise<ServiceResult<TransferResult>> {
  // F169: a move pauses the host's pull of the agent's outside mail (on disk, and waits for a pull in flight), so
  // this host stops acking mail the target will own. Lifted when the move fails or the agent stays on both hosts
  const agent = resolveAgent(agentIdOrName)
  const pausing = body?.mode === 'move' && !!agent && !isRemoteAgent(agent)
  if (pausing) {
    try { await pauseExternalPull(agent!.id) } catch (error) {
      return operationFailed('pause the pull of outside mail', (error as Error).message)
    }
  }
  const flags = { keepPaused: false }
  try {
    return await transferAgentNow(agentIdOrName, body, caller, flags)
  } finally {
    if (pausing && !flags.keepPaused) resumeExternalPull(agent!.id)
  }
}

async function transferAgentNow(
  agentIdOrName: string,
  body: TransferRequest,
  caller: PolicyParty | undefined,
  flags: { keepPaused: boolean }
): Promise<ServiceResult<TransferResult>> {
  const agent = resolveAgent(agentIdOrName)
  if (!agent) {
    return notFound('Agent', agentIdOrName)
  }
  if (isRemoteAgent(agent)) return invalidRequest(REMOTE_EXPORT_REFUSED)
  // A clone is checked as a move too: either way the agent leaves for another host
  const refused = governanceCheck('agent.move', agentParty(agent), caller)
  if (refused) return policyDeniedResult(refused)

  const { targetHostId, mode, newAlias, cloneRepositories } = body

  // Only a peer in hosts.json: the private key, the working folder and the conversations go there, and a move then
  // deletes the agent here. A URL in the request is never used.
  if (!targetHostId) {
    return missingField('targetHostId')
  }
  const targetHost = getHostById(targetHostId)
  if (!targetHost?.url || isSelfHost(targetHost)) {
    return invalidField('targetHostId', `"${targetHostId}" is not one of this host's peers (hosts.json). An agent moves only to a known host.`)
  }
  const normalizedUrl = targetHost.url.replace(/\/+$/, '')

  // A move packs the agent as it is now: a session still running would go on working here after the snapshot, and
  // that work would stay behind in an orphan session. Refused, rather than stopped mid-turn once the package has left
  if (mode === 'move') {
    const name = agent.name || agent.alias || ''
    for (const i of new Set([0, ...(agent.sessions || []).map(s => s.index ?? 0)])) {
      const sessionName = computeSessionName(name, i)
      if (name && await getRuntime().sessionExists(sessionName)) {
        return serviceError('invalid_state', `"${name}" is running (session ${sessionName}). Hibernate it first, then move it.`, 409)
      }
    }
  }

  // Step 1, a move only: a one-time key from the target; the agent's private key is sealed to it and to nothing else.
  // A clone is another agent: it gets a new id and makes its own identity when it wakes
  let sealTo: { keyId: string; publicKey: string } | undefined
  let targetFeatures: unknown[] = []
  if (mode === 'move') {
    try {
      const r = await fetch(`${normalizedUrl}/api/agents/import/seal-key`, { method: 'POST' })
      const j = r.ok ? await r.json() : null
      if (typeof j?.keyId === 'string' && typeof j?.publicKey === 'string') sealTo = { keyId: j.keyId, publicKey: j.publicKey }
      if (Array.isArray(j?.features)) targetFeatures = j.features
    } catch { /* below */ }
    if (!sealTo) {
      return operationFailed('get a one-time key from the target host', 'The target host did not give a one-time key for the agent\'s identity (POST /api/agents/import/seal-key). Update AI Maestro there and try again.')
    }
    // The device key travels only in the box. An older target ignores it there: it would take the AMP key without the
    // devices, and the agent would stay on both hosts with its private key
    if (fs.existsSync(path.join(AGENTS_DIR, agent.id, 'devices', 'identity.json')) && !targetFeatures.includes('sealed-devices')) {
      return operationFailed('move the agent', 'The target runs an older AI Maestro that cannot take the device key sealed. Update it first.')
    }
  }

  // Step 2: export the agent to a file
  // F168: estate.yaml only for a target that takes it (an older one would drop estate/ and the excluded paths unseen).
  // A clone asks no seal key, so it does not know: it goes as before, the whole working folder
  const estateTaken = mode === 'move' && targetFeatures.includes('estate')
  const hasEstate = !!(body.workingFolder !== false && agent.workingDirectory && fs.existsSync(path.join(agent.workingDirectory, ESTATE_FILE)))
  const exported = await exportAgentZip(agent.id, { devices: mode === 'move', sealTo, workingFolder: body.workingFolder !== false, estate: estateTaken })
  if (!exported.data || isServiceError(exported.data)) return exported as ServiceResult<never>
  const { filePath } = exported.data

  const importOptions: AgentImportOptions = {}
  if (newAlias) importOptions.newAlias = newAlias
  if (cloneRepositories) importOptions.cloneRepositories = true
  if (mode !== 'move') { importOptions.newId = true; importOptions.skipKeys = true }

  let importResponse: Response
  try {
    // Step 3: send it as the request body (the import streams it to disk); openAsBlob streams it from the file
    importResponse = await fetch(`${normalizedUrl}/api/agents/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip', 'X-Import-Options': JSON.stringify(importOptions) },
      body: await fs.openAsBlob(filePath, { type: 'application/zip' })
    })
  } finally {
    removeExport(filePath)
  }

  if (!importResponse.ok) {
    const errorText = await importResponse.text()
    let errorMessage = 'Failed to import on target host'
    try {
      const errorJson = JSON.parse(errorText)
      errorMessage = errorJson.message || errorJson.error || errorMessage
    } catch {
      errorMessage = errorText || errorMessage
    }
    return operationFailed('import on target host', errorMessage)
  }

  const importResult = await importResponse.json()
  if (hasEstate && !estateTaken && Array.isArray(importResult?.warnings)) {
    importResult.warnings.push(mode === 'move'
      ? 'The other host runs an older AI Maestro, so estate.yaml was not used: the whole working folder went, and nothing from outside it. Update that host to carry the estate.'
      : 'A clone does not use estate.yaml: the whole working folder went, and nothing from outside it.')
  }
  const stayBoth = (warning: string): ServiceResult<TransferResult> => ({
    data: { success: true, mode, newAgentId: importResult.agent?.id, newAlias: importResult.agent?.alias, targetHost: normalizedUrl, warning, importResult },
    status: 200
  })

  // A move deletes the device key here. When the other host did not take it (an older version), that would be the only one
  if (mode === 'move' && fs.existsSync(path.join(AGENTS_DIR, agent.id, 'devices', 'identity.json')) && !importResult.stats?.devicesImported) {
    return stayBoth('The other host did not take the agent\'s devices, so the agent stays here too. Update that host, or delete the agent you do not want.')
  }

  // A move takes the private key away from here only once the other host proves it holds it: a signature over this
  // transfer's key id and the agent id, checked against the agent's public key. "keysImported" alone is not trusted
  const ampDir = path.join(AMP_AGENTS_DIR, agent.id)
  const publicPem = readTextFile(path.join(ampDir, 'keys', 'public.pem'))
  if (mode === 'move' && sealTo && publicPem && (readTextFile(path.join(ampDir, 'keys', 'private.pem')) || '').trim()
    && !checkKeyProof(publicPem, sealTo.keyId, agent.id, importResult.identityProof)) {
    return stayBoth('The other host did not prove it kept the agent\'s messaging identity, so the agent stays here too. Update that host, or delete the agent you do not want.')
  }

  // Step 4: If move mode, remove the agent here. The registry first, then its in-memory Agent, so no subconscious
  // tick brings a folder back; each step on its own, so one failure does not skip the rest
  if (mode === 'move') {
    const failed: string[] = []
    const step = async (what: string, fn: () => unknown) => {
      try { await fn() } catch (error) {
        console.error(`[Transfer] Move of ${agent.id}: ${what} failed:`, error)
        failed.push(what)
      }
    }
    const sessionName = agent.name || agent.alias
    // B063 rule 3: the target proved it holds the key, so the directory names it as home now, before this host lets go;
    // the next syncLocal here then leaves the entry alone instead of tombstoning it. Best effort: a miss heals in one poll
    try {
      const dir = loadDirectory()
      if (dir[entryKey('agent', agent.id)] && writeLocal(dir, 'agent', agent.id, { home: targetHost.id }, getSelfHostId())) saveDirectory(dir)
    } catch (error) {
      console.warn(`[Transfer] Move of ${agent.id}: could not write the new home to the directory:`, (error as Error).message)
    }
    await step('registry entry', () => saveAgents(loadAgents().filter(a => a.id !== agent.id)))
    await step('in-memory agent', () => unloadAgent(agent.id)) // its subconscious runs on the other host now
    await step('schedules', () => deleteSchedulesByAgent(agent.id)) // the other host runs them now
    await step('devices', () => dropAgentDevices(agent.id))
    await step('agent folder', () => moveAgentFolderAside(agent.id))
    if (sessionName) {
      for (const box of ['inbox', 'sent', 'archived']) {
        await step(`${box} messages`, () => fs.rmSync(path.join(MESSAGES_DIR, box, sessionName), { recursive: true, force: true }))
      }
    }
    // Its AMP dir holds the private key the other host now has: one host signs as the agent. It is kept aside
    // (0700), not deleted, so the key is never lost even if the other host loses it
    await step('AMP folder', () => {
      if (!fs.existsSync(ampDir)) return
      const aside = path.join(AMP_AGENTS_DIR, '.transferred')
      fs.mkdirSync(aside, { recursive: true, mode: 0o700 })
      fs.renameSync(ampDir, path.join(aside, `${agent.id}-${Date.now()}`))
    })
    if (sessionName) await step('AMP index', () => removeFromIndex(sessionName))
    // Half removed here: the agent may still be in this registry with its registrations, so it is never pulled here again
    if (failed.length) flags.keepPaused = true
    if (failed.length) {
      return {
        data: {
          success: true,
          mode,
          newAgentId: importResult.agent?.id,
          newAlias: importResult.agent?.alias,
          targetHost: normalizedUrl,
          warning: `Agent transferred, but removing it here did not finish (${failed.join(', ')}). Manual cleanup may be needed.`,
          importResult
        },
        status: 200
      }
    }
  }

  return {
    data: {
      success: true,
      mode,
      newAgentId: importResult.agent?.id,
      newAlias: importResult.agent?.alias,
      targetHost: normalizedUrl,
      importResult
    },
    status: 200
  }
}

/**
 * A folder under another user's home (`/home/<user>/…`, `/Users/<user>/…`) that does not exist here is moved to the
 * same place under this host's home. Anything else is kept as it is.
 */
export function mapHomeFolder(dir: string | undefined, home: string = os.homedir(), exists: (p: string) => boolean = fs.existsSync): string | undefined {
  if (!dir || exists(dir)) return dir
  const m = dir.match(/^\/(?:home|Users)\/[^/]+(\/.*)?$/)
  if (!m) return dir
  const mapped = home + (m[1] || '')
  return mapped === dir ? dir : mapped
}
