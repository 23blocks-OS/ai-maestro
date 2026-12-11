'use client'

import { PRESENCE_STYLE, presenceFrom, isRunning, isHibernated as isHibernatedAgent } from '@/lib/agent-presence'
import { useState, useMemo, useRef, useEffect } from 'react'
import {
  Server,
  Terminal,
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  AlertCircle,
  Search,
  X
} from 'lucide-react'
import type { AgentView as Agent } from '@/types/agent'
import InfraIcon from './InfraIcon'
import { useHosts } from '@/hooks/useHosts'
import { isSelfHost } from '@/lib/host-kind'
import { useSessionActivity } from '@/hooks/useSessionActivity'
import { useT } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface MobileHostsListProps {
  agents: Agent[]
  agentsLoading?: boolean
  agentsError?: Error | null
  activeAgentId: string | null
  onAgentSelect: (agentId: string) => void
  onCreateAgent?: () => void
  onRefresh?: () => void
}

export default function MobileHostsList({
  agents,
  agentsLoading = false,
  agentsError = null,
  activeAgentId,
  onAgentSelect,
  onCreateAgent,
  onRefresh
}: MobileHostsListProps) {
  const t = useT()
  const { hosts, loading: hostsLoading, error: hostsError } = useHosts()
  const { getSessionActivity, presenceOf } = useSessionActivity()

  // The host serving this dashboard (isSelf), the default
  const localHost = useMemo(() => hosts.find(h => h.isSelf) || hosts.find(h => isSelfHost(h)), [hosts])
  const localHostId = localHost?.id || ''

  const [expandedHosts, setExpandedHosts] = useState<Set<string>>(new Set([localHostId]))
  const [searchQuery, setSearchQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Group agents by host
  const groupedAgents = useMemo(() => {
    const groups: { [hostId: string]: Agent[] } = {}

    agents.forEach((agent) => {
      // Use agent's hostId, or fall back to local host ID
      const hostId = agent.hostId || localHostId
      if (!groups[hostId]) {
        groups[hostId] = []
      }
      groups[hostId].push(agent)
    })

    return groups
  }, [agents, localHostId])

  // Filter agents by search query
  const filteredGroupedAgents = useMemo(() => {
    if (!searchQuery.trim()) return groupedAgents

    const q = searchQuery.toLowerCase()
    const filtered: { [hostId: string]: Agent[] } = {}

    Object.entries(groupedAgents).forEach(([hostId, hostAgents]) => {
      const matching = hostAgents.filter(agent => {
        const name = (agent.name || '').toLowerCase()
        const label = (agent.label || '').toLowerCase()
        const alias = (agent.alias || '').toLowerCase()
        const tags = (agent.tags || []).join(' ').toLowerCase()
        const task = (agent.taskDescription || '').toLowerCase()
        return name.includes(q) || label.includes(q) || alias.includes(q) || tags.includes(q) || task.includes(q)
      })
      if (matching.length > 0) {
        filtered[hostId] = matching
      }
    })

    return filtered
  }, [groupedAgents, searchQuery])

  // Count filtered agents
  const filteredAgentCount = useMemo(() =>
    Object.values(filteredGroupedAgents).reduce((sum, arr) => sum + arr.length, 0),
    [filteredGroupedAgents]
  )

  // Auto-expand hosts with matching agents when searching
  useEffect(() => {
    if (searchQuery.trim()) {
      setExpandedHosts(new Set(Object.keys(filteredGroupedAgents)))
    }
  }, [searchQuery, filteredGroupedAgents])

  const toggleHost = (hostId: string) => {
    const newExpanded = new Set(expandedHosts)
    if (newExpanded.has(hostId)) {
      newExpanded.delete(hostId)
    } else {
      newExpanded.add(hostId)
    }
    setExpandedHosts(newExpanded)
  }

  const getHostName = (hostId: string) => {
    const host = hosts.find((h) => h.id === hostId)
    return host?.name || hostId
  }

  const getHostIcon = (_hostId: string) => {
    // All hosts use same icon for now
    return Server
  }

  const getHostUrl = (hostId: string) => {
    const host = hosts.find((h) => h.id === hostId || h.id.toLowerCase() === hostId.toLowerCase())
    if (host && isSelfHost(host)) {
      // Show the actual host being accessed (works on mobile)
      if (typeof window !== 'undefined') {
        return window.location.host
      }
      return host.url ? new URL(host.url).host : t('this machine')
    }
    return host?.url ? new URL(host.url).host : t('Unknown')
  }

  // Get display name for an agent
  const getAgentDisplayName = (agent: Agent) => {
    return agent.label || agent.name || agent.id
  }

  // Get breadcrumb from tags
  const getAgentBreadcrumb = (agent: Agent) => {
    if (agent.tags && agent.tags.length > 0) {
      return agent.tags.join(' / ')
    }
    return null
  }

  // Sort hosts: local first, then alphabetically
  // Use ALL hosts from useHosts, not just hosts with agents
  const sortedHostIds = useMemo(() => {
    // Start with all hosts from the hosts list
    const hostIds = new Set(hosts.map(h => h.id))

    // Also include any hostIds from agents that might not be in the hosts list
    Object.keys(groupedAgents).forEach(hostId => hostIds.add(hostId))

    return Array.from(hostIds).sort((a, b) => {
      // Find hosts to check their type
      const hostA = hosts.find(h => h.id === a)
      const hostB = hosts.find(h => h.id === b)
      // Local host comes first
      if (isSelfHost(hostA)) return -1
      if (isSelfHost(hostB)) return 1
      return getHostName(a).localeCompare(getHostName(b))
    })
  }, [hosts, groupedAgents])

  // Combined loading state
  const isLoading = hostsLoading || agentsLoading

  // Combined error state
  const error = hostsError || agentsError

  // Show loading state
  if (isLoading && agents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center bg-gray-900">
        <RefreshCw className="w-12 h-12 text-blue-400 animate-spin mb-4" />
        <p className="text-sm text-gray-400">{t('Loading hosts and agents...')}</p>
      </div>
    )
  }

  // Show error state
  if (error && agents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center bg-gray-900">
        <AlertCircle className="w-12 h-12 text-red-400 mb-4" />
        <p className="text-lg font-medium text-gray-300 mb-2">{t('Connection Error')}</p>
        <p className="text-sm text-red-400 mb-4">{serverText(error.message)}</p>
        {onRefresh && (
          <button
            onClick={onRefresh}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            {t('Retry')}
          </button>
        )}
      </div>
    )
  }

  // Show no hosts state when no hosts are configured
  if (hosts.length === 0 && agents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center bg-gray-900">
        <Server className="w-16 h-16 text-gray-600 mb-4" />
        <p className="text-lg font-medium text-gray-300 mb-2">{t('No Hosts')}</p>
        <p className="text-sm text-gray-500 mb-4">
          {t('Configure a host to get started')}
        </p>
        {onRefresh && (
          <button
            onClick={onRefresh}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            {t('Refresh')}
          </button>
        )}
      </div>
    )
  }

  // Show no agents state when hosts exist but no agents
  if (agents.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center bg-gray-900">
        <Terminal className="w-16 h-16 text-gray-600 mb-4" />
        <p className="text-lg font-medium text-gray-300 mb-2">{t('No Agents')}</p>
        <p className="text-sm text-gray-500 mb-4">
          {t('Create a new agent to get started')}
        </p>
        {onCreateAgent && (
          <button
            onClick={onCreateAgent}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            {t('Create Agent')}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full bg-gray-900">
      {/* Header */}
      <div className="flex-shrink-0 px-4 py-3 border-b border-gray-800 bg-gray-950">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Server className="w-5 h-5 text-blue-400" />
            <h2 className="text-sm font-semibold text-white">{t('Hosts & Agents')}</h2>
            {isLoading && (
              <RefreshCw className="w-3 h-3 text-gray-500 animate-spin" />
            )}
          </div>
          <div className="flex items-center gap-1">
            {onRefresh && (
              <button
                onClick={onRefresh}
                disabled={isLoading}
                className="p-2 rounded-lg hover:bg-gray-800 transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 text-gray-400 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
            )}
            {onCreateAgent && (
              <button
                onClick={onCreateAgent}
                className="p-2 rounded-lg hover:bg-gray-800 transition-colors"
              >
                <Plus className="w-4 h-4 text-gray-400" />
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 mt-1">
          <p className="text-xs text-gray-500">
            {t.n(sortedHostIds.length, '{n} host', '{n} hosts')} • {t.n(agents.length, '{n} agent', '{n} agents')}{searchQuery.trim() && ` • ${t.n(filteredAgentCount, '{n} match', '{n} matches')}`}
          </p>
          {error && (
            <span className="text-xs text-red-400 flex items-center gap-1">
              <AlertCircle className="w-3 h-3" />
              {t('Partial data')}
            </span>
          )}
        </div>

        {/* Search Input */}
        <div className="relative mt-2">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder={t('Search agents...')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-8 py-2 bg-gray-800 border border-gray-700 rounded-lg text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 hover:bg-gray-700 rounded"
            >
              <X className="w-3.5 h-3.5 text-gray-400" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto">
        <div className="p-4 space-y-2">
          {sortedHostIds.filter(id => !searchQuery.trim() || filteredGroupedAgents[id]).map((hostId) => {
            const hostAgents = filteredGroupedAgents[hostId] || []
            const isExpanded = expandedHosts.has(hostId)
            const HostIcon = getHostIcon(hostId)

            return (
              <div key={hostId} className="bg-gray-800/50 rounded-lg overflow-hidden">
                {/* Host Header */}
                <button
                  onClick={() => toggleHost(hostId)}
                  className="w-full px-4 py-3 flex items-center gap-3 hover:bg-gray-800 transition-colors"
                >
                  {isExpanded ? (
                    <ChevronDown className="w-5 h-5 text-gray-400 flex-shrink-0" />
                  ) : (
                    <ChevronRight className="w-5 h-5 text-gray-400 flex-shrink-0" />
                  )}
                  <HostIcon className={`w-5 h-5 flex-shrink-0 ${
                    isSelfHost(hosts.find(h => h.id === hostId)) ? 'text-blue-400' : 'text-purple-400'
                  }`} />
                  <div className="flex-1 min-w-0 text-left">
                    <p className="text-sm font-medium text-white truncate">
                      {getHostName(hostId)}
                    </p>
                    <p className="text-xs text-gray-500 truncate">
                      {getHostUrl(hostId)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="px-2 py-0.5 bg-gray-700 text-gray-300 rounded text-xs font-medium">
                      {hostAgents.length}
                    </span>
                  </div>
                </button>

                {/* Agents List */}
                {isExpanded && (
                  <div className="border-t border-gray-700">
                    {hostAgents.length === 0 ? (
                      <div className="px-4 py-3 text-xs text-gray-500 text-center">
                        {t('No agents on this host')}
                      </div>
                    ) : (
                      <div className="divide-y divide-gray-700">
                        {hostAgents.map((agent) => {
                          const isActive = agent.id === activeAgentId
                          const displayName = getAgentDisplayName(agent)
                          const breadcrumb = getAgentBreadcrumb(agent)
                          // The server's verdict (lifecycle), never this view's own guess
                          const isOnline = isRunning(agent)
                          const isHibernated = isHibernatedAgent(agent)

                          // Get activity status for online agents
                          const sessionName = agent.name || agent.session?.tmuxSessionName
                          const activityInfo = sessionName ? getSessionActivity(sessionName) : null
                          const activityStatus = activityInfo?.status

                          // Status indicator colors and labels
                          let statusColor = 'bg-gray-500'
                          let statusLabel = t('Offline')

                          if (isOnline) {
                            // One rule for every view (lib/agent-presence.ts)
                            const presence = presenceOf(agent)
                            statusColor = presence === 'working' ? 'bg-emerald-500' : presence === 'needs-you' ? 'bg-orange-500' : 'bg-yellow-400'
                            statusLabel = t(PRESENCE_STYLE[presence].label)
                          } else if (isHibernated) {
                            statusColor = 'bg-gray-500'
                            statusLabel = t('Hibernated')
                          }

                          return (
                            <button
                              key={agent.id}
                              onClick={() => onAgentSelect(agent.id)}
                              className={`w-full px-4 py-3 flex items-center gap-3 transition-colors ${
                                isActive
                                  ? 'bg-blue-900/30'
                                  : 'hover:bg-gray-800/50'
                              }`}
                            >
                              <Terminal className={`w-4 h-4 flex-shrink-0 ${
                                isActive ? 'text-blue-400' : 'text-gray-400'
                              }`} />
                              <div className="flex-1 min-w-0 text-left">
                                <p className={`text-sm font-medium truncate flex items-center gap-1 ${
                                  isActive ? 'text-blue-400' : 'text-white'
                                }`}>
                                  {displayName}
                                  <InfraIcon agent={agent} size={12} />
                                </p>
                                {breadcrumb && (
                                  <p className="text-xs text-gray-500 truncate">{breadcrumb}</p>
                                )}
                                {agent.taskDescription && (
                                  <p className="text-xs text-gray-500 truncate mt-0.5">{agent.taskDescription}</p>
                                )}
                              </div>
                              <div className="flex items-center gap-2 flex-shrink-0">
                                {/* Status indicator with label */}
                                <span className={`text-xs ${
                                  isOnline ? 'text-green-400' : isHibernated ? 'text-yellow-400' : 'text-gray-500'
                                }`}>
                                  {statusLabel}
                                </span>
                                <div className={`w-2 h-2 rounded-full ${statusColor} ${
                                  isOnline ? 'animate-pulse' : ''
                                }`} />
                                {isActive && (
                                  <div className="w-2 h-2 rounded-full bg-blue-400" />
                                )}
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
