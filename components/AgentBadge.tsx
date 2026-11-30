'use client'

import { useSessionActivity } from '@/hooks/useSessionActivity'
import { PRESENCE_STYLE, presenceFrom, type AgentPresence } from '@/lib/agent-presence'
import { getAgentBaseUrl } from '@/lib/agent-utils'
import LiveAvatar from './LiveAvatar'
import React from 'react'
import {
  MoreVertical,
  Terminal,
  Trash2,
  Edit3,
  MessageSquare,
  Moon,
  Power,
  Copy,
  Mail,
  Star,
} from 'lucide-react'
import { computeHash, getAvatarUrl } from '@/lib/hash-utils'
import { Agent, AgentSession } from '@/types/agent'
import InfraIcon from './InfraIcon'
import CredentialAlarm from './CredentialAlarm'
import SharedFolderAlarm from './SharedFolderAlarm'
import UsageLimitBadge from './UsageLimitBadge'
import { SessionActivityStatus } from '@/hooks/useSessionActivity'

interface AgentBadgeProps {
  agent: Agent
  isSelected: boolean
  activityStatus?: SessionActivityStatus
  unreadCount?: number
  onSelect: (agent: Agent) => void
  onRename?: (agent: Agent) => void
  onDelete?: (agent: Agent) => void
  onHibernate?: (agent: Agent) => void
  onWake?: (agent: Agent) => void
  onOpenTerminal?: (agent: Agent) => void
  onSendMessage?: (agent: Agent) => void
  onCopyId?: (agent: Agent) => void
  isFavorite?: boolean
  onToggleFavorite?: (agent: Agent) => void
  showActions?: boolean
}

// Generate a consistent color from a string (for avatar ring/fallback)
function stringToRingColor(str: string): string {
  const colors = [
    'ring-blue-500',
    'ring-emerald-500',
    'ring-violet-500',
    'ring-amber-500',
    'ring-rose-500',
    'ring-cyan-500',
    'ring-indigo-500',
    'ring-teal-500',
    'ring-orange-500',
    'ring-pink-500',
  ]

  const hash = computeHash(str)

  return colors[Math.abs(hash) % colors.length]
}

// Check if string is an emoji (not a URL or other text)
// Note: \p{Emoji} matches digits, so we need a stricter check
function isEmoji(str: string): boolean {
  // Emojis are short (1-8 chars with modifiers) and don't start with http or /
  if (!str || str.length > 8 || str.startsWith('http') || str.startsWith('/')) return false
  // Match actual emoji presentations, not just emoji components like digits
  return /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u.test(str)
}

// Get status info from agent state
function getStatusInfo(
  session: AgentSession | undefined,
  isHibernated: boolean,
  activityStatus?: SessionActivityStatus,
  standaloneOnline?: boolean,
  /** From the shared status store; wins over the bare activity word */
  presenceOverride?: AgentPresence
): { color: string; bgColor: string; label: string; pulse?: boolean } {
  const isOnline = session?.status === 'online' || standaloneOnline

  // One rule for every view (lib/agent-presence.ts). Hibernated is grey: yellow
  // now means "ready", and a hibernated agent is not.
  if (isOnline) {
    const presence = presenceOverride ?? presenceFrom({ online: true, activity: activityStatus })
    const s = PRESENCE_STYLE[presence]
    // Literal class names: Tailwind only compiles classes it can see in source
    const [color, bgColor] = presence === 'working' ? ['bg-emerald-500', 'bg-emerald-500/20']
      : presence === 'needs-you' ? ['bg-orange-500', 'bg-orange-500/20']
      : ['bg-yellow-400', 'bg-yellow-400/20']
    return { color, bgColor, label: s.label, pulse: presence !== 'ready' }
  }

  if (isHibernated) {
    return { color: 'bg-gray-500', bgColor: 'bg-gray-500/20', label: 'Hibernated' }
  }

  return { color: 'bg-slate-500', bgColor: 'bg-slate-500/20', label: 'Offline' }
}

export default function AgentBadge({
  agent,
  isSelected,
  activityStatus,
  unreadCount,
  onSelect,
  onRename,
  onDelete,
  onHibernate,
  onWake,
  onOpenTerminal,
  onSendMessage,
  onCopyId,
  isFavorite,
  onToggleFavorite,
  showActions = true,
}: AgentBadgeProps) {
  const [showMenu, setShowMenu] = React.useState(false)
  const menuRef = React.useRef<HTMLDivElement>(null)

  // Get the primary session — check runtime session status (covers standalone agents)
  const session = agent.sessions?.[0]
  const isOnline = session?.status === 'online' || agent.session?.status === 'online'
  const isHibernated = !isOnline && agent.sessions && agent.sessions.length > 0

  const { presenceOf, blockedOf, snapshotOf } = useSessionActivity()
  const blockedReason = blockedOf(agent)
  const statusInfo = getStatusInfo(session, isHibernated, activityStatus, agent.session?.status === 'online', presenceOf(agent, { online: true }))
  const ringColor = stringToRingColor(agent.name)

  // Avatar priority: stored URL > stored emoji > computed from ID
  const hasEmojiAvatar = agent.avatar ? isEmoji(agent.avatar) : false
  const hasStoredAvatarUrl = agent.avatar && !hasEmojiAvatar && (agent.avatar.startsWith('http') || agent.avatar.startsWith('/'))
  const avatarUrl = hasStoredAvatarUrl ? agent.avatar : getAvatarUrl(agent.id)
  const [imageError, setImageError] = React.useState(false)

  // Close menu when clicking outside
  React.useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setShowMenu(false)
      }
    }

    if (showMenu) {
      document.addEventListener('mousedown', handleClickOutside)
      return () => document.removeEventListener('mousedown', handleClickOutside)
    }
  }, [showMenu])

  const handleMenuAction = (action: () => void) => {
    action()
    setShowMenu(false)
  }

  return (
    <div
      onClick={() => onSelect(agent)}
      className={`
        relative group cursor-pointer
        rounded-xl border-2 transition-all duration-200
        hover:shadow-lg hover:scale-[1.02]
        ${isSelected
          ? 'border-blue-500 bg-blue-500/10 shadow-md shadow-blue-500/20'
          : 'border-slate-700/50 bg-slate-800/50 hover:border-slate-600'
        }
      `}
    >
      {/* Status indicator - top right corner */}
      <div className="absolute top-2 right-2 flex items-center gap-1.5">
        {/* Unread messages counter */}
        {unreadCount && unreadCount > 0 && (
          <div className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-slate-600/50" title={`${unreadCount} unread message${unreadCount > 1 ? 's' : ''}`}>
            <Mail className="w-3 h-3 text-slate-200" />
            <span className="text-[10px] font-bold text-slate-200">{unreadCount}</span>
          </div>
        )}

        <CredentialAlarm check={agent.credentialCheck} />
        <SharedFolderAlarm shared={agent.sharedFolder} />
        <UsageLimitBadge snapshot={snapshotOf(agent)} />

        {/* Status indicator - dot for online/offline, Power icon for hibernated */}
        {isHibernated ? (
          <div className="flex items-center" title="Hibernated - Click to wake">
            <Power className="w-4 h-4 text-slate-500" />
          </div>
        ) : (
          <div className="relative flex items-center justify-center" title={blockedReason ? `${statusInfo.label}: ${blockedReason}` : statusInfo.label}>
            {statusInfo.pulse && (
              <span className={`absolute w-4 h-4 rounded-full ${statusInfo.color} animate-ping opacity-50`} />
            )}
            <span
              className={`relative w-3.5 h-3.5 rounded-full ${statusInfo.color} ring-2 ring-slate-800`}
              style={{
                boxShadow: statusInfo.pulse
                  ? `0 0 8px 2px ${statusInfo.color === 'bg-green-400' ? '#4ade80' : statusInfo.color === 'bg-amber-400' ? '#fbbf24' : '#64748b'}`
                  : 'none'
              }}
            />
          </div>
        )}
      </div>

      {/* Actions menu - top left */}
      {showActions && (
        <div className="absolute top-2 left-2 opacity-0 group-hover:opacity-100 transition-opacity" ref={menuRef}>
          <button
            onClick={(e) => {
              e.stopPropagation()
              setShowMenu(!showMenu)
            }}
            className="p-1 rounded-md bg-slate-700/50 hover:bg-slate-600 transition-colors"
          >
            <MoreVertical className="w-3.5 h-3.5 text-slate-400" />
          </button>

          {/* Dropdown menu */}
          {showMenu && (
            <div className="absolute left-0 top-full mt-1 w-40 py-1 bg-slate-800 border border-slate-700 rounded-lg shadow-xl z-50">
              {isOnline && onOpenTerminal && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onOpenTerminal(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                >
                  <Terminal className="w-3.5 h-3.5" />
                  Open Terminal
                </button>
              )}

              {onSendMessage && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onSendMessage(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Send Message
                </button>
              )}

              {onToggleFavorite && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onToggleFavorite(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                >
                  <Star className={`w-3.5 h-3.5 ${isFavorite ? 'fill-yellow-400 text-yellow-400' : ''}`} />
                  {isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
                </button>
              )}

              {onRename && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onRename(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  Rename
                </button>
              )}

              {isHibernated && onWake && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onWake(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-green-500/10 hover:text-green-400 flex items-center gap-2"
                >
                  <Power className="w-3.5 h-3.5" />
                  Wake with…
                </button>
              )}

              {isOnline && onHibernate && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onHibernate(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                >
                  <Moon className="w-3.5 h-3.5" />
                  Hibernate
                </button>
              )}

              {onCopyId && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    handleMenuAction(() => onCopyId(agent))
                  }}
                  className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700 flex items-center gap-2"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copy ID
                </button>
              )}

              {onDelete && (
                <>
                  <div className="my-1 border-t border-slate-700" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      handleMenuAction(() => onDelete(agent))
                    }}
                    className="w-full px-3 py-1.5 text-left text-sm text-red-400 hover:bg-red-500/10 flex items-center gap-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Badge content */}
      <div className="p-3 pt-10 flex flex-col items-center text-center">
        {/* Avatar - Photo or Emoji */}
        <div className="relative">
          <div
            className={`
              relative w-20 h-20 rounded-full overflow-hidden
              ring-4 ${ringColor} shadow-lg
              ${isHibernated ? 'opacity-50 grayscale' : ''}
            `}
          >
            {hasEmojiAvatar ? (
              <div className="w-full h-full bg-slate-700 flex items-center justify-center">
                <span className="text-4xl">{agent.avatar}</span>
              </div>
            ) : imageError ? (
              <div className="w-full h-full bg-gradient-to-br from-slate-600 to-slate-800 flex items-center justify-center">
                <span className="text-2xl font-bold text-white/70">
                  {(agent.label || agent.name || '??').slice(0, 2).toUpperCase()}
                </span>
              </div>
            ) : (
              // Alive: the agent's loop for its state, or a breathing still
              <LiveAvatar
                agentId={agent.id}
                avatar={avatarUrl}
                hostUrl={getAgentBaseUrl(agent)}
                of={agent}
                size={80}
                ring={false}
                alt={agent.label || agent.name}
                onImageError={() => setImageError(true)}
              />
            )}
          </div>
          {isFavorite && (
            <Star className="absolute -bottom-0.5 -left-0.5 w-4 h-4 fill-yellow-400 text-yellow-400 drop-shadow" />
          )}
        </div>

        {/* Alias - Prominent display */}
        {(agent.label || agent.alias) && (
          <h3 className={`
            mt-3 font-bold text-base leading-tight
            ${isHibernated ? 'text-slate-500' : 'text-slate-100'}
          `}>
            {agent.label || agent.alias}
          </h3>
        )}

        {/* Full name and host - Secondary info */}
        <div className={`${(agent.label || agent.alias) ? 'mt-1' : 'mt-3'} w-full`}>
          <p className={`
            text-[11px] leading-tight flex items-center gap-1
            ${isHibernated ? 'text-slate-600' : 'text-slate-400'}
          `}>
            {agent.name}
            <InfraIcon agent={agent} size={12} />
          </p>

          {agent.hostId && (
            <p className="text-[10px] text-slate-500 mt-0.5">
              @{agent.hostId}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
