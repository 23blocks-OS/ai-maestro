'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { AgentView as Agent, AgentsApiResponse, AgentStats, AgentHostInfo } from '@/types/agent'
import type { Host } from '@/types/host'
import { useHosts } from './useHosts'
import { cacheRemoteAgents, getCachedAgents } from '@/lib/agent-cache'
import { getT } from '@/lib/i18n'

const REFRESH_INTERVAL = 10000 // 10 seconds
const SELF_FETCH_TIMEOUT = 8000 // 8 seconds for self host (tmux queries can be slow)
const PEER_FETCH_TIMEOUT = 3000 // 3 seconds for peer hosts (fail fast, use cache)

/**
 * Check if a host URL points to localhost (the machine running this dashboard)
 * Used client-side since os.hostname() isn't available in browser
 */
function isLocalhostUrl(url: string | undefined): boolean {
  if (!url) return true
  const lowered = url.toLowerCase()
  return lowered.includes('localhost') || lowered.includes('127.0.0.1')
}

/**
 * Aggregated stats across all hosts
 */
interface AggregatedStats {
  total: number
  online: number
  offline: number
  orphans: number
  newlyRegistered: number
  cached: number // Number of agents loaded from cache
}

/**
 * Host fetch result
 */
interface HostFetchResult {
  hostId: string
  success: boolean
  response?: AgentsApiResponse
  error?: Error
  fromCache?: boolean
}

/** Tell the server log about a client-side event (best effort, never throws). */
function reportClientEvent(event: string, detail: string) {
  try {
    fetch('/api/debug/client-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, lastError: detail, path: location.pathname }),
    }).catch(() => { /* diagnostics only */ })
  } catch { /* diagnostics only */ }
}

/**
 * Fetch agents from a specific host
 */
/** A host's agent list as this page uses it: host fields on every agent, peers cached for offline use */
function asHostResult(host: Host, data: AgentsApiResponse, isSelf: boolean): HostFetchResult {
  // Inject host info directly onto agents (for remote hosts, ensure correct hostId/hostName/hostUrl)
  const agents = data.agents.map(agent => ({
    ...agent,
    hostId: host.id,
    hostName: host.name,
    hostUrl: host.url,
    isSelf,
    // An uploaded avatar is a path on its own host (services/agent-avatar-service)
    ...(!isSelf && agent.avatar?.startsWith('/api/') ? { avatar: `${host.url}${agent.avatar}` } : {}),
  }))

  // Cache peer host agents for offline access (not self host)
  if (!isSelf) {
    cacheRemoteAgents(host.id, agents)
  }

  return {
    hostId: host.id,
    success: true,
    response: {
      ...data,
      agents,
      hostInfo: {
        ...data.hostInfo,
        id: host.id,
        name: host.name,
        isSelf,
      }
    }
  }
}

/** A host on an older mesh protocol: its list is fetched directly, but no status comes with it, so Unknown */
function markOldVersion<T extends HostFetchResult>(r: T, version: string): T {
  if (!r.response) return r
  return { ...r, response: { ...r.response, agents: r.response.agents.map(a => ({ ...a, hostUnreachable: true, hostOldVersion: version })) } }
}

/** A host that cannot be reached: keep its last list, with the status shown as Unknown */
function unreachable(response: AgentsApiResponse): AgentsApiResponse {
  return { ...response, agents: response.agents.map(a => ({ ...a, hostUnreachable: true })) }
}

/**
 * A host's last good list, kept when a refresh fails. Status Unknown, unless the host is this page's own and it only
 * answered late (busy, or waiting on a peer): it is up, and its agents' status still comes from the live feed. A timed
 * out refresh used to show every agent here as Unknown while the terminal said Working (2026-12-07).
 */
export function keptAfterFailure(previous: HostFetchResult, error?: Error): HostFetchResult {
  if (previous.response?.hostInfo?.isSelf && error?.name === 'AbortError') return previous
  return { ...previous, fromCache: true, response: previous.response && unreachable(previous.response) }
}

/** Every peer's agents as this page's own host received them over /mesh (`?mesh=1`) */
type MeshPeers = Array<{ hostId: string; agents: Agent[] }>
/** Peers on an older mesh protocol (hostId -> version): their agents' status cannot be known */
type OldVersionHosts = Record<string, string>

async function fetchHostAgents(host: Host, query = ''): Promise<HostFetchResult & { peers?: MeshPeers; oldVersionHosts?: OldVersionHosts }> {
  const isSelf = host.isSelf || isLocalhostUrl(host.url)
  const baseUrl = isSelf ? '' : host.url
  const timeout = isSelf ? SELF_FETCH_TIMEOUT : PEER_FETCH_TIMEOUT

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeout)

    const response = await fetch(`${baseUrl}/api/agents${query}`, {
      signal: controller.signal
    })

    clearTimeout(timeoutId)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`)
    }

    const { peers, oldVersionHosts, ...data } = await response.json() as AgentsApiResponse & { peers?: MeshPeers; oldVersionHosts?: OldVersionHosts }
    return { ...asHostResult(host, data, isSelf), ...(peers && { peers }), ...(oldVersionHosts && { oldVersionHosts }) }
  } catch (error) {
    return hostFailed(host, error)
  }
}

/** A host whose list could not be had: its cached agents (status Unknown), or the error */
function hostFailed(host: Host, error: unknown): HostFetchResult {
  const isSelf = host.isSelf || isLocalhostUrl(host.url)
  console.error(`[useAgents] Failed to fetch from ${host.name} (${host.url}):`, error)

  // Try to use cached data for peer hosts (not self)
  if (!isSelf) {
    const cachedAgents = getCachedAgents(host.id)
    if (cachedAgents && cachedAgents.length > 0) {
      console.log(`[useAgents] Using cached data for ${host.name}`)
      return {
        hostId: host.id,
        success: true,
        fromCache: true,
        response: {
          agents: cachedAgents.map(a => ({ ...a, hostUnreachable: true })),
          stats: {
            total: cachedAgents.length,
            online: cachedAgents.filter(a => a.session?.status === 'online').length,
            offline: cachedAgents.filter(a => a.session?.status === 'offline').length,
            orphans: cachedAgents.filter(a => a.isOrphan).length,
            newlyRegistered: 0
          },
          hostInfo: {
            id: host.id,
            name: host.name,
            url: host.url,
            isSelf: false,
          }
        }
      }
    }
  }

  return {
    hostId: host.id,
    success: false,
    error: error instanceof Error ? error : new Error(getT()('Unknown error'))
  }
}

/**
 * Aggregate results from multiple hosts
 */
function aggregateResults(results: HostFetchResult[]): {
  agents: Agent[]
  stats: AggregatedStats
  hostErrors: Record<string, Error>
} {
  const allAgents: Agent[] = []
  const hostErrors: Record<string, Error> = {}
  let cachedCount = 0

  for (const result of results) {
    if (result.success && result.response) {
      // A host older than registry schema 1 can still send a record with only the old alias (B045)
      allAgents.push(...result.response.agents.map(a => a.name ? a : { ...a, name: (a as { alias?: string }).alias || a.id }))
      if (result.fromCache) {
        cachedCount += result.response.agents.length
      }
    } else if (result.error) {
      hostErrors[result.hostId] = result.error
    }
  }

  // Filter out system agents (prefixed with _aim-) from the public list
  const publicAgents = allAgents.filter(a => {
    const name = a.name || ''
    return !name.startsWith('_aim-')
  })

  // OPTIMIZED: Use toSorted() for immutability instead of sort() which mutates
  // Sort: online first, then alphabetically by alias
  const sortedAgents = publicAgents.toSorted((a, b) => {
    // Online first
    if (a.session?.status === 'online' && b.session?.status !== 'online') return -1
    if (a.session?.status !== 'online' && b.session?.status === 'online') return 1

    // Then alphabetically by name (case-insensitive)
    const nameA = (a.name || '').toLowerCase()
    const nameB = (b.name || '').toLowerCase()
    return nameA.localeCompare(nameB)
  })

  // OPTIMIZED: Calculate stats in a single loop instead of multiple filter() calls
  // Reduces from 4 array iterations (3 filter + 1 length) to 1 iteration
  let online = 0
  let offline = 0
  let orphans = 0
  for (const agent of sortedAgents) {
    if (agent.session?.status === 'online') online++
    if (agent.session?.status === 'offline') offline++
    if (agent.isOrphan) orphans++
  }

  const stats: AggregatedStats = {
    total: sortedAgents.length,
    online,
    offline,
    orphans,
    newlyRegistered: results.reduce((sum, r) =>
      sum + (r.response?.stats.newlyRegistered || 0), 0),
    cached: cachedCount
  }

  return { agents: sortedAgents, stats, hostErrors }
}

/**
 * Hook to manage agents across multiple hosts
 *
 * Fetches agents from all configured hosts (local + remote) and aggregates them.
 * Supports hybrid caching: always tries live fetch first, falls back to cache for unreachable remotes.
 */
export function useAgents() {
  const { hosts, loading: hostsLoading } = useHosts()
  const [agents, setAgents] = useState<Agent[]>([])
  const [stats, setStats] = useState<AggregatedStats | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [hostErrors, setHostErrors] = useState<Record<string, Error>>({})
  // Every host answered (or failed) once; until then a missing agent may still be on a slow host
  const [allHostsLoaded, setAllHostsLoaded] = useState(false)
  const hasLoadedOnce = useRef(false)
  /**
   * The last successful result per host. A refresh that fails (or times out) for
   * a host keeps that host's previous agents instead of dropping them: dropping
   * this host's agents on one slow /api/agents (1.7-3.6 s normally, past the 8 s
   * timeout under load) unmounted every agent view and remounted it on the next
   * good refresh, which looked exactly like the app restarting (2026-09-23).
   */
  const lastGood = useRef(new Map<string, HostFetchResult>())
  const keepLastGood = (results: HostFetchResult[]): HostFetchResult[] =>
    results.map(r => {
      if (r.success) {
        lastGood.current.set(r.hostId, r)
        return r
      }
      const previous = lastGood.current.get(r.hostId)
      if (!previous) return r
      reportClientEvent('agents_fetch_failed_kept_previous', `${r.hostId}: ${r.error?.message ?? 'unknown'}`)
      return keptAfterFailure(previous, r.error)
    })

  const loadAgents = useCallback(async () => {
    if (hosts.length === 0) {
      return
    }

    try {
      setError(null)

      // Skip disabled hosts entirely — they're offline/unreachable and fetching
      // from them causes timeouts, AbortErrors, and React re-render cascades
      const enabledHosts = hosts.filter(h => h.enabled !== false)

      const localHosts = enabledHosts.filter(h => h.isSelf || isLocalhostUrl(h.url))
      const remoteHosts = enabledHosts.filter(h => !h.isSelf && !isLocalhostUrl(h.url))

      // Fetch local host first (fast) so the UI can render immediately. `?mesh=1`: it also
      // returns every peer's agents it holds over /mesh, so those hosts are not asked at all.
      const ownFetches = await Promise.all(localHosts.map(host => fetchHostAgents(host, '?mesh=1')))
      const meshPeers = new Map<string, Agent[]>()
      for (const r of ownFetches) for (const p of r.peers || []) meshPeers.set(p.hostId, p.agents)
      const oldVersion: OldVersionHosts = Object.assign({}, ...ownFetches.map(r => r.oldVersionHosts || {}))
      const localResults = keepLastGood(ownFetches.map(({ peers: _peers, ...r }) => r))

      // On first load only, show local agents right away so UI doesn't wait for remotes.
      // On subsequent refreshes, skip this to avoid replacing the full list with just local agents.
      if (remoteHosts.length > 0 && !hasLoadedOnce.current) {
        const { agents: localAgents, stats: localStats, hostErrors: localErrors } = aggregateResults(localResults)
        setAgents(localAgents)
        setStats(localStats)
        setHostErrors(localErrors)
        setLoading(false)
      }

      // Then the remote hosts: from this host's answer (the mesh copy, or what it fetched for a peer off the mesh)
      const remoteResults = keepLastGood(await Promise.all(
        remoteHosts.map(host => {
          const agents = meshPeers.get(host.id)
          const old = oldVersion[host.id]
          // Not in this host's answer: it could not reach that host either (it asks once for every page, with a
          // backoff). The page never asks another host itself (F107)
          if (!agents) return hostFailed(host, new Error(getT()('{name} is not reachable from this host', { name: host.name })))
          const result = asHostResult(host, {
            agents,
            stats: { total: agents.length, online: 0, offline: 0, orphans: 0, newlyRegistered: 0 },
            hostInfo: { id: host.id, name: host.name, url: host.url, isSelf: false },
          } as AgentsApiResponse, false)
          return old ? markOldVersion(result, old) : result
        })
      ))

      // Merge all results
      const allResults = [...localResults, ...remoteResults]
      const { agents: allAgents, stats: aggregatedStats, hostErrors: errors } = aggregateResults(allResults)

      setAgents(allAgents)
      setStats(aggregatedStats)
      setHostErrors(errors)
      setAllHostsLoaded(true)
      hasLoadedOnce.current = true

      // Log summary
      const successCount = allResults.filter(r => r.success).length
      const fromCacheCount = allResults.filter(r => r.fromCache).length
      const disabledCount = hosts.length - enabledHosts.length
      console.log(`[useAgents] Loaded ${allAgents.length} agent(s) from ${successCount}/${enabledHosts.length} host(s)${disabledCount > 0 ? ` (${disabledCount} disabled, skipped)` : ''}${fromCacheCount > 0 ? ` (${fromCacheCount} from cache)` : ''}`)

    } catch (err) {
      console.error('[useAgents] Failed to load agents:', err)
      setError(err instanceof Error ? err : new Error(getT()('Unknown error')))
    } finally {
      setLoading(false)
    }
  }, [hosts])

  const refreshAgents = useCallback(() => {
    loadAgents()
  }, [loadAgents])

  // Initial load when hosts are ready
  useEffect(() => {
    if (!hostsLoading && hosts.length > 0) {
      loadAgents()
    }
  }, [hostsLoading, hosts.length, loadAgents])

  // Auto-refresh
  useEffect(() => {
    if (hostsLoading || hosts.length === 0) {
      return
    }

    const interval = setInterval(() => {
      loadAgents()
    }, REFRESH_INTERVAL)

    return () => clearInterval(interval)
  }, [hostsLoading, hosts.length, loadAgents])

  // MOBILE FIX: Immediately refetch agents when returning from background
  // Without this, users wait up to 10s for the next poll to see updated agent status
  useEffect(() => {
    if (hostsLoading || hosts.length === 0) return

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        loadAgents()
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [hostsLoading, hosts.length, loadAgents])

  // Computed: agents that are currently online (have active session)
  const onlineAgents = useMemo(
    () => agents.filter(a => a.session?.status === 'online'),
    [agents]
  )

  // Computed: agents that are offline
  const offlineAgents = useMemo(
    () => agents.filter(a => a.session?.status === 'offline'),
    [agents]
  )

  // Computed: orphan agents (auto-registered from sessions)
  const orphanAgents = useMemo(
    () => agents.filter(a => a.isOrphan),
    [agents]
  )

  // Computed: cached agents (loaded from cache because remote was unreachable)
  const cachedAgents = useMemo(
    () => agents.filter(a => a._cached),
    [agents]
  )

  // Computed: group agents by first tag (level 1 grouping)
  const agentsByGroup = useMemo(() => {
    const groups: Record<string, Agent[]> = {}

    for (const agent of agents) {
      const group = agent.tags?.[0] || 'ungrouped'
      if (!groups[group]) {
        groups[group] = []
      }
      groups[group].push(agent)
    }

    // OPTIMIZED: Use toSorted() for immutability instead of sort() which mutates
    // Sort agents within each group by status (online first), then by name
    for (const group in groups) {
      groups[group] = groups[group].toSorted((a, b) => {
        if (a.session?.status === 'online' && b.session?.status !== 'online') return -1
        if (a.session?.status !== 'online' && b.session?.status === 'online') return 1
        const nameA = a.name || ''
        const nameB = b.name || ''
        return nameA.localeCompare(nameB)
      })
    }

    return groups
  }, [agents])

  // Computed: group agents by host
  const agentsByHost = useMemo(() => {
    const byHost: Record<string, Agent[]> = {}

    for (const agent of agents) {
      const hostId = agent.hostId || 'unknown-host'
      if (!byHost[hostId]) {
        byHost[hostId] = []
      }
      byHost[hostId].push(agent)
    }

    return byHost
  }, [agents])

  // Find agent by ID
  const getAgent = useCallback(
    (id: string) => agents.find(a => a.id === id) || null,
    [agents]
  )

  // Find agent by session name
  const getAgentBySession = useCallback(
    (sessionName: string) => agents.find(a => a.session?.tmuxSessionName === sessionName) || null,
    [agents]
  )

  // Check if any hosts had errors
  const hasHostErrors = useMemo(
    () => Object.keys(hostErrors).length > 0,
    [hostErrors]
  )

  return {
    // Data
    agents,
    stats,
    loading: loading || hostsLoading,
    error,
    hostErrors,
    hasHostErrors,
    allHostsLoaded,

    // Computed lists
    onlineAgents,
    offlineAgents,
    orphanAgents,
    cachedAgents,
    agentsByGroup,
    agentsByHost,

    // Methods
    refreshAgents,
    getAgent,
    getAgentBySession,
  }
}
