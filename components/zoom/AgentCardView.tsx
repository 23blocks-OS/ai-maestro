'use client'

import { useState, useEffect, useRef } from 'react'
import dynamic from 'next/dynamic'
import {
  Terminal,
  MessageSquare,
  Mail,
  User,
  Brain,
  Moon,
  Power,
  Loader2
} from 'lucide-react'
import type { AgentView as Agent } from '@/types/agent'
import type { Session } from '@/types/session'
import { readViewChoice } from '@/components/ChatTerminalSwitch'
import { useT } from '@/lib/i18n'

// Dynamic imports for heavy components
const ChatView = dynamic(() => import('@/components/ChatView'), { ssr: false })

const TerminalView = dynamic(
  () => import('@/components/TerminalView'),
  {
    ssr: false,
    loading: () => (
      <div className="absolute inset-0 flex items-center justify-center bg-gray-900">
        <Loader2 className="w-6 h-6 text-violet-500 animate-spin" />
      </div>
    )
  }
)

const MessageCenter = dynamic(
  () => import('@/components/MessageCenter'),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-violet-500 animate-spin" />
      </div>
    )
  }
)

const MemoryViewer = dynamic(
  () => import('@/components/MemoryViewer'),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-violet-500 animate-spin" />
      </div>
    )
  }
)

const AgentProfileTab = dynamic(
  () => import('@/components/zoom/AgentProfileTab'),
  {
    ssr: false,
    loading: () => (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-violet-500 animate-spin" />
      </div>
    )
  }
)

type TabType = 'chat' | 'terminal' | 'messages' | 'profile' | 'memory'

interface AgentCardViewProps {
  agent: Agent
  session: Session
  isHibernated: boolean
  allAgents: Agent[]
  onWake: (e: React.MouseEvent) => Promise<void>
  isWaking: boolean
  unreadCount?: number
  onClose?: () => void
}

export default function AgentCardView({
  agent,
  session,
  isHibernated,
  allAgents,
  onWake,
  isWaking,
  unreadCount = 0,
  onClose
}: AgentCardViewProps) {
  const t = useT()
  // Chat first, as on the dashboard (F111); the last choice of chat or terminal is kept for this view
  const [activeTab, setActiveTabState] = useState<TabType>('chat')
  useEffect(() => { setActiveTabState(readViewChoice('zoom', 'chat')) }, [])
  const setActiveTab = (t: TabType) => {
    setActiveTabState(t)
    if (t === 'chat' || t === 'terminal') { try { localStorage.setItem('aimaestro-view-zoom', t) } catch { /* no storage */ } }
    if (t === 'terminal') setTimeout(() => window.dispatchEvent(new Event('resize')), 50)
  }
  const [containerReady, setContainerReady] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  // Wait for container to have valid dimensions before rendering terminal
  useEffect(() => {
    let timeoutId: NodeJS.Timeout
    let observerDisconnected = false

    const checkDimensions = () => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          setContainerReady(true)
          return true
        }
      }
      return false
    }

    // Use ResizeObserver for reliable dimension detection
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      const observer = new ResizeObserver((entries) => {
        if (observerDisconnected) return
        for (const entry of entries) {
          if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
            setContainerReady(true)
            observer.disconnect()
            observerDisconnected = true
            break
          }
        }
      })
      observer.observe(containerRef.current)

      // Fallback: check after modal animation (300ms) + small buffer
      timeoutId = setTimeout(() => {
        if (!observerDisconnected && checkDimensions()) {
          observer.disconnect()
          observerDisconnected = true
        }
      }, 400)

      return () => {
        observer.disconnect()
        observerDisconnected = true
        clearTimeout(timeoutId)
      }
    } else {
      // Fallback for older browsers
      timeoutId = setTimeout(() => {
        checkDimensions()
      }, 400)
      return () => clearTimeout(timeoutId)
    }
  }, [])

  const tabs: { id: TabType; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'chat', label: t('Chat'), icon: <MessageSquare className="w-4 h-4" /> },
    { id: 'terminal', label: t('Terminal'), icon: <Terminal className="w-4 h-4" /> },
    { id: 'messages', label: t('Messages'), icon: <Mail className="w-4 h-4" />, badge: unreadCount },
    { id: 'profile', label: t('Profile'), icon: <User className="w-4 h-4" /> },
    { id: 'memory', label: t('Memory'), icon: <Brain className="w-4 h-4" /> },
  ]

  const displayName = agent.label || agent.name || t('Unnamed Agent')

  // Hibernated state view
  if (isHibernated) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-yellow-900/30 flex items-center justify-center">
            <Moon className="w-8 h-8 text-yellow-500" />
          </div>
          <p className="text-lg mb-2 text-gray-300">{displayName}</p>
          <p className="text-sm mb-4 text-gray-500">{t('This agent is hibernating')}</p>
          <button
            onClick={onWake}
            disabled={isWaking}
            className="px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 mx-auto"
          >
            {isWaking ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {t('Waking...')}
              </>
            ) : (
              <>
                <Power className="w-4 h-4" />
                {t('Wake Agent')}
              </>
            )}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 flex flex-col">
      {/* Tab Navigation */}
      <div className="flex border-b border-gray-700 flex-shrink-0 bg-gray-800/50">
        {tabs.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`relative flex items-center gap-2 px-4 py-3 text-sm font-medium transition-all ${
              activeTab === tab.id
                ? 'text-violet-400 border-b-2 border-violet-400 bg-gray-900/50'
                : 'text-gray-400 hover:text-gray-200 hover:bg-gray-800/50'
            }`}
          >
            {tab.icon}
            {tab.label}
            {tab.badge !== undefined && tab.badge > 0 && (
              <span className="ml-1.5 bg-blue-500/90 text-white text-[10px] font-semibold rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1.5">
                {tab.badge > 99 ? '99+' : tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Tab Content - Use relative positioning with absolute children */}
      <div ref={containerRef} className="flex-1 min-h-0 relative overflow-hidden" style={{ position: 'relative' }}>
        {/* Chat Tab: the same chat as the dashboard; its socket is open only while shown */}
        <div
          className="absolute inset-0 flex flex-col"
          style={{
            visibility: activeTab === 'chat' ? 'visible' : 'hidden',
            pointerEvents: activeTab === 'chat' ? 'auto' : 'none',
            zIndex: activeTab === 'chat' ? 10 : 0
          }}
        >
          <ChatView agent={agent} isActive={activeTab === 'chat'} />
        </div>

        {/* Terminal Tab - Only render when container has valid dimensions */}
        {/* CRITICAL: Use flex flex-col because TerminalView's root uses flex-1 */}
        <div
          className="absolute inset-0 flex flex-col"
          style={{
            visibility: activeTab === 'terminal' ? 'visible' : 'hidden',
            pointerEvents: activeTab === 'terminal' ? 'auto' : 'none',
            zIndex: activeTab === 'terminal' ? 10 : 0
          }}
        >
          {containerReady ? (
            <TerminalView
              session={session}
              agent={agent}
              isVisible={activeTab === 'terminal'}
              hideFooter={true}
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center bg-gray-900">
              <div className="text-center">
                <Loader2 className="w-8 h-8 text-violet-500 animate-spin mx-auto mb-2" />
                <p className="text-sm text-gray-400">{t('Preparing terminal...')}</p>
              </div>
            </div>
          )}
        </div>

        {/* Messages Tab */}
        <div
          className="absolute inset-0 overflow-auto"
          style={{
            visibility: activeTab === 'messages' ? 'visible' : 'hidden',
            pointerEvents: activeTab === 'messages' ? 'auto' : 'none',
            zIndex: activeTab === 'messages' ? 10 : 0
          }}
        >
          <MessageCenter
            sessionName={session.id}
            agentId={agent.id}
            allAgents={allAgents.map(a => ({
              id: a.id,
              name: a.name || a.id,
              alias: a.label || a.name || a.id,
              tmuxSessionName: a.session?.tmuxSessionName,
              hostId: a.hostId
            }))}
            hostUrl={agent.hostUrl}
            isActive={activeTab === 'messages'}
          />
        </div>

        {/* Profile Tab */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            visibility: activeTab === 'profile' ? 'visible' : 'hidden',
            pointerEvents: activeTab === 'profile' ? 'auto' : 'none',
            zIndex: activeTab === 'profile' ? 10 : 0
          }}
        >
          <AgentProfileTab
            agent={agent}
            hostUrl={agent.hostUrl}
            onClose={onClose}
          />
        </div>

        {/* Memory Tab */}
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            visibility: activeTab === 'memory' ? 'visible' : 'hidden',
            pointerEvents: activeTab === 'memory' ? 'auto' : 'none',
            zIndex: activeTab === 'memory' ? 10 : 0
          }}
        >
          <MemoryViewer
            agentId={agent.id}
            hostUrl={agent.hostUrl}
            isActive={activeTab === 'memory'}
          />
        </div>
      </div>
    </div>
  )
}
