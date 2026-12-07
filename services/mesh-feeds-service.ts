/**
 * Page feeds over /mesh (docs/SPEC-MESH-SYNC.md, after step 4): projects, open tasks, orgs, teams and the task
 * summary. Each host publishes exactly what its own route answers (the whole answer, one item), and a page asks its
 * own host once (GET /api/mesh/<feed>) for its own answer plus the copies of the connected peers. A host missing
 * from `peers` (down, or not on the mesh) is still asked directly by the page.
 */
import { listProjects, assignedProjectCards } from '@/services/projects-service'
import { getOpenTasks, getTaskSummary, coOwnedCards } from '@/services/agent-tasks-service'
import { listPeople } from '@/services/people-service'
import { listDevices } from '@/services/person-devices-service'
import { getPeerHosts } from '@/lib/hosts-config'
import { askPeer } from '@/lib/peer-fallback'
import { listOrgs } from '@/services/orgs-service'
import { listAllTeams } from '@/services/teams-service'
import { connectedPeerItems } from '@/services/shared-state'
import { hostCapabilities } from '@/lib/host-capabilities'
import { type ServiceResult, notFound } from '@/services/service-errors'

/** Each feed: what the host's own route answers, the same call */
const LOCAL: Record<string, () => ServiceResult<any> | Promise<ServiceResult<any>>> = {
  projects: () => listProjects(),
  tasks: () => getOpenTasks(),
  orgs: () => listOrgs(),
  teams: () => listAllTeams(),
  taskSummary: () => getTaskSummary(),
  // What this host can run (F109): facts and capabilities, each with a reason
  capabilities: async () => ({ data: await hostCapabilities(), status: 200 }),
  // People (inactive ones too: the page filters) and the apps paired to this host
  peopleList: () => listPeople({ includeInactive: true }),
  personDevices: () => listDevices(),
  // What can show on an agent's board elsewhere (lib/board-feed)
  boardCards: () => ({ data: { projectCards: assignedProjectCards(), coOwned: coOwnedCards() }, status: 200 }),
}
export const PAGE_FEEDS = Object.keys(LOCAL)

/** For the mesh publisher (server.mjs): this host's answer as one item */
export async function localFeed(feed: string): Promise<Record<string, unknown>> {
  const r = await LOCAL[feed]?.()
  if (!r || r.status !== 200) throw new Error(`${feed}: ${(r?.data as any)?.error || r?.status}`)
  return { all: r.data }
}

/**
 * GET /api/mesh/<feed>: this host's answer and every peer's. A peer not on /mesh (down, or an older version) is
 * asked by this host (lib/peer-fallback, with a backoff), never by the page. `local`: this host's answer only, which
 * is what a fallback asks for, so it never fans out again. `unreachable`: peers with no answer; `absent`: peers up
 * but without this feed (older version).
 */
export async function meshFeedView(feed: string, opts: { local?: boolean } = {}): Promise<ServiceResult<{
  self: unknown; peers: Array<{ hostId: string; data: unknown }>; unreachable: string[]; absent: string[]
}>> {
  const get = LOCAL[feed]
  if (!get) return notFound('Feed', feed)
  const self = await get()
  if (self.status !== 200) return self as any
  const peers = opts.local ? [] : connectedPeerItems(feed).filter(p => p.items.all !== undefined).map(p => ({ hostId: p.hostId, data: p.items.all }))
  const unreachable: string[] = []
  const absent: string[] = []
  if (!opts.local) {
    const have = new Set(peers.map(p => p.hostId))
    await Promise.all(getPeerHosts().filter(h => h.enabled !== false && !have.has(h.id)).map(async host => {
      const a = await askPeer(host, `/api/mesh/${feed}?local=1`)
      if (a.ok) peers.push({ hostId: host.id, data: a.data?.self })
      else (a.status === 404 ? absent : unreachable).push(host.id)
    }))
  }
  return { data: { self: self.data, peers, unreachable, absent }, status: 200 }
}
