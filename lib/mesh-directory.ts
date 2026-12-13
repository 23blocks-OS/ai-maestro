/**
 * The mesh directory (docs/SPEC-MESH-ENTITIES.md, F089 step 1): every host keeps a copy of what the town knows about
 * every agent and person (name, label, addresses, home host), so a name or a home is known with no call to a peer, and
 * an entity whose host sleeps still exists.
 *
 * Each field carries its own stamp: version, then time, then host id (section 8). A host writes the entities it holds
 * (syncLocal); copies from peers merge in field by field (mergeEntry), whichever peer they came through. A removed
 * entity is a tombstone (deleted: true) for 180 days, so an old copy cannot bring it back. It travels as the mesh
 * feed `directory` (server.mjs), whose list is this host's whole directory, so entries reach a host through any peer.
 * Stored in ~/.aimaestro/directory/entries.json; read from a cache on globalThis shared with the Next routes.
 *
 * Not yet here: public keys and revocation (decision 4), teams, projects and orgs (step 4).
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

export type EntityType = 'agent' | 'person'
export interface Stamp { v: number; t: number; h: string }
export interface Field extends Stamp { value: unknown }
export interface DirEntry { type: EntityType; id: string; fields: Record<string, Field> }
export type Directory = Record<string, DirEntry>

const DAY = 86_400_000
export const TOMBSTONE_MS = 180 * DAY
/** A stamp this far ahead of our clock is refused: a clock is only a tiebreak, never a way to win */
export const FUTURE_MS = 10 * 60_000

export const entryKey = (type: EntityType, id: string) => `${type}:${id}`
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Is stamp a newer than stamp b? Version first, then time, then host id */
export function newer(a: Stamp, b: Stamp): boolean {
  if (a.v !== b.v) return a.v > b.v
  if (a.t !== b.t) return a.t > b.t
  return a.h > b.h
}

/** Merge a peer's copy of one entry. True when anything changed */
export function mergeEntry(dir: Directory, incoming: DirEntry, now = Date.now()): boolean {
  if (!incoming || (incoming.type !== 'agent' && incoming.type !== 'person') || typeof incoming.id !== 'string' || !incoming.fields) return false
  const key = entryKey(incoming.type, incoming.id)
  const cur = dir[key] ?? { type: incoming.type, id: incoming.id, fields: {} }
  let changed = false
  for (const [name, f] of Object.entries(incoming.fields)) {
    if (!f || typeof f.v !== 'number' || typeof f.t !== 'number' || typeof f.h !== 'string' || f.t > now + FUTURE_MS) continue
    const mine = cur.fields[name]
    if (!mine || newer(f, mine)) { cur.fields[name] = { value: f.value, v: f.v, t: f.t, h: f.h }; changed = true }
  }
  if (changed) dir[key] = cur
  return changed
}

/** This host writes an entity's fields; only values that differ get a new stamp. True when anything changed */
export function writeLocal(dir: Directory, type: EntityType, id: string, values: Record<string, unknown>, selfId: string, now = Date.now()): boolean {
  const key = entryKey(type, id)
  const cur = dir[key] ?? { type, id, fields: {} }
  let changed = false
  for (const [name, value] of Object.entries(values)) {
    const mine = cur.fields[name]
    if (mine && same(mine.value, value)) continue
    cur.fields[name] = { value, v: (mine?.v ?? 0) + 1, t: Math.max(now, (mine?.t ?? 0) + 1), h: selfId }
    changed = true
  }
  if (changed) dir[key] = cur
  return changed
}

export interface OwnEntity { type: EntityType; id: string; values: Record<string, unknown> }

/**
 * Write what this host holds. An entity this host was home to that is gone from `own` becomes a tombstone. Tombstones
 * older than 180 days are forgotten. True when anything changed.
 * `isMine` says which homes are this host: its id and the old ids it keeps as aliases (B063 rule 2), so an entry left
 * under an old id is tombstoned too. Never another computer's home: that is a person's decision (rule 5, forgetHome).
 */
export function syncLocal(dir: Directory, own: OwnEntity[], selfId: string, now = Date.now(), isMine: (home: string) => boolean = (h) => h === selfId): boolean {
  let changed = false
  const held = new Set<string>()
  for (const e of own) {
    held.add(entryKey(e.type, e.id))
    changed = writeLocal(dir, e.type, e.id, { ...e.values, home: selfId, deleted: false }, selfId, now) || changed
  }
  for (const [key, e] of Object.entries(dir)) {
    const deleted = e.fields.deleted
    if (deleted?.value === true) {
      if (deleted.t < now - TOMBSTONE_MS) { delete dir[key]; changed = true }
      continue
    }
    const home = e.fields.home?.value
    if (typeof home === 'string' && isMine(home) && !held.has(key)) changed = writeLocal(dir, e.type, e.id, { deleted: true }, selfId, now) || changed
  }
  return changed
}

/**
 * A person forgets a computer that left the mesh (B063 rule 4): every live agent entry whose home is `home` becomes a
 * tombstone stamped by this host, and travels like any other. The caller checks that `home` is not this host and not in
 * hosts.json. If that computer comes back holding an agent, its syncLocal writes deleted: false again with a higher
 * version (rule 6). Returns the number of entries forgotten
 */
export function forgetHome(dir: Directory, home: string, selfId: string, now = Date.now()): number {
  let n = 0
  for (const e of Object.values(dir)) {
    // The same entries staleHomes lists, so the fix acts on exactly what the Doctor showed
    if (e?.type !== 'agent' || !e.fields || e.fields.deleted?.value === true || String(e.fields.home?.value ?? '?') !== home) continue
    if (writeLocal(dir, e.type, e.id, { deleted: true }, selfId, now)) n++
  }
  return n
}

/** An entry's plain values */
export function valuesOf(e: DirEntry): Record<string, unknown> {
  return Object.fromEntries(Object.entries(e.fields).map(([k, f]) => [k, f.value]))
}

// ---------- the host's copy ----------

const fileOf = () => path.join(os.homedir(), '.aimaestro', 'directory', 'entries.json')
const g = globalThis as { __aimDirectory?: Directory }

export function loadDirectory(): Directory {
  if (g.__aimDirectory) return g.__aimDirectory
  try { g.__aimDirectory = JSON.parse(fs.readFileSync(fileOf(), 'utf8')) || {} } catch { g.__aimDirectory = {} }
  return g.__aimDirectory!
}

export function saveDirectory(dir: Directory = loadDirectory()): void {
  const file = fileOf()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(dir))
  fs.renameSync(tmp, file)
}

/**
 * The one live entity with this address (agent or person), or null. Tombstones do not answer, a damaged entry is
 * skipped, and an address that two entities claim answers null: a clash is shown, never guessed (B061).
 */
export function lookupAddress(address: string): (Record<string, unknown> & { type: EntityType; id: string }) | null {
  const a = address.trim().toLowerCase()
  const found: Array<Record<string, unknown> & { type: EntityType; id: string }> = []
  for (const e of Object.values(loadDirectory())) {
    if (!e?.fields) continue
    const v = valuesOf(e)
    if (v.deleted !== true && Array.isArray(v.addresses) && v.addresses.some((x) => typeof x === 'string' && x.toLowerCase() === a)) found.push({ ...v, type: e.type, id: e.id })
  }
  return found.length === 1 ? found[0] : null
}

/** A live entity by type and id, or null */
export function lookupEntity(type: EntityType, id: string): (Record<string, unknown> & { type: EntityType; id: string }) | null {
  const e = loadDirectory()[entryKey(type, id)]
  if (!e) return null
  const v = valuesOf(e)
  return v.deleted === true ? null : { ...v, type, id }
}

/** Every live agent with this name, on any computer */
export function agentsNamed(name: string): Array<Record<string, unknown> & { type: EntityType; id: string }> {
  const n = name.trim().toLowerCase()
  return Object.values(loadDirectory())
    .filter((e) => e?.type === 'agent' && !!e.fields && e.fields.deleted?.value !== true && String(e.fields.name?.value ?? '').toLowerCase() === n)
    .map((e) => ({ ...valuesOf(e), type: 'agent' as const, id: e.id }))
}

/** The one live agent with this name, or null (none, or a name clash, which is shown, never guessed) */
export function lookupAgentName(name: string): (Record<string, unknown> & { type: EntityType; id: string }) | null {
  const found = agentsNamed(name)
  return found.length === 1 ? found[0] : null
}

/**
 * Names that live agents on more than one computer have (B061), with the computers. Only homes `known` accepts count
 * (B063 rule 1: this computer or a host in hosts.json), so a retired computer's entries do not make a name shared.
 */
export function sharedAgentNames(known: (home: string) => boolean = () => true): Array<{ name: string; homes: string[] }> {
  const byName = new Map<string, Set<string>>()
  for (const e of Object.values(loadDirectory())) {
    if (e?.type !== 'agent' || !e.fields || e.fields.deleted?.value === true) continue
    const n = String(e.fields.name?.value ?? '').toLowerCase()
    const home = String(e.fields.home?.value ?? '?')
    if (!n || !known(home)) continue
    if (!byName.has(n)) byName.set(n, new Set())
    byName.get(n)!.add(home)
  }
  return [...byName].filter(([, h]) => h.size > 1).map(([name, h]) => ({ name, homes: [...h].sort() })).sort((a, b) => a.name.localeCompare(b.name))
}

/** Homes that live agent entries name but `known` does not accept (B063 rule 1), with the names of those entries */
export function staleHomes(known: (home: string) => boolean): Array<{ home: string; names: string[] }> {
  const byHome = new Map<string, string[]>()
  for (const e of Object.values(loadDirectory())) {
    if (e?.type !== 'agent' || !e.fields || e.fields.deleted?.value === true) continue
    const home = String(e.fields.home?.value ?? '?')
    if (known(home)) continue
    byHome.set(home, [...(byHome.get(home) || []), String(e.fields.name?.value ?? e.id)])
  }
  return [...byHome].map(([home, names]) => ({ home, names: names.sort() })).sort((a, b) => a.home.localeCompare(b.home))
}

/** The name to show for an address: an agent's label (else its name), a person's name; null when unknown */
export function displayNameFor(address: string): string | null {
  const e = lookupAddress(address)
  const name = e && (e.type === 'agent' ? (e.label || e.name) : e.name)
  return typeof name === 'string' && name.trim() ? name.trim() : null
}
