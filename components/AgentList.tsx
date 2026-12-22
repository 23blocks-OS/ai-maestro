'use client'

import SignalsPanel from './SignalsPanel'
import { rememberedLaunchOptions } from '@/lib/launch-options'
import { agentRoleLine } from '@/lib/agent-role-line'
import PresenceLegend, { PRESENCE_FILTERS } from './PresenceLegend'
import { PRESENCE_STYLE, isRunning, isHibernated as isHibernatedAgent, statusRank, type AgentPresence } from '@/lib/agent-presence'
import LiveAvatar from './LiveAvatar'
import { useMemo, useState, useEffect, useRef } from 'react'
import type { UnifiedAgent } from '@/types/agent'
import { formatDistanceToNow } from '@/lib/utils'
import {
  ChevronRight,
  Folder,
  FolderOpen,
  Layers,
  Terminal,
  Plus,
  RefreshCw,
  Edit2,
  Trash2,
  Package,
  Code2,
  Mail,
  RotateCcw,
  Cloud,
  Server,
  Settings,
  Network,
  Play,
  SlidersHorizontal,
  Circle,
  Wifi,
  WifiOff,
  User,
  Upload,
  Moon,
  Power,
  LayoutGrid,
  List,
  Search,
  X,
  Brain,
  Star,
} from 'lucide-react'
import CredentialAlarm from './CredentialAlarm'
import SharedFolderAlarm from './SharedFolderAlarm'
import McpAlarm from './McpAlarm'
import ActiveDeviceChip from './ActiveDeviceChip'
import UsageLimitBadge from './UsageLimitBadge'
import Link from 'next/link'
import AgentCreationWizard from './AgentCreationWizard'
import WakeAgentDialog from './WakeAgentDialog'
import { ConnectPhoneButton } from './ConnectPhoneDialog'
import { useDesktopWidgets } from '@/hooks/useDesktopWidgets'
import { isSelfHost } from '@/lib/host-kind'
import { useHosts } from '@/hooks/useHosts'
import { useTaskSummary } from '@/hooks/useTaskSummary'
import { useSessionActivity, type SessionActivityStatus } from '@/hooks/useSessionActivity'
import { SubconsciousStatus } from './SubconsciousStatus'
import AgentBadge from './AgentBadge'
import InfraIcon from './InfraIcon'
import SidebarViewSwitcher, { type SidebarView } from './sidebar/SidebarViewSwitcher'
import TeamListView from './sidebar/TeamListView'
import MeetingListView from './sidebar/MeetingListView'
import { useToast } from '@/contexts/ToastContext'
import { getAgentBaseUrl } from '@/lib/agent-utils'
import { computeHash, getAvatarUrl } from '@/lib/hash-utils'
import { buildWakeBody, type WakeChoiceOptions } from '@/lib/wake-request'
import { canWakeInOneClick, oneClickWakeOptions, oneClickToast } from '@/lib/wake-flow'
import { useT } from '@/lib/i18n'
import { copyText } from '@/lib/copy-text'

interface AgentListProps {
  agents: UnifiedAgent[]
  activeAgentId: string | null
  onAgentSelect: (agent: UnifiedAgent) => void
  onShowAgentProfile: (agent: UnifiedAgent) => void
  onShowAgentProfileDangerZone?: (agent: UnifiedAgent) => void  // Opens profile scrolled to danger zone
  onImportAgent?: () => void  // Opens import dialog
  loading?: boolean
  error?: Error | null
  onRefresh?: () => void
  stats?: {
    total: number
    online: number
    offline: number
    orphans: number
  } | null
  subconsciousRefreshTrigger?: number  // Increment to force subconscious status refresh
  sidebarWidth?: number  // Current sidebar width for responsive grid
}

/**
 * DYNAMIC COLOR SYSTEM - Same as SessionList for consistency
 */
const CATEGORY_COUNT = 8

/**
 * Category identity.
 *
 * Values live in app/globals.css as CSS variables — one source of truth — so a
 * palette change is a stylesheet edit, not a sweep through component code. The
 * colours themselves are unchanged from the hardcoded table this replaced.
 */
const COLOR_PALETTE = Array.from({ length: CATEGORY_COUNT }, (_, i) => ({
  primary: `rgb(var(--cat-${i}-primary))`,
  bg: `rgb(var(--cat-${i}-primary) / 0.05)`,
  border: `rgb(var(--cat-${i}-primary))`,
  icon: `rgb(var(--cat-${i}-icon))`,
  hover: `rgb(var(--cat-${i}-primary) / 0.1)`,
  active: `rgb(var(--cat-${i}-primary) / 0.15)`,
  activeText: `rgb(var(--cat-${i}-text))`,
}))

const DEFAULT_ICON = Layers

export default function AgentList({
  agents,
  activeAgentId,
  onAgentSelect,
  onShowAgentProfile,
  onShowAgentProfileDangerZone,
  onImportAgent,
  loading,
  error,
  onRefresh,
  stats,
  subconsciousRefreshTrigger,
  sidebarWidth = 320,
}: AgentListProps) {
  const t = useT()
  const { addToast } = useToast()
  const [showWizardModal, setShowWizardModal] = useState(false)
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({})
  const [viewMode, setViewMode] = useState<'list' | 'grid'>(() => {
    if (typeof window === 'undefined') return 'list'
    return (localStorage.getItem('agent-sidebar-view-mode') as 'list' | 'grid') || 'list'
  })
  // Track if user manually toggled view mode (don't auto-switch if true)
  const [userOverrodeViewMode, setUserOverrodeViewMode] = useState(false)
  const prevSidebarWidthRef = useRef(sidebarWidth)
  const [hibernatingAgents, setHibernatingAgents] = useState<Set<string>>(new Set())
  const [wakingAgents, setWakingAgents] = useState<Set<string>>(new Set())
  const [wakeDialogAgent, setWakeDialogAgent] = useState<UnifiedAgent | null>(null)

  // Drag-and-drop state
  const [draggedAgent, setDraggedAgent] = useState<UnifiedAgent | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null) // Format: "level1" or "level1-level2"

  // Host management
  const { hosts } = useHosts()
  const taskCounts = useTaskSummary(hosts)
  const { widgets, setShown } = useDesktopWidgets()
  const [selectedHostFilter, setSelectedHostFilter] = useState<string>(() => {
    if (typeof window === 'undefined') return 'all'
    return localStorage.getItem('agent-sidebar-host-filter') || 'all'
  })
  const [hostsExpanded, setHostsExpanded] = useState(() => {
    if (typeof window === 'undefined') return true
    const saved = localStorage.getItem('agent-sidebar-hosts-expanded')
    return saved !== 'false'
  })

  // Footer accordion state
  const [footerExpanded, setFooterExpanded] = useState(() => {
    if (typeof window === 'undefined') return true
    const saved = localStorage.getItem('agent-sidebar-footer-expanded')
    return saved !== 'false'
  })

  // Search state
  const [searchQuery, setSearchQuery] = useState('')
  // Status filter (the legend under the search): one status, or all
  const [statusFilter, setStatusFilter] = useState<AgentPresence | null>(() => {
    if (typeof window === 'undefined') return null
    const saved = localStorage.getItem('agent-sidebar-status-filter') as AgentPresence | null
    return saved && PRESENCE_FILTERS.includes(saved) ? saved : null
  })

  // Favorites state (persisted in localStorage)
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set()
    try {
      const stored = localStorage.getItem('agent-favorites')
      return stored ? new Set(JSON.parse(stored)) : new Set()
    } catch { return new Set() }
  })

  useEffect(() => {
    localStorage.setItem('agent-favorites', JSON.stringify([...favoriteIds]))
  }, [favoriteIds])

  const toggleFavorite = (agentId: string) => {
    setFavoriteIds(prev => {
      const next = new Set(prev)
      next.has(agentId) ? next.delete(agentId) : next.add(agentId)
      return next
    })
  }

  // Sidebar view state (agents / teams / meetings)
  const [sidebarView, setSidebarView] = useState<SidebarView>(() => {
    if (typeof window === 'undefined') return 'agents'
    return (localStorage.getItem('agent-sidebar-view') as SidebarView) || 'agents'
  })

  // Session activity tracking (for waiting/active/idle status)
  const { getSessionActivity, presenceOf, blockedOf, stallOf, snapshotOf } = useSessionActivity()

  // State for accordion panels - load from localStorage
  const [expandedLevel1, setExpandedLevel1] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set()
    const saved = localStorage.getItem('agent-sidebar-expanded-level1')
    if (saved) {
      try {
        return new Set(JSON.parse(saved))
      } catch (e) {
        return new Set()
      }
    }
    return new Set()
  })
  const [expandedLevel2, setExpandedLevel2] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set()
    const saved = localStorage.getItem('agent-sidebar-expanded-level2')
    if (saved) {
      try {
        return new Set(JSON.parse(saved))
      } catch (e) {
        return new Set()
      }
    }
    return new Set()
  })

  // Filter agents by selected host and search query, then by status
  const searchedAgents = useMemo(() => {
    let result = selectedHostFilter === 'all'
      ? agents
      : agents.filter((a) => a.hostId === selectedHostFilter)

    // Apply search filter (name, label, or host)
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase().trim()
      result = result.filter((a) =>
        a.name?.toLowerCase().includes(query) ||
        a.label?.toLowerCase().includes(query) ||
        a.hostId?.toLowerCase().includes(query) ||
        a.hostName?.toLowerCase().includes(query)
      )
    }

    return result
  }, [agents, selectedHostFilter, searchQuery])

  const statusCounts = useMemo(() => {
    const counts: Partial<Record<AgentPresence, number>> = {}
    for (const a of searchedAgents) { const p = presenceOf(a); counts[p] = (counts[p] ?? 0) + 1 }
    return counts
  }, [searchedAgents, presenceOf])

  const filteredAgents = useMemo(
    () => statusFilter ? searchedAgents.filter((a) => presenceOf(a) === statusFilter) : searchedAgents,
    [searchedAgents, statusFilter, presenceOf],
  )

  useEffect(() => {
    if (statusFilter) localStorage.setItem('agent-sidebar-status-filter', statusFilter)
    else localStorage.removeItem('agent-sidebar-status-filter')
  }, [statusFilter])

  // Group agents by tags (level1 = first tag, level2 = second tag)
  const groupedAgents = useMemo(() => {
    const groups: Record<string, Record<string, UnifiedAgent[]>> = {}

    filteredAgents.forEach((agent) => {
      const tags = agent.tags || []
      const level1 = tags[0] || 'ungrouped'
      const level2 = tags[1] || 'default'

      if (!groups[level1]) groups[level1] = {}
      if (!groups[level1][level2]) groups[level1][level2] = []

      groups[level1][level2].push(agent)
    })

    return groups
  }, [filteredAgents])

  // Calculate grid columns based on sidebar width
  // 320px = 1 col, 480px = 2 cols, 640px+ = 3 cols
  const gridColumns = useMemo(() => {
    if (sidebarWidth >= 640) return 3
    if (sidebarWidth >= 480) return 2
    return 1
  }, [sidebarWidth])

  // Auto-switch view mode when sidebar is being resized
  // But respect user's manual toggle until they cross the width threshold again
  useEffect(() => {
    const prevWidth = prevSidebarWidthRef.current
    const widthChanged = prevWidth !== sidebarWidth
    prevSidebarWidthRef.current = sidebarWidth

    if (!widthChanged) return

    // Reset user override when crossing the 480px threshold (resize resets manual choice)
    const crossedThreshold = (prevWidth < 480 && sidebarWidth >= 480) || (prevWidth >= 480 && sidebarWidth < 480)
    if (crossedThreshold) {
      setUserOverrodeViewMode(false)
    }

    // Auto-switch if user hasn't manually overridden
    if (!userOverrodeViewMode) {
      if (sidebarWidth >= 480 && viewMode === 'list') {
        setViewMode('grid')
      } else if (sidebarWidth < 480 && viewMode === 'grid') {
        setViewMode('list')
      }
    }
  }, [sidebarWidth, viewMode, userOverrodeViewMode])

  // Initialize NEW panels as open on first mount
  const initializedRef = useRef(false)
  useEffect(() => {
    if (initializedRef.current) return
    initializedRef.current = true

    setExpandedLevel1((prev) => {
      const newExpanded = new Set(prev)
      Object.keys(groupedAgents).forEach((level1) => {
        if (!prev.has(level1)) {
          newExpanded.add(level1)
        }
      })
      return newExpanded
    })

    setExpandedLevel2((prev) => {
      const newExpanded = new Set(prev)
      Object.entries(groupedAgents).forEach(([level1, level2Groups]) => {
        Object.keys(level2Groups).forEach((level2) => {
          const key = `${level1}-${level2}`
          if (!prev.has(key)) {
            newExpanded.add(key)
          }
        })
      })
      return newExpanded
    })
  }, [groupedAgents])

  // Save expanded state to localStorage
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('agent-sidebar-expanded-level1', JSON.stringify(Array.from(expandedLevel1)))
    }
  }, [expandedLevel1])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('agent-sidebar-expanded-level2', JSON.stringify(Array.from(expandedLevel2)))
    }
  }, [expandedLevel2])

  // Fetch unread message counts for all agents (using agent ID for storage), every 10 s. The effect keys on the
  // agents' ids and hosts only: `agents` changes on every status update, and re-running per change sent one request
  // per agent each time, which filled the browser's 6 connections per host (a remote agent's Canvas never loaded).
  const unreadAgentsRef = useRef(agents)
  unreadAgentsRef.current = agents
  const unreadKey = agents.map((a) => `${a.id}@${getAgentBaseUrl(a)}`).join(',')
  useEffect(() => {
    let running = false
    const fetchUnreadCounts = async () => {
      if (running) return // the last round is still waiting on a slow host
      running = true
      // One request per host for all its agents (messages persist, so offline agents count too). A host older than
      // the unread-counts action answers without `counts`: ask it per agent, as before.
      const byHost = new Map<string, typeof unreadAgentsRef.current>()
      for (const agent of unreadAgentsRef.current) {
        const baseUrl = getAgentBaseUrl(agent)
        byHost.set(baseUrl, [...(byHost.get(baseUrl) || []), agent])
      }
      const counts: Record<string, number> = {}
      await Promise.all([...byHost].map(async ([baseUrl, hostAgents]) => {
        try {
          const response = await fetch(`${baseUrl}/api/messages?action=unread-counts`)
          const data = await response.json()
          if (data?.counts) {
            for (const agent of hostAgents) if (data.counts[agent.id] > 0) counts[agent.id] = data.counts[agent.id]
            return
          }
        } catch { /* host unreachable: its agents show no count */ return }
        await Promise.all(hostAgents.map(async (agent) => {
          try {
            const response = await fetch(`${baseUrl}/api/messages?agent=${encodeURIComponent(agent.id)}&action=unread-count`)
            const data = await response.json()
            if (data.count > 0) counts[agent.id] = data.count
          } catch { /* silently 0 */ }
        }))
      }))

      setUnreadCounts(counts)
      running = false
    }

    fetchUnreadCounts()
    const interval = setInterval(fetchUnreadCounts, 10000)
    return () => clearInterval(interval)
  }, [unreadKey])

  // Persist view mode
  useEffect(() => {
    localStorage.setItem('agent-sidebar-view-mode', viewMode)
  }, [viewMode])

  // Persist sidebar view
  useEffect(() => {
    localStorage.setItem('agent-sidebar-view', sidebarView)
  }, [sidebarView])

  // Persist footer expanded state
  useEffect(() => {
    localStorage.setItem('agent-sidebar-footer-expanded', footerExpanded.toString())
  }, [footerExpanded])

  // Persist hosts expanded state
  useEffect(() => {
    localStorage.setItem('agent-sidebar-hosts-expanded', hostsExpanded.toString())
  }, [hostsExpanded])

  // Persist selected host filter
  useEffect(() => {
    localStorage.setItem('agent-sidebar-host-filter', selectedHostFilter)
  }, [selectedHostFilter])

  const toggleLevel1 = (level1: string) => {
    setExpandedLevel1((prev) => {
      const next = new Set(prev)
      if (next.has(level1)) {
        next.delete(level1)
      } else {
        next.add(level1)
      }
      return next
    })
  }

  const toggleLevel2 = (level1: string, level2: string) => {
    const key = `${level1}-${level2}`
    setExpandedLevel2((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }

  const getCategoryColor = (category: string) => {
    const storageKey = `category-color-${category.toLowerCase()}`
    const savedColor = typeof window !== 'undefined' ? localStorage.getItem(storageKey) : null
    if (savedColor) {
      try {
        return JSON.parse(savedColor)
      } catch (e) {
        // Continue to default
      }
    }

    const hash = computeHash(category)

    const colorIndex = Math.abs(hash) % COLOR_PALETTE.length
    return COLOR_PALETTE[colorIndex]
  }

  const countAgentsInCategory = (level1: string) => {
    const level2Groups = groupedAgents[level1]
    return Object.values(level2Groups).reduce((sum, agents) => sum + agents.length, 0)
  }

  const handleAgentClick = (agent: UnifiedAgent) => {
    // The server's verdict: running or hibernated opens the tabs
    if (isRunning(agent) || isHibernatedAgent(agent)) {
      // Online or hibernated agent - select and show tabs
      onAgentSelect(agent)
    } else {
      // Truly offline agent (no session config) - show profile panel
      onShowAgentProfile(agent)
    }
  }

  const handleHibernate = async (agent: UnifiedAgent, e: React.MouseEvent) => {
    e.stopPropagation()

    if (hibernatingAgents.has(agent.id)) return

    setHibernatingAgents(prev => new Set(prev).add(agent.id))

    try {
      // Always call local server — the route proxies to remote hosts server-side
      const response = await fetch(`/api/agents/${agent.id}/hibernate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hostUrl: agent.hostUrl }),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.message || data.error || t('Failed to hibernate agent'))
      }

      // Refresh the agent list to show updated status
      onRefresh?.()
    } catch (error) {
      console.error('Failed to hibernate agent:', error)
      const errMsg = error instanceof Error ? error.message : t('Unknown error')
      addToast({
        type: 'error',
        title: t('Failed to hibernate agent'),
        message: agent.hostUrl ? t('Host {hostUrl} may be unreachable: {errMsg}', { hostUrl: agent.hostUrl, errMsg }) : t('{errMsg}. Check your network connection and try again.', { errMsg }),
      })
    } finally {
      setHibernatingAgents(prev => {
        const next = new Set(prev)
        next.delete(agent.id)
        return next
      })
    }
  }

  const handleWake = (agent: UnifiedAgent, e: React.MouseEvent) => {
    e.stopPropagation()
    if (wakingAgents.has(agent.id)) return
    // One click wakes with what the agent already has (its tool, mode and options). The dialog opens for a
    // first wake, or when the person asks to choose (Shift-click).
    if (e.shiftKey || !canWakeInOneClick(agent)) {
      setWakeDialogAgent(agent)
      return
    }
    const t = oneClickToast(agent.name, agent)
    addToast({ type: t.handsOff ? 'warning' : 'info', title: t.title, message: t.message, duration: 4000 })
    void performWake(agent, '', oneClickWakeOptions(agent))
  }

  const handleWakeConfirm = async (program: string, options?: WakeChoiceOptions) => {
    if (!wakeDialogAgent) return
    await performWake(wakeDialogAgent, program, options)
  }

  const performWake = async (agent: UnifiedAgent, program: string, options?: WakeChoiceOptions) => {
    setWakingAgents(prev => new Set(prev).add(agent.id))

    try {
      // Always call local server — the route proxies to remote hosts server-side
      // One builder for every screen: it always sends the chosen permission mode (the old code dropped
      // "supervised", and the server then used the mode stored on the agent), and `remember`.
      const body = buildWakeBody(program, options, agent.hostUrl)
      const response = await fetch(`/api/agents/${agent.id}/wake`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.message || data.error || t('Failed to wake agent'))
      }

      // Close dialog and refresh the agent list
      setWakeDialogAgent(null)
      onRefresh?.()
    } catch (error) {
      console.error('Failed to wake agent:', error)
      const errMsg = error instanceof Error ? error.message : t('Unknown error')
      addToast({
        type: 'error',
        title: t('Failed to wake agent'),
        message: agent.hostUrl ? t('Host {hostUrl} may be unreachable: {errMsg}', { hostUrl: agent.hostUrl, errMsg }) : t('{errMsg}. Check your network connection and try again.', { errMsg }),
      })
      setWakeDialogAgent(null)
    } finally {
      setWakingAgents(prev => {
        const next = new Set(prev)
        next.delete(agent.id)
        return next
      })
    }
  }

  // Drag and drop handlers
  const handleDragStart = (e: React.DragEvent, agent: UnifiedAgent) => {
    setDraggedAgent(agent)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', agent.id)
    // Add drag image styling
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = '0.5'
    }
  }

  const handleDragEnd = (e: React.DragEvent) => {
    setDraggedAgent(null)
    setDropTarget(null)
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = '1'
    }
  }

  const handleDragOver = (e: React.DragEvent, target: string) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (dropTarget !== target) {
      setDropTarget(target)
    }
  }

  const handleDragLeave = (e: React.DragEvent) => {
    // Only clear drop target if we're leaving the actual element
    // (not just moving to a child element)
    const relatedTarget = e.relatedTarget as HTMLElement
    if (!e.currentTarget.contains(relatedTarget)) {
      setDropTarget(null)
    }
  }

  const handleDrop = async (e: React.DragEvent, level1: string, level2?: string) => {
    e.preventDefault()
    setDropTarget(null)

    if (!draggedAgent) return

    // Calculate new tags
    const newTags = level2 && level2 !== 'default' ? [level1, level2] : [level1]

    // Check if tags actually changed
    const currentTags = draggedAgent.tags || []
    const currentLevel1 = currentTags[0] || 'ungrouped'
    const currentLevel2 = currentTags[1] || 'default'

    if (currentLevel1 === level1 && currentLevel2 === (level2 || 'default')) {
      setDraggedAgent(null)
      return // No change
    }

    try {
      // Use agent's hostUrl for remote agents
      const baseUrl = getAgentBaseUrl(draggedAgent)
      const response = await fetch(`${baseUrl}/api/agents/${draggedAgent.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tags: newTags }),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.message || data.error || t('Failed to move agent'))
      }

      // Refresh the agent list to show updated position
      onRefresh?.()
    } catch (error) {
      console.error('Failed to move agent:', error)
      addToast({
        type: 'error',
        title: t('Failed to move agent'),
        message: t('Could not complete the request. Check your network connection and try again.'),
      })
    } finally {
      setDraggedAgent(null)
    }
  }

  const handleCreateComplete = () => {
    setShowWizardModal(false)
    onRefresh?.()
  }

  return (
    <div className="flex flex-col h-full">
      {widgets.appBanner && (
        <div className="flex items-center gap-2 px-3 py-1 flex-shrink-0 border-b border-sidebar-border text-[11px] text-gray-400">
          <span className="flex-1 truncate">{t('Get the phone app: scan to connect')}</span>
          <ConnectPhoneButton />
          <button type="button" onClick={() => setShown('appBanner', false)} title={t('Close')} aria-label={t('Close')} className="p-0.5 rounded hover:bg-gray-700 hover:text-gray-200">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {widgets.activity && (
        <SignalsPanel
          agents={agents.map((a) => ({ id: a.id, name: a.label || a.name, hostId: a.hostId, presence: presenceOf(a) }))}
          onClose={() => setShown('activity', false)}
        />
      )}
      {/* Header */}
      <div className="px-4 py-3 border-b border-sidebar-border">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-100">
            {t('AI Agents')}
            <span className="ml-2 text-sm font-normal text-gray-400">
              {stats ? `${stats.online}/${stats.total}` : agents.length}
            </span>
          </h2>
          <div className="flex items-center gap-2">
            {/* Stats indicators */}
            {stats && stats.offline > 0 && (
              <div
                className="flex items-center gap-1 px-2 py-1 rounded-full bg-gray-700/50 text-xs text-gray-400"
                title={t('{offline} offline agent(s)', { offline: stats.offline })}
              >
                <WifiOff className="w-3 h-3" />
                <span>{stats.offline}</span>
              </div>
            )}
            <div className="relative">
              {/* Pulsing ring when no agents */}
              {agents.length === 0 && (
                <>
                  <span className="absolute inset-0 rounded-lg bg-green-500/30 animate-ping" />
                  <span className="absolute inset-0 rounded-lg bg-green-500/20 animate-pulse" />
                </>
              )}
              <button
                onClick={() => setShowWizardModal(true)}
                className={`relative p-1.5 rounded-lg hover:bg-sidebar-hover transition-all duration-200 text-green-400 hover:text-green-300 hover:scale-110 ${
                  agents.length === 0 ? 'ring-2 ring-green-500/50' : ''
                }`}
                aria-label={t('Create new agent')}
                title={t('Create new agent')}
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
            {/* View mode toggle */}
            <button
              onClick={() => {
                setViewMode(viewMode === 'list' ? 'grid' : 'list')
                setUserOverrodeViewMode(true) // User manually toggled, respect their choice
              }}
              className="p-1.5 rounded-lg hover:bg-sidebar-hover transition-all duration-200 text-gray-400 hover:text-gray-200 hover:scale-110"
              aria-label={viewMode === 'list' ? t('Switch to grid view') : t('Switch to list view')}
              title={viewMode === 'list' ? t('Grid view') : t('List view')}
            >
              {viewMode === 'list' ? (
                <LayoutGrid className="w-4 h-4" />
              ) : (
                <List className="w-4 h-4" />
              )}
            </button>
            {onImportAgent && (
              <button
                onClick={onImportAgent}
                className="p-1.5 rounded-lg hover:bg-sidebar-hover transition-all duration-200 text-purple-400 hover:text-purple-300 hover:scale-110"
                aria-label={t('Import agent')}
                title={t('Import agent')}
              >
                <Upload className="w-4 h-4" />
              </button>
            )}
            <button
              onClick={onRefresh}
              disabled={loading}
              className="p-1.5 rounded-lg hover:bg-sidebar-hover transition-all duration-200 disabled:opacity-50 hover:scale-110"
              aria-label={t('Refresh agents')}
            >
              {/* Wrap SVG in div for hardware-accelerated animation */}
              <div className={loading ? 'animate-spin' : ''}>
                <RefreshCw className="w-4 h-4" />
              </div>
            </button>
          </div>
        </div>

        {/* Search Input */}
        <div className="mt-3 px-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" />
            <input
              type="text"
              placeholder={t('Search by name, label, host...')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-8 py-1.5 text-sm bg-gray-800/50 border border-gray-700 rounded-lg text-gray-200 placeholder-gray-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/50 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-gray-500 hover:text-gray-300 hover:bg-gray-700 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {(searchQuery || statusFilter) && (
            <div className="mt-1 text-xs text-gray-500">
              {t.n(filteredAgents.length, '{n} result', '{n} results')}
            </div>
          )}
        </div>

        {/* What the status colours mean */}
        <PresenceLegend className="px-4 pt-1 pb-2" counts={statusCounts} selected={statusFilter} onSelect={setStatusFilter} />

        {/* Favorites Speed Dial */}
        {(() => {
          const favoriteAgents = agents.filter(a => favoriteIds.has(a.id))
          if (favoriteAgents.length === 0) return null
          return (
            <div className="mt-3 px-2">
              <div className="flex items-center gap-1.5 mb-2">
                <Star className="w-3 h-3 fill-yellow-400 text-yellow-400" />
                <span className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">{t('Favorites')}</span>
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-thin">
                {favoriteAgents.map(agent => {
                  const isActive = activeAgentId === agent.id
                  const isOnline = isRunning(agent)
                  const avatarUrl = agent.avatar && (agent.avatar.startsWith('http') || agent.avatar.startsWith('/'))
                    ? agent.avatar
                    : getAvatarUrl(agent.id)
                  const isEmoji = agent.avatar && !agent.avatar.startsWith('http') && !agent.avatar.startsWith('/') && agent.avatar.length <= 8

                  return (
                    <div
                      key={agent.id}
                      className="relative flex flex-col items-center flex-shrink-0 group/fav cursor-pointer"
                      onClick={() => onAgentSelect(agent)}
                      title={agent.label || agent.name}
                    >
                      <div className={`relative w-9 h-9 rounded-full overflow-hidden ring-2 transition-all ${
                        isActive ? 'ring-blue-500 shadow-lg shadow-blue-500/30' : 'ring-slate-600 hover:ring-slate-400'
                      }`}>
                        {isEmoji ? (
                          <div className="w-full h-full bg-slate-700 flex items-center justify-center">
                            <span className="text-lg">{agent.avatar}</span>
                          </div>
                        ) : (
                          <LiveAvatar
                            agentId={agent.id}
                            avatar={avatarUrl}
                            hostUrl={getAgentBaseUrl(agent)}
                            of={agent}
                            size={36}
                            ring={false}
                            alt={agent.label || agent.name}
                          />
                        )}
                        {/* Online dot */}
                        {isOnline && (
                          <span className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-green-400 rounded-full ring-2 ring-slate-900" />
                        )}
                      </div>
                      {/* Remove button on hover */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleFavorite(agent.id)
                        }}
                        className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-slate-700 text-slate-400 hover:bg-red-500/80 hover:text-white items-center justify-center text-[10px] hidden group-hover/fav:flex transition-colors"
                        title={t('Remove from favorites')}
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                      <span className="mt-1 text-[10px] text-gray-400 truncate max-w-[44px] text-center leading-tight">
                        {agent.label || agent.name}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {/* Host List - Collapsible */}
        {widgets.hosts && (
        <div className="mt-3">
          <div className="flex items-center text-gray-400">
            <button
              onClick={() => setHostsExpanded(!hostsExpanded)}
              className="flex-1 flex items-center gap-1.5 px-2 py-1.5 rounded text-xs hover:bg-gray-800 hover:text-gray-300 transition-all"
            >
              <ChevronRight
                className={`w-4 h-4 transition-transform ${hostsExpanded ? 'rotate-90' : ''}`}
              />
              <Server className="w-3.5 h-3.5" />
              <span className="font-medium">{t('Hosts')}</span>
            </button>
            <button type="button" onClick={() => setShown('hosts', false)} title={t('Close the Hosts list')} aria-label={t('Close the Hosts list')} className="p-1 mr-1 rounded hover:bg-gray-800 hover:text-gray-300">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {hostsExpanded && (
            <div className="mt-1 space-y-1 pl-1">
              <button
                onClick={() => setSelectedHostFilter('all')}
                className={`w-full flex items-center justify-between px-2 py-1.5 rounded text-xs transition-all ${
                  selectedHostFilter === 'all'
                    ? 'bg-blue-500/20 text-blue-300'
                    : 'text-gray-400 hover:bg-gray-800 hover:text-gray-300'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5" />
                  {t('All Hosts')}
                </span>
                <span className={selectedHostFilter === 'all' ? 'text-blue-400' : 'text-gray-500'}>
                  {agents.length}
                </span>
              </button>

              {hosts.map((host) => {
                const count = agents.filter((a) => a.hostId === host.id).length
                const isSelected = selectedHostFilter === host.id
                const isSelf = isSelfHost(host)

                return (
                  <div
                    key={host.id}
                    className={`flex items-center gap-1 pr-1 rounded text-xs transition-all ${
                      isSelected
                        ? 'bg-blue-500/20 text-blue-300'
                        : 'text-gray-400 hover:bg-gray-800 hover:text-gray-300'
                    }`}
                  >
                  <button
                    onClick={() => setSelectedHostFilter(host.id)}
                    className="flex-1 min-w-0 flex items-center justify-between px-2 py-1.5"
                  >
                    <span className="flex items-center gap-1.5">
                      {isSelf ? (
                        <Terminal className="w-3.5 h-3.5" />
                      ) : (
                        <Network className="w-3.5 h-3.5" />
                      )}
                      {host.name}
                    </span>
                    <span className={isSelected ? 'text-blue-400' : 'text-gray-500'}>
                      {count}
                    </span>
                  </button>
                  <ConnectPhoneButton baseUrl={isSelf ? '' : host.url} className="text-gray-500" />
                  </div>
                )
              })}

              <Link href="/settings?tab=hosts">
                <button className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded text-xs text-gray-400 hover:bg-gray-800 hover:text-gray-300 border border-dashed border-gray-700 hover:border-gray-600 transition-all">
                  <Plus className="w-3.5 h-3.5" />
                  {t('Add Host')}
                </button>
              </Link>
            </div>
          )}
        </div>
        )}

        {/* View Switcher */}
        <SidebarViewSwitcher activeView={sidebarView} onViewChange={setSidebarView} />
      </div>

      {/* Error State */}
      {error && (
        <div className="px-4 py-3 bg-red-900/20 border-b border-red-800">
          <p className="text-sm text-red-400">{t('Failed to load agents')}</p>
        </div>
      )}

      {/* Teams View */}
      {sidebarView === 'teams' && (
        <div className="flex-1 overflow-y-auto custom-scrollbar">
          <TeamListView agents={agents} searchQuery={searchQuery} />
        </div>
      )}

      {/* Meetings View */}
      {sidebarView === 'meetings' && (
        <div className="flex-1 min-h-0">
          <MeetingListView agents={agents} searchQuery={searchQuery} />
        </div>
      )}

      {/* Agent List */}
      {sidebarView === 'agents' && (
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        {loading && agents.length === 0 ? (
          <div className="px-4 py-8 text-center text-gray-400">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-400 mx-auto mb-2"></div>
            <p className="text-sm">{t('Loading agents...')}</p>
          </div>
        ) : agents.length === 0 ? (
          <div className="px-6 py-12 text-center">
            {/* Welcome animation */}
            <div className="relative mb-6">
              {/* Pulsing rings */}
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-32 h-32 rounded-full border-2 border-green-500/20 animate-ping" style={{ animationDuration: '2s' }} />
              </div>
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-24 h-24 rounded-full border-2 border-green-500/30 animate-ping" style={{ animationDuration: '2s', animationDelay: '0.5s' }} />
              </div>

              {/* Central icon */}
              <div className="relative flex items-center justify-center h-32">
                <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-green-500/20 to-emerald-500/20 border border-green-500/30 flex items-center justify-center">
                  <Plus className="w-10 h-10 text-green-400" />
                </div>
              </div>
            </div>

            {/* Welcome text */}
            <h3 className="text-xl font-semibold text-gray-100 mb-2">
              {t('Welcome to AI Maestro!')}
            </h3>
            <p className="text-sm text-gray-400 mb-6 max-w-xs mx-auto">
              {t('Create your first AI agent to get started. Each agent runs in its own terminal session.')}
            </p>

            {/* Arrow pointing up */}
            <div className="flex flex-col items-center gap-2 mb-4">
              <div className="animate-bounce">
                <svg className="w-6 h-6 text-green-400 rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 14l-7 7m0 0l-7-7m7 7V3" />
                </svg>
              </div>
              <span className="text-xs text-green-400 font-medium">{t('Click the + button above')}</span>
            </div>

            {/* Or create button */}
            <button
              onClick={() => setShowWizardModal(true)}
              className="px-6 py-3 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white font-semibold rounded-xl shadow-lg shadow-green-500/25 hover:shadow-green-500/40 transition-all duration-300 transform hover:scale-105"
            >
              {t('Create Your First Agent')}
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          /* Grid View - Corporate Badge Layout with Collapsible Tag Groups */
          <div className="p-3 space-y-3">
            {Object.entries(groupedAgents)
              .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
              .map(([level1, level2Groups]) => {
                const colors = getCategoryColor(level1)
                const agentCount = countAgentsInCategory(level1)
                const isExpanded = expandedLevel1.has(level1)

                return (
                  <div key={level1} className="rounded-lg overflow-hidden border border-slate-700/50">
                    {/* Level 1 Header - Collapsible */}
                    <button
                      onClick={() => toggleLevel1(level1)}
                      className="w-full flex items-center gap-2 px-3 py-2 hover:bg-slate-700/30 transition-colors"
                      style={{ backgroundColor: colors.bg }}
                    >
                      <ChevronRight
                        className={`w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
                        style={{ color: colors.icon }}
                      />
                      <span
                        className="font-bold uppercase text-xs tracking-wider flex-1 text-left"
                        style={{ color: colors.icon }}
                      >
                        {level1}
                      </span>
                      <span
                        className="text-xs px-2 py-0.5 rounded-full font-medium"
                        style={{ backgroundColor: colors.active, color: colors.activeText }}
                      >
                        {agentCount}
                      </span>
                    </button>

                    {/* Level 1 Content */}
                    {isExpanded && (
                      <div className="p-2 space-y-3 bg-slate-900/30">
                        {Object.entries(level2Groups)
                          .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
                          .map(([level2, agentsList]) => {
                            const level2Key = `${level1}-${level2}`
                            const isLevel2Expanded = expandedLevel2.has(level2Key)

                            return (
                              <div key={level2Key}>
                                {/* Level 2 Header - Collapsible (skip if "default") */}
                                {level2 !== 'default' && (
                                  <button
                                    onClick={() => toggleLevel2(level1, level2)}
                                    className="w-full flex items-center gap-2 px-2 py-1.5 mb-2 rounded-md hover:bg-slate-700/30 transition-colors"
                                  >
                                    <ChevronRight
                                      className={`w-3 h-3 transition-transform duration-200 text-slate-400 ${isLevel2Expanded ? 'rotate-90' : ''}`}
                                    />
                                    <Folder className="w-3.5 h-3.5" style={{ color: colors.icon }} />
                                    <span className="text-xs text-slate-300 capitalize flex-1 text-left">
                                      {level2}
                                    </span>
                                    <span
                                      className="text-[10px] px-1.5 py-0.5 rounded-full"
                                      style={{ backgroundColor: colors.bg, color: colors.icon }}
                                    >
                                      {agentsList.length}
                                    </span>
                                  </button>
                                )}

                                {/* Agent Grid */}
                                {(level2 === 'default' || isLevel2Expanded) && (
                                  <div
                                    className="grid gap-2"
                                    style={{ gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))` }}
                                  >
                                    {[...agentsList]
                                      .sort((a, b) => {
                                        // Sort by status first (online > hibernated > offline), then by alias
                                        const aOnline = statusRank(a)
                                        const bOnline = statusRank(b)
                                        if (aOnline !== bOnline) return bOnline - aOnline
                                        return (a.label || a.name || '').toLowerCase().localeCompare((b.label || b.name || '').toLowerCase())
                                      })
                                      .map((agent) => {
                                        const isOnline = isRunning(agent)
                                        const isHibernated = isHibernatedAgent(agent)
                                        const sessionName = agent.name
                                        const activityInfo = sessionName ? getSessionActivity(sessionName) : null

                                        return (
                                          <AgentBadge
                                            key={agent.id}
                                            agent={agent}
                                            isSelected={activeAgentId === agent.id}
                                            activityStatus={activityInfo?.status}
                                            unreadCount={unreadCounts[agent.id]}
                                            onSelect={handleAgentClick}
                                            onRename={() => onShowAgentProfile(agent)}
                                            onDelete={() => onShowAgentProfileDangerZone?.(agent)}
                                            onHibernate={isOnline ? () => {
                                              handleHibernate(agent, { stopPropagation: () => {} } as React.MouseEvent)
                                            } : undefined}
                                            onWake={isHibernated ? () => setWakeDialogAgent(agent) : undefined}
                                            onOpenTerminal={isOnline ? () => handleAgentClick(agent) : undefined}
                                            onSendMessage={() => {/* TODO: Implement send message dialog */}}
                                            onCopyId={() => copyText(agent.id).catch(() => {})}
                                            isFavorite={favoriteIds.has(agent.id)}
                                            onToggleFavorite={(a) => toggleFavorite(a.id)}
                                          />
                                        )
                                      })}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                      </div>
                    )}
                  </div>
                )
              })}
          </div>
        ) : (
          /* List View - Hierarchical Layout */
          <div className="py-2">
            {Object.entries(groupedAgents)
              .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
              .map(([level1, level2Groups]) => {
              const colors = getCategoryColor(level1)
              const isExpanded = expandedLevel1.has(level1)
              const CategoryIcon = DEFAULT_ICON
              const agentCount = countAgentsInCategory(level1)

              return (
                <div key={level1} className="mb-1">
                  {/* Level 1 Header - Drop target */}
                  <button
                    onClick={() => toggleLevel1(level1)}
                    onDragOver={(e) => handleDragOver(e, level1)}
                    onDragLeave={handleDragLeave}
                    onDrop={(e) => handleDrop(e, level1)}
                    className={`w-full px-3 py-2.5 flex items-center gap-3 text-left hover:bg-sidebar-hover transition-all duration-200 group rounded-lg mx-1 ${
                      dropTarget === level1 ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-gray-900' : ''
                    }`}
                    style={{
                      backgroundColor: dropTarget === level1 ? colors.active : (isExpanded ? colors.bg : 'transparent'),
                    }}
                  >
                    <div
                      className="flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-all duration-200"
                      style={{
                        backgroundColor: colors.bg,
                        border: `1px solid ${colors.border}40`,
                      }}
                    >
                      <CategoryIcon className="w-4 h-4" style={{ color: colors.icon }} />
                    </div>

                    <div className="flex-1 min-w-0 flex items-center gap-2">
                      <span
                        className="font-semibold uppercase text-xs tracking-wider truncate"
                        style={{ color: isExpanded ? colors.activeText : colors.icon }}
                      >
                        {level1}
                      </span>
                      <span
                        className="text-xs font-medium px-2 py-0.5 rounded-full transition-all duration-200"
                        style={{
                          backgroundColor: colors.bg,
                          color: colors.icon,
                          border: `1px solid ${colors.border}30`,
                        }}
                      >
                        {agentCount}
                      </span>
                    </div>

                    <ChevronRight
                      className={`w-4 h-4 transition-transform duration-200 flex-shrink-0 ${
                        isExpanded ? 'rotate-90' : ''
                      }`}
                      style={{ color: colors.icon }}
                    />
                  </button>

                  {/* Level 2 Groups */}
                  {isExpanded && (
                    <div className="ml-2 mt-1 space-y-0.5">
                      {Object.entries(level2Groups)
                        .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
                        .map(([level2, agentsList]) => {
                        const level2Key = `${level1}-${level2}`
                        const isLevel2Expanded = expandedLevel2.has(level2Key)

                        return (
                          <div key={level2Key}>
                            {/* Level 2 Header (hide if it's "default") - Drop target */}
                            {level2 !== 'default' && (
                              <button
                                onClick={() => toggleLevel2(level1, level2)}
                                onDragOver={(e) => handleDragOver(e, level2Key)}
                                onDragLeave={handleDragLeave}
                                onDrop={(e) => handleDrop(e, level1, level2)}
                                className={`w-full px-3 py-2 pl-10 flex items-center gap-2 text-left hover:bg-sidebar-hover transition-all duration-200 rounded-lg group ${
                                  dropTarget === level2Key ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-gray-900' : ''
                                }`}
                              >
                                <div className="flex-shrink-0">
                                  {isLevel2Expanded ? (
                                    <FolderOpen className="w-3.5 h-3.5" style={{ color: colors.icon }} />
                                  ) : (
                                    <Folder className="w-3.5 h-3.5" style={{ color: colors.icon }} />
                                  )}
                                </div>

                                <span className="text-sm text-gray-300 capitalize flex-1 truncate">
                                  {level2}
                                </span>

                                <span
                                  className="text-xs px-1.5 py-0.5 rounded-full"
                                  style={{
                                    backgroundColor: colors.bg,
                                    color: colors.icon,
                                  }}
                                >
                                  {agentsList.length}
                                </span>

                                <ChevronRight
                                  className={`w-3 h-3 transition-transform duration-200 ${
                                    isLevel2Expanded ? 'rotate-90' : ''
                                  }`}
                                  style={{ color: colors.icon }}
                                />
                              </button>
                            )}

                            {/* Agents */}
                            {(level2 === 'default' || isLevel2Expanded) && (
                              <ul className="space-y-0.5">
                                {[...agentsList]
                                  .sort((a, b) => {
                                    // Sort by status first (online > hibernated > offline), then by alias
                                    const aOnline = statusRank(a)
                                    const bOnline = statusRank(b)
                                    if (aOnline !== bOnline) return bOnline - aOnline
                                    return (a.label || a.name || '').toLowerCase().localeCompare((b.label || b.name || '').toLowerCase())
                                  })
                                  .map((agent) => {
                                  const isActive = activeAgentId === agent.id
                                  const isOnline = isRunning(agent)
                                  const isHibernated = isHibernatedAgent(agent)
                                  const indentClass = level2 === 'default' ? 'pl-10' : 'pl-14'

                                  // Get activity status for online agents
                                  const sessionName = agent.name
                                  const activityInfo = sessionName ? getSessionActivity(sessionName) : null
                                  const activityStatus = activityInfo?.status

                                  return (
                                    <li key={agent.id} className="group/agent relative">
                                      <div
                                        draggable
                                        onDragStart={(e) => handleDragStart(e, agent)}
                                        onDragEnd={handleDragEnd}
                                        onClick={() => handleAgentClick(agent)}
                                        className={`w-full py-2.5 px-3 ${indentClass} text-left transition-all duration-200 cursor-pointer rounded-lg relative overflow-hidden ${
                                          isActive
                                            ? 'shadow-sm'
                                            : 'hover:bg-sidebar-hover'
                                        } ${!isOnline ? 'opacity-70' : ''} ${
                                          draggedAgent?.id === agent.id ? 'opacity-50 scale-95' : ''
                                        }`}
                                        style={{
                                          backgroundColor: isActive ? colors.active : 'transparent',
                                        }}
                                      >
                                        {/* Active indicator */}
                                        {isActive && (
                                          <div
                                            className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-8 rounded-r-full transition-all duration-200"
                                            style={{ backgroundColor: colors.border }}
                                          />
                                        )}

                                        <div className="flex items-center justify-between gap-2">
                                          <div className="flex-1 min-w-0 flex items-center gap-3">
                                            {/* Avatar or Icon */}
                                            {agent.avatar && (agent.avatar.startsWith('http') || agent.avatar.startsWith('/')) ? (
                                              <LiveAvatar
                                                agentId={agent.id}
                                                avatar={agent.avatar}
                                                hostUrl={getAgentBaseUrl(agent)}
                                                of={agent}
                                                size={48}
                                              />
                                            ) : agent.avatar ? (
                                              <span className="text-3xl flex-shrink-0">{agent.avatar}</span>
                                            ) : (
                                              <User
                                                className="w-10 h-10 flex-shrink-0"
                                                style={{ color: isActive ? colors.activeText : colors.icon }}
                                              />
                                            )}

                                            {/* Agent name and host info - stacked layout */}
                                            <div className="flex-1 min-w-0">
                                              {/* First row: Agent name + badges + status */}
                                              <div className="flex items-center gap-1.5">
                                                <span
                                                  className={`text-sm truncate font-medium ${
                                                    isActive ? 'font-semibold' : ''
                                                  }`}
                                                  style={{
                                                    color: isActive ? colors.activeText : 'rgb(var(--g-200))',
                                                  }}
                                                >
                                                  {agent.label || agent.name}
                                                </span>

                                                <InfraIcon agent={agent} size={12} />

                                                {/* Cached indicator */}
                                                {agent._cached && (
                                                  <span
                                                    className="text-[10px] px-1 py-0.5 rounded bg-gray-500/30 text-gray-400 flex-shrink-0"
                                                    title={t('Loaded from cache (host unreachable)')}
                                                  >
                                                    {t('cached')}
                                                  </span>
                                                )}

                                                {agent.hostOldVersion && (
                                                  <span
                                                    className="text-[10px] px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 flex-shrink-0"
                                                    title={t('Its host runs an older version (v{hostOldVersion}): status unknown until it is updated', { hostOldVersion: agent.hostOldVersion })}
                                                  >
                                                    {t('old version')}
                                                  </span>
                                                )}

                                                {/* Orphan indicator */}
                                                {agent.isOrphan && (
                                                  <span
                                                    className="text-[10px] px-1 py-0.5 rounded bg-yellow-500/20 text-yellow-400 flex-shrink-0"
                                                    title={t('Auto-registered from orphan session')}
                                                  >
                                                    {t('NEW')}
                                                  </span>
                                                )}

                                                {/* Unread message indicator */}
                                                {unreadCounts[agent.id] && unreadCounts[agent.id] > 0 && (
                                                  <div className="flex items-center gap-1 flex-shrink-0">
                                                    <Mail className="w-3 h-3 text-blue-400" />
                                                    <span className="text-xs font-bold text-white bg-blue-500 px-1.5 py-0.5 rounded-full">
                                                      {unreadCounts[agent.id]}
                                                    </span>
                                                  </div>
                                                )}

                                                {/* Open cards on the agent's board; red when one waits on you */}
                                                {taskCounts[agent.id]?.open > 0 && (
                                                  <span
                                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full flex-shrink-0 ${
                                                      taskCounts[agent.id].waitingOnOperator > 0 ? 'bg-red-500/80 text-white' : 'bg-gray-700 text-gray-300'
                                                    }`}
                                                    title={taskCounts[agent.id].waitingOnOperator > 0 ? t('{open} open on its board, {waiting} waiting on you', { open: taskCounts[agent.id].open, waiting: taskCounts[agent.id].waitingOnOperator }) : t('{open} open on its board', { open: taskCounts[agent.id].open })}
                                                    data-testid="board-count"
                                                  >
                                                    {taskCounts[agent.id].open}
                                                  </span>
                                                )}

                                                <CredentialAlarm check={agent.credentialCheck} />
                                                <SharedFolderAlarm shared={agent.sharedFolder} />
                                                <McpAlarm state={agent.mcpState} />
                                                <ActiveDeviceChip device={agent.activeDevice} compact />
                                                <UsageLimitBadge snapshot={snapshotOf(agent)} />

                                                {/* Status indicator */}
                                                <AgentStatusIndicator
                                                  isOnline={isOnline}
                                                  isHibernated={isHibernated}
                                                  presence={presenceOf(agent)}
                                                  reason={blockedOf(agent)}
                                                />
                                              </div>

                                              {/* Why it needs you, when no hook says so (a blocked startup, a crash loop) */}
                                              {blockedOf(agent) && (
                                                <div className="mt-0.5 text-[10px] text-orange-400 truncate" title={blockedOf(agent)}>
                                                  {blockedOf(agent)}
                                                </div>
                                              )}

                                              {/* Stuck for too long (F013): its host told a person */}
                                              {(() => {
                                                const stall = stallOf(agent)
                                                if (!stall) return null
                                                const n = Math.max(1, Math.floor((Date.now() - Date.parse(stall.since)) / 60_000))
                                                return (
                                                  <div className="mt-0.5 text-[10px] text-red-400 truncate">
                                                    {stall.kind === 'needs-you' ? t('Waiting for you for {n} min', { n }) : t('No progress for {n} min', { n })}
                                                  </div>
                                                )
                                              })()}

                                              {/* Second row: Agent name (when label is shown) */}
                                              {((agent.label && agent.name) || agentRoleLine(agent.tags)) && (
                                                <div className="flex items-center gap-1 mt-0.5">
                                                  <span
                                                    className="text-[10px] text-gray-500 truncate"
                                                    title={[agent.label && agent.name, agentRoleLine(agent.tags)].filter(Boolean).join(' · ')}
                                                  >
                                                    {[agent.label && agent.name, agentRoleLine(agent.tags)].filter(Boolean).join(' · ')}
                                                  </span>
                                                </div>
                                              )}

                                              {/* Third row: Remote host indicator */}
                                              {agent.hostId && agent.hostId !== 'local' && (
                                                <div className="flex items-center gap-1 mt-0.5">
                                                  <span
                                                    className="text-[10px] text-purple-400 truncate"
                                                    title={t('Running on {hostName}', { hostName: agent.hostName || agent.hostId })}
                                                  >
                                                    @{agent.hostName || agent.hostId}
                                                  </span>
                                                </div>
                                              )}
                                            </div>
                                          </div>

                                          {/* Action buttons - show on hover. They float over the right end of the row: in the
                                              flow they took the space the name needs, and a sleeping agent (the most buttons)
                                              lost its name entirely while the pointer was on it. */}
                                          <div
                                            data-testid="agent-row-actions"
                                            className="absolute right-1 top-1/2 -translate-y-1/2 hidden group-hover/agent:flex items-center gap-1 pl-6 pr-1 py-1 rounded-r-lg bg-gradient-to-l from-sidebar-hover from-75% to-transparent"
                                          >
                                            {/* Favorite toggle */}
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                toggleFavorite(agent.id)
                                              }}
                                              className={`p-1 rounded transition-all duration-200 ${
                                                favoriteIds.has(agent.id)
                                                  ? 'text-yellow-400 hover:bg-yellow-500/20'
                                                  : 'text-gray-400 hover:bg-yellow-500/20 hover:text-yellow-400'
                                              }`}
                                              title={favoriteIds.has(agent.id) ? t('Remove from favorites') : t('Add to favorites')}
                                            >
                                              <Star className={`w-3 h-3 ${favoriteIds.has(agent.id) ? 'fill-yellow-400' : ''}`} />
                                            </button>
                                            {/* Hibernate button - show when agent is online */}
                                            {isOnline && (
                                              <button
                                                onClick={(e) => handleHibernate(agent, e)}
                                                disabled={hibernatingAgents.has(agent.id)}
                                                className="p-1 rounded hover:bg-yellow-500/20 text-gray-400 hover:text-yellow-400 transition-all duration-200 disabled:opacity-50"
                                                title={t('Hibernate agent (stop session)')}
                                              >
                                                {hibernatingAgents.has(agent.id) ? (
                                                  <RefreshCw className="w-3 h-3 animate-spin" />
                                                ) : (
                                                  <Moon className="w-3 h-3" />
                                                )}
                                              </button>
                                            )}
                                            {/* Wake button - show when agent is hibernated */}
                                            {isHibernated && (
                                              <button
                                                onClick={(e) => handleWake(agent, e)}
                                                disabled={wakingAgents.has(agent.id)}
                                                className="p-1 rounded hover:bg-green-500/20 text-gray-400 hover:text-green-400 transition-all duration-200 disabled:opacity-50"
                                                title={t('Wake agent (Shift-click to choose how)')}
                                              >
                                                {wakingAgents.has(agent.id) ? (
                                                  <RefreshCw className="w-3 h-3 animate-spin" />
                                                ) : (
                                                  <Power className="w-3 h-3" />
                                                )}
                                              </button>
                                            )}
                                            {/* Wake with...: choose the tool and how freely, instead of waking with what the agent has */}
                                            {isHibernated && canWakeInOneClick(agent) && (
                                              <button
                                                onClick={(e) => { e.stopPropagation(); setWakeDialogAgent(agent) }}
                                                disabled={wakingAgents.has(agent.id)}
                                                className="p-1 rounded hover:bg-green-500/20 text-gray-400 hover:text-green-400 transition-all duration-200 disabled:opacity-50"
                                                title={t('Wake with… (choose the tool and how freely it acts)')}
                                                aria-label={t('Wake with…')}
                                                data-testid="wake-with"
                                              >
                                                <SlidersHorizontal className="w-3 h-3" />
                                              </button>
                                            )}
                                            <a
                                              href={`/companion?agent=${encodeURIComponent(agent.id)}`}
                                              onClick={(e) => e.stopPropagation()}
                                              className="p-1 rounded hover:bg-pink-500/20 text-gray-400 hover:text-pink-400 transition-all duration-200"
                                              title={t('Companion View')}
                                            >
                                              <User className="w-3 h-3" />
                                            </a>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                onShowAgentProfile(agent)
                                              }}
                                              className="p-1 rounded hover:bg-gray-700/50 text-gray-400 hover:text-blue-400 transition-all duration-200"
                                              title={t('View agent profile')}
                                            >
                                              <Edit2 className="w-3 h-3" />
                                            </button>
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation()
                                                if (onShowAgentProfileDangerZone) {
                                                  onShowAgentProfileDangerZone(agent)
                                                }
                                              }}
                                              className="p-1 rounded hover:bg-red-500/20 text-gray-400 hover:text-red-400 transition-all duration-200"
                                              title={t('Delete agent')}
                                            >
                                              <Trash2 className="w-3 h-3" />
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    </li>
                                  )
                                })}
                              </ul>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* Divider */}
                  <div className="my-2 mx-4 border-t border-gray-800/50" />
                </div>
              )
            })}
          </div>
        )}
      </div>
      )}

      {/* Footer - Collapsible */}
      <div className="flex-shrink-0 border-t border-sidebar-border">
        {/* Footer Header */}
        <div className="flex items-center justify-between px-4 py-2">
          <button
            onClick={() => setFooterExpanded(!footerExpanded)}
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-300 transition-all"
          >
            <ChevronRight
              className={`w-4 h-4 transition-transform ${footerExpanded ? 'rotate-90' : ''}`}
            />
            <span className="font-medium">{t('System')}</span>
          </button>

          {/* Icons shown in header when collapsed */}
          {!footerExpanded && (
            <div className="flex items-center gap-2">
              <div
                className="p-1.5 rounded-md hover:bg-gray-700 transition-all cursor-pointer"
                title={t('Subconscious Status')}
              >
                <Brain className="w-4 h-4 text-purple-400" />
              </div>
              <Link
                href="/settings"
                className="p-1.5 rounded-md hover:bg-gray-700 transition-all"
                title={t('Settings')}
              >
                <Settings className="w-4 h-4 text-gray-400 hover:text-gray-300" />
              </Link>
            </div>
          )}
        </div>

        {/* Expanded content */}
        {footerExpanded && (
          <div className="px-3 pb-3 space-y-1">
            <SubconsciousStatus refreshTrigger={subconsciousRefreshTrigger} />

            <Link
              href="/settings"
              className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-sidebar-hover transition-all duration-200 group"
            >
              <div className="flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center bg-gray-800 border border-gray-700 group-hover:bg-gray-700 group-hover:border-gray-600 transition-all duration-200">
                <Settings className="w-4 h-4 text-gray-400 group-hover:text-gray-300" />
              </div>
              <span className="text-sm font-medium text-gray-300 group-hover:text-gray-100 transition-colors">
                {t('Settings')}
              </span>
            </Link>
          </div>
        )}
      </div>

      {/* Creation Wizard */}
      {showWizardModal && (
        <AgentCreationWizard
          onClose={() => setShowWizardModal(false)}
          onComplete={handleCreateComplete}
        />
      )}

      {/* Wake Agent Dialog */}
      <WakeAgentDialog
        isOpen={wakeDialogAgent !== null}
        onClose={() => setWakeDialogAgent(null)}
        onConfirm={handleWakeConfirm}
        agentName={wakeDialogAgent?.name || wakeDialogAgent?.id || ''}
        agentAlias={wakeDialogAgent?.alias}
        defaultPermissionMode={(wakeDialogAgent as any)?.permissionMode}
        defaultProgram={(wakeDialogAgent as any)?.program}
        defaultLaunchOptions={rememberedLaunchOptions(wakeDialogAgent as any)}
        hostUrl={(wakeDialogAgent as any)?.hostUrl}
        agent={wakeDialogAgent}
      />
    </div>
  )
}

function AgentStatusIndicator({
  isOnline,
  isHibernated,
  presence,
  reason,
}: {
  isOnline: boolean
  isHibernated?: boolean
  /** From the shared status store (hooks/useSessionActivity.ts presenceOf) */
  presence: AgentPresence
  /** Why it needs you when no hook says so (blockedOf) */
  reason?: string
}) {
  const t = useT()
  if (!isOnline && isHibernated) {
    return (
      <div className="flex items-center gap-1.5 flex-shrink-0" title={t('Hibernated: no session running. Click to wake')}>
        <Power className="w-3.5 h-3.5 text-gray-500" />
        <span className="text-xs text-gray-500 hidden lg:inline">{t('Hibernated')}</span>
      </div>
    )
  }
  const style = PRESENCE_STYLE[presence]
  return (
    <div className="flex items-center gap-1.5 flex-shrink-0" title={reason ? `${t(style.label)}: ${reason}` : t(style.title)}>
      <div className={`w-2 h-2 rounded-full ${style.dot}`} />
      <span className={`text-xs hidden lg:inline ${style.text}`}>{t(style.label)}</span>
    </div>
  )
}


