/**
 * What this host holds, for the mesh directory (lib/mesh-directory.ts): its live agents and the people registered
 * here. Only fields needed to find and name an entity; everything else stays on this host.
 */
import { loadAgents } from '@/lib/agent-registry'
import { agentAddresses } from '@/lib/agent-addresses'
import { getOrganization, isSelf } from '@/lib/hosts-config'
import { personAddress } from '@/lib/person-address'
import { listPeople } from '@/services/people-service'
import { loadDirectory, saveDirectory, syncLocal, mergeEntry, type DirEntry, type OwnEntity } from '@/lib/mesh-directory'

export function ownEntities(): OwnEntity[] {
  const org = getOrganization() || undefined
  const agents: OwnEntity[] = loadAgents()
    .filter((a) => !a.deletedAt && (!a.hostId || isSelf(a.hostId)))
    .map((a) => ({ type: 'agent', id: a.id, values: { name: a.name, label: a.label || null, title: a.title || null, addresses: agentAddresses(a, org) } }))
  const listed = listPeople({ includeInactive: true }).data
  const people: OwnEntity[] = (listed && 'people' in listed ? listed.people : [])
    .map((p) => ({ type: 'person', id: p.id, values: { name: p.displayName, active: p.active !== false, addresses: [personAddress(p.id).toLowerCase()] } }))
  return [...agents, ...people]
}

/** The directory feed's list: this host's whole directory, after writing what it holds */
export function publishDirectory(selfId: string): Record<string, DirEntry> {
  const dir = loadDirectory()
  // isSelf: an entry under an old id of this host is this host's too (B063 rule 2)
  if (syncLocal(dir, ownEntities(), selfId, Date.now(), isSelf)) saveDirectory(dir)
  // A copy: the mesh keeps the last list it published to diff the next one against
  return structuredClone(dir)
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

/** A peer's entry: merge it; writes to disk are batched, since a full list brings every entry at once */
export function receiveDirectoryEntry(entry: DirEntry): void {
  if (!mergeEntry(loadDirectory(), entry)) return
  saveTimer ??= setTimeout(() => {
    saveTimer = null
    try { saveDirectory() } catch (err) { console.warn('[Directory] Could not save:', (err as Error).message) }
  }, 1000)
}
