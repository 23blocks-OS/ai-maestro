/**
 * An agent's estate.yaml (F168, docs/design/transfer-estate.md): one item per path the agent needs, and where each
 * comes from. Transfer reads it to leave out what the agent rebuilds, carry what lives outside the working folder,
 * and report the rest as restored by the agent. Nothing here runs anything the agent wrote.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { safeYaml } from '@/lib/safe-matter'

export const ESTATE_FILE = 'estate.yaml'
/** Where carried items go in the package, by their path under the home folder */
export const ESTATE_PACKAGE_DIR = 'estate'
const MAX_FILE_BYTES = 1024 * 1024
const MAX_ITEMS = 500
const CARRIED_SOURCES = new Set(['host', 'board'])

export interface EstateReport {
  /** Carried in the package, as paths under the home folder */
  carried: string[]
  /** Carried already by Transfer as the agent's own data (agent folder, AMP folder) */
  carriedWithAgent: string[]
  /** Not carried: the agent restores them (git, clone, sync, rebuild, or transfer: exclude) */
  restoredByAgent: { path: string; source: string; how?: string }[]
  /** Items marked secret: true, carried only in the sealed box of a move; listed by item path, never by file */
  secretCarried?: string[]
  refused: { path: string; reason: string }[]
  error?: string
}

export interface EstatePlan extends EstateReport {
  /** Paths inside the working folder (relative, no trailing slash) left out of the tar and the size count */
  excludes: string[]
  /** secret: true items to carry sealed: the item as written, and its path under the home folder */
  secrets: { path: string; rel: string }[]
}

const inside = (dir: string, p: string) => {
  const rel = path.relative(dir, p)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

/**
 * Folders a secret item may never be written into: login keys, other agents' data (the agent's own AMP folder travels
 * on its own path), and places whose files run at login. shortcut: a fixed list; extend it when a tool adds one.
 */
const SECRET_NEVER = ['.ssh', '.gnupg', '.aimaestro', '.agent-messaging', '.local', '.config/autostart', '.config/systemd', '.config/environment.d']

/**
 * Why a path under the home folder (relative) may not be carried or written, or null. The same rule as a working
 * folder a package unpacks into (isOrdinaryHomeFolder): nothing in a dot-folder (keys, shell start-up files, other
 * agents' data) and nothing in ~/Library (launch agents), so a package cannot plant something that runs. A secret
 * item (only in the sealed box of a move) may be in a dot-folder, but not a file at the top of home (.bashrc and the
 * like) nor in SECRET_NEVER.
 */
export function estatePathRefusal(rel: string, secret = false, folder = false): string | null {
  if (!rel || path.isAbsolute(rel)) return 'not a path under the home folder'
  const segments = rel.split(/[\\/]/).filter(Boolean)
  if (segments.includes('..')) return '".." is not allowed'
  if (segments.some(s => s.toLowerCase() === 'node_modules')) return 'a node_modules folder: Node would load it for any project above'
  if (segments[0]?.toLowerCase() === 'library') return 'inside ~/Library: Transfer does not carry it; place it on the new host'
  if (!segments.some(s => s.startsWith('.'))) return null
  if (!secret) return 'inside a dot-folder: Transfer does not carry it unless the item is marked secret: true'
  const lower = segments.join('/').toLowerCase()
  if ((segments.length < 2 && !folder) || SECRET_NEVER.some(n => lower === n || lower.startsWith(n + '/'))) return 'a folder Transfer never writes (keys or start-up files)'
  return null
}

/** The items of an estate.yaml text. Safe load: no custom tags, no code (lib/safe-matter). */
export function parseEstate(text: string): { items: unknown[] } | { error: string } {
  let doc: unknown
  try { doc = safeYaml(text) } catch (error) {
    return { error: `${ESTATE_FILE} does not parse: ${(error as Error).message.split('\n')[0]}` }
  }
  const items = (doc as { items?: unknown } | null)?.items
  if (!Array.isArray(items)) return { error: `${ESTATE_FILE} has no items list` }
  if (items.length > MAX_ITEMS) return { error: `${ESTATE_FILE} has more than ${MAX_ITEMS} items` }
  return { items }
}

/** The plan for a working folder: null without an estate.yaml. `home` is this user's home folder. */
export function planEstate(workingDir: string, agentId: string, home: string = os.homedir()): EstatePlan | null {
  const file = path.join(workingDir, ESTATE_FILE)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  const plan: EstatePlan = { excludes: [], secrets: [], carried: [], carriedWithAgent: [], restoredByAgent: [], refused: [] }
  // A symlink could make the server read any file it can: only the agent's own regular file
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return { ...plan, error: `${ESTATE_FILE} is not a regular file under 1 MB, so it was not read` }
  const parsed = parseEstate(fs.readFileSync(file, 'utf-8'))
  if ('error' in parsed) return { ...plan, error: parsed.error }

  const root = path.resolve(workingDir)
  const own = [path.join(home, '.aimaestro', 'agents', agentId), path.join(home, '.agent-messaging', 'agents', agentId)]
  for (const raw of parsed.items) {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const shown = typeof item.path === 'string' ? item.path.trim() : ''
    const source = typeof item.source === 'string' ? item.source : 'unknown'
    // never String() a non-string: YAML aliases make a 500-byte file flatten to hundreds of MB
    if (!shown) { plan.refused.push({ path: typeof item.path === 'string' ? item.path : '(not a string)', reason: 'no path' }); continue }
    if (shown.split(/[\\/]/).includes('..')) { plan.refused.push({ path: shown, reason: '".." is not allowed' }); continue }
    const how = typeof item.origin === 'string' ? item.origin : typeof item.rebuild === 'string' ? item.rebuild : undefined
    const later = () => plan.restoredByAgent.push({ path: shown, source, ...(how && { how }) })
    const abs = path.resolve(root, shown.replace(/<id>/g, agentId).replace(/^~(?=\/|$)/, home))

    if (abs === root) continue
    if (inside(root, abs)) {
      // In the working folder, so in its tar unless the agent rebuilds it
      if (item.transfer === 'exclude') { plan.excludes.push(path.relative(root, abs)); later() }
      continue
    }
    if (own.some(o => abs === o || inside(o, abs))) { plan.carriedWithAgent.push(shown); continue }
    if (inside(abs, root) || own.some(o => inside(abs, o))) { plan.refused.push({ path: shown, reason: 'holds the working folder or the agent\'s own data: name the paths inside it instead' }); continue }
    if (item.transfer === 'exclude' || !CARRIED_SOURCES.has(source)) { later(); continue }

    const rel = path.relative(home, abs)
    const secret = item.secret === true
    const folder = !!fs.lstatSync(abs, { throwIfNoEntry: false })?.isDirectory()
    const refusal = !inside(home, abs) ? 'outside the home folder' : estatePathRefusal(rel, secret, folder)
    if (refusal) { plan.refused.push({ path: shown, reason: refusal }); continue }
    let real = ''
    try { real = fs.realpathSync(abs) } catch { plan.refused.push({ path: shown, reason: 'not found on this host' }); continue }
    // No symlink on the way: it could take the copy outside the home folder or into a folder refused above
    if (real !== path.join(fs.realpathSync(home), rel)) { plan.refused.push({ path: shown, reason: 'a symlink on the way' }); continue }
    if (secret) plan.secrets.push({ path: shown, rel })
    else plan.carried.push(rel)
  }
  // Items inside one another would be packed and counted twice: the outer one carries them. A plain item that holds a
  // secret one would send the secret in clear, so it is refused and the secret one goes sealed
  const under = (outer: string, rel: string) => outer === rel || inside(path.join(home, outer), path.join(home, rel))
  const holdsSecret = (rel: string) => plan.secrets.some(x => under(rel, x.rel))
  for (const rel of plan.carried.filter(holdsSecret)) plan.refused.push({ path: `~/${rel}`, reason: 'holds an item marked secret: name the plain paths inside it instead' })
  const carried = plan.carried.filter(rel => !holdsSecret(rel))
  plan.carried = carried.filter((rel, i) => !carried.some((r, j) => (r === rel ? j < i : under(r, rel))))
  plan.secrets = plan.secrets.filter((x, i) => !plan.carried.some(r => under(r, x.rel)) && !plan.secrets.some((y, j) => (y.rel === x.rel ? j < i : under(y.rel, x.rel))))
  return plan
}

/**
 * What a tar of `root` must list so that exactly the `excluded` paths stay out ('.' when none). A tar --exclude
 * pattern is not anchored (bsdtar and GNU tar both match it at any depth), so `data` would also drop `x/data`:
 * a folder that holds an excluded path is listed by its entries instead.
 */
export function tarEntries(root: string, excluded: string[]): string[] {
  if (!excluded.length) return ['.']
  const out: string[] = []
  const walk = (rel: string) => {
    for (const name of fs.readdirSync(path.join(root, rel))) {
      const child = rel ? path.join(rel, name) : name
      if (excluded.includes(child)) continue
      const holdsExcluded = excluded.some(e => e.startsWith(child + path.sep))
      if (holdsExcluded && fs.lstatSync(path.join(root, child)).isDirectory()) walk(child)
      else out.push(`./${child}`)
    }
  }
  walk('')
  return out
}

/** The transfer report's lines for a person. The report may come from a package: only its strings, bounded. */
export function estateReportLines(report: unknown): string[] {
  const r = (report && typeof report === 'object' ? report : {}) as Record<string, unknown>
  const text = (v: unknown) => String(v ?? '').slice(0, 300)
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 200) : [])
  const lines: string[] = []
  if (r.error) lines.push(`estate.yaml was not used: ${text(r.error)}`)
  const carried = list(r.carried).map(p => `~/${text(p)}`)
  if (carried.length) lines.push(`Carried from outside the working folder (estate.yaml): ${carried.join(', ')}`)
  const secrets = list(r.secretCarried).map(text)
  if (secrets.length) lines.push(`Secret items carried sealed, with their file modes (estate.yaml): ${secrets.join(', ')}`)
  for (const i of list(r.restoredByAgent) as Record<string, unknown>[]) {
    lines.push(`Not carried, restored by the agent: ${text(i?.path)} (${text(i?.source)}${i?.how ? `: ${text(i.how)}` : ''})`)
  }
  for (const i of list(r.refused) as Record<string, unknown>[]) lines.push(`Not carried: ${text(i?.path)} (${text(i?.reason)})`)
  return lines
}
