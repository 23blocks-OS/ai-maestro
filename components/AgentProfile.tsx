'use client'

import LiveAvatar from '@/components/LiveAvatar'
import { getAgentBaseUrl } from '@/lib/agent-utils'
import AgentHomesSection from './AgentHomesSection'
import AgentCredentialSection from './AgentCredentialSection'
import ElevenLabsVoicePicker from './ElevenLabsVoicePicker'
import React, { useState, useEffect, useRef } from 'react'
import {
  X, User, Building2, Briefcase, Code2, Cpu, Tag,
  Activity, CheckCircle, Clock, Zap,
  DollarSign, Database, BookOpen, Link2, Edit2, Save,
  ChevronDown, ChevronRight, Plus, Trash2, TrendingUp, TrendingDown,
  Cloud, Monitor, Server, Play, Wifi, WifiOff, Folder, Download, Send,
  GitBranch, FolderGit2, RefreshCw, ExternalLink, AlertTriangle, AudioLines, Brain, MonitorSmartphone,
  FolderTree, Terminal
} from 'lucide-react'
import type { Agent, AgentDocumentation, AgentSessionStatus, AgentType, Repository } from '@/types/agent'
import { useAgentTypes } from '@/hooks/useAgentTypes'
import TransferAgentDialog from './TransferAgentDialog'
import ExportAgentDialog from './ExportAgentDialog'
import DeleteAgentDialog from './DeleteAgentDialog'
import MemoryViewer from './MemoryViewer'
import AgentCommitsSection from './AgentCommitsSection'
import SkillsSection from './SkillsSection'
import { AgentSkillEditor } from './marketplace'
import AvatarPicker from './AvatarPicker'
import EmailAddressesSection from './EmailAddressesSection'
import ExternalPullSection from './ExternalPullSection'
import { ManagerSection } from './ReportsTo'
import { useReportsTo } from '@/hooks/useReportsTo'
import { useExperiment } from '@/hooks/useExperiment'
import { useT } from '@/lib/i18n'
import { McpRestartNow } from './McpAlarm'
import type { AgentMcpState } from '@/types/agent'

interface AgentProfileProps {
  isOpen: boolean
  onClose: () => void
  agentId: string
  sessionStatus?: AgentSessionStatus  // Session status from unified API
  onStartSession?: () => void         // Callback to start a session for offline agents
  onDeleteAgent?: (agentId: string) => Promise<void>  // Callback to delete agent
  scrollToDangerZone?: boolean        // Whether to auto-scroll to danger zone
  hostUrl?: string                    // Base URL for remote hosts
}

export default function AgentProfile({ isOpen, onClose, agentId, sessionStatus, onStartSession, onDeleteAgent, scrollToDangerZone, hostUrl }: AgentProfileProps) {
  const t = useT()
  // Base URL for API calls - empty for local, full URL for remote hosts
  const baseUrl = hostUrl || ''
  const [agent, setAgent] = useState<Agent | null>(null)
  const { enabled: jarvisSupport } = useExperiment('jarvis-agents')
  // Who the agent reports to: saved on its own, like the World view, not with the Save button below
  const reportsTo = useReportsTo(agent, baseUrl, patch => setAgent(prev => (prev ? { ...prev, ...patch } : prev)))
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [hasChanges, setHasChanges] = useState(false)
  const [typeChanged, setTypeChanged] = useState(false)
  const agentTypes = useAgentTypes(baseUrl)
  const [editingField, setEditingField] = useState<string | null>(null)
  const [showTagDialog, setShowTagDialog] = useState(false)
  const [newTagValue, setNewTagValue] = useState('')
  const [showTransferDialog, setShowTransferDialog] = useState(false)
  const [showExportDialog, setShowExportDialog] = useState(false)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [showAvatarPicker, setShowAvatarPicker] = useState(false)
  const [usedAvatars, setUsedAvatars] = useState<string[]>([])
  // Its MCP line from the listing (computed there while it runs, not stored on the agent)
  const [mcpState, setMcpState] = useState<AgentMcpState | undefined>()

  // Repository state
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [detectingRepos, setDetectingRepos] = useState(false)
  const [reposLoaded, setReposLoaded] = useState(false)

  // Collapsible sections - skills and memory start collapsed for faster loading
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    identity: true,
    work: true,
    voice: false,
    deployment: true,
    email: false,
    repositories: false,
    memory: false,
    commits: false,
    installedSkills: false,
    skillSettings: false,
    metrics: true,
    documentation: false,
    customMetadata: false,
    dangerZone: false
  })

  // Ref for danger zone scrolling
  const dangerZoneRef = useRef<HTMLElement>(null)

  // Auto-scroll to danger zone when requested
  useEffect(() => {
    if (scrollToDangerZone && isOpen && !loading && dangerZoneRef.current) {
      // Expand the danger zone section
      setExpandedSections(prev => ({ ...prev, dangerZone: true }))
      // Scroll after a short delay to let the expansion happen
      setTimeout(() => {
        dangerZoneRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }, 100)
    }
  }, [scrollToDangerZone, isOpen, loading])

  // Fetch agent data
  useEffect(() => {
    if (!isOpen || !agentId) return

    // Reset lazy-load flags when agent changes
    setReposLoaded(false)
    setRepositories([])

    const fetchAgent = async () => {
      setLoading(true)
      try {
        const response = await fetch(`${baseUrl}/api/agents/${agentId}`)
        if (response.ok) {
          const data = await response.json()
          setAgent(data.agent)
        }
      } catch (error) {
        console.error('Failed to fetch agent:', error)
      } finally {
        setLoading(false)
      }
    }

    fetchAgent()
  }, [isOpen, agentId])

  // Fetch repositories lazily - only when section is expanded
  useEffect(() => {
    if (!isOpen || !agentId || !expandedSections.repositories || reposLoaded) return

    const fetchRepos = async () => {
      setLoadingRepos(true)
      try {
        const response = await fetch(`${baseUrl}/api/agents/${agentId}/repos`)
        if (response.ok) {
          const data = await response.json()
          setRepositories(data.repositories || [])
          setReposLoaded(true)
        }
      } catch (error) {
        console.error('Failed to fetch repos:', error)
      } finally {
        setLoadingRepos(false)
      }
    }

    fetchRepos()
  }, [isOpen, agentId, expandedSections.repositories, reposLoaded])

  // Fetch used avatars (all avatars from other agents on this host)
  useEffect(() => {
    if (!isOpen) return

    const fetchUsedAvatars = async () => {
      try {
        const response = await fetch(`${baseUrl}/api/agents`)
        if (response.ok) {
          const data = await response.json()
          setMcpState((data.agents || []).find((a: { id: string }) => a.id === agentId)?.mcpState)
          const avatars = (data.agents || [])
            .filter((a: Agent) => a.id !== agentId && a.avatar)
            .map((a: Agent) => a.avatar as string)
          setUsedAvatars(avatars)
        }
      } catch (error) {
        console.error('Failed to fetch used avatars:', error)
      }
    }

    fetchUsedAvatars()
  }, [isOpen, agentId, baseUrl])

  // Detect repositories from working directory
  const handleDetectRepos = async () => {
    setDetectingRepos(true)
    try {
      const response = await fetch(`${baseUrl}/api/agents/${agentId}/repos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ detectFromWorkingDir: true })
      })
      if (response.ok) {
        const data = await response.json()
        if (data.repositories) {
          setRepositories(data.repositories)
        }
      }
    } catch (error) {
      console.error('Failed to detect repos:', error)
    } finally {
      setDetectingRepos(false)
    }
  }

  const toggleSection = (section: string) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }))
  }

  const handleSave = async () => {
    if (!agent || !hasChanges) return

    setSaving(true)
    try {
      const response = await fetch(`${baseUrl}/api/agents/${agentId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: agent.name,
          label: agent.label,
          title: agent.title ?? null,
          avatar: agent.avatar,
          voice: agent.voice ?? null,
          // Only when changed: a custom type this host lacks would be refused, and the agent keeps it
          ...(typeChanged ? { type: agent.customType || agent.type || 'simple' } : {}),
          brain: agent.brain ?? null,
          owner: agent.owner,
          team: agent.team,
          model: agent.model,
          taskDescription: agent.taskDescription,
          programArgs: agent.programArgs,
          credential: agent.credential ?? null,
          tags: agent.tags,
          documentation: agent.documentation,
          metadata: agent.metadata,
          preferences: agent.preferences
        })
      })

      if (response.ok) {
        setHasChanges(false)
        setTypeChanged(false)
        setTimeout(() => setSaving(false), 500)
      }
    } catch (error) {
      console.error('Failed to save agent:', error)
      setSaving(false)
    }
  }

  const updateField = (field: string, value: any) => {
    if (!agent) return
    setAgent({ ...agent, [field]: value })
    setHasChanges(true)
  }

  const updateDocField = (field: keyof AgentDocumentation, value: string) => {
    if (!agent) return
    setAgent({
      ...agent,
      documentation: {
        ...agent.documentation,
        [field]: value
      }
    })
    setHasChanges(true)
  }

  const addTag = (tag: string) => {
    if (!agent || !tag.trim()) return
    const normalizedTag = tag.trim().toLowerCase()
    if (!agent.tags?.includes(normalizedTag)) {
      updateField('tags', [...(agent.tags || []), normalizedTag])
    }
  }

  const handleAddTagSubmit = () => {
    if (newTagValue.trim()) {
      addTag(newTagValue)
      setNewTagValue('')
      setShowTagDialog(false)
    }
  }

  const removeTag = (tag: string) => {
    if (!agent) return
    updateField('tags', agent.tags?.filter(t => t !== tag) || [])
  }

  if (!isOpen) return null

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 md:hidden"
        onClick={onClose}
      />

      {/* Panel */}
      <div
        className={`fixed inset-y-0 right-0 w-full md:w-[480px] bg-gray-900 border-l border-gray-800 shadow-2xl z-50 overflow-y-auto transform transition-transform duration-300 ease-in-out ${
          isOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {loading ? (
          <div className="flex flex-col items-center justify-center h-full gap-4">
            <div className="w-10 h-10 border-4 border-blue-500/30 border-t-blue-500 rounded-full animate-spin" />
            <div className="text-gray-400">{t('Loading agent profile...')}</div>
          </div>
        ) : !agent ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-gray-400">{t('Agent not found')}</div>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="sticky top-0 z-10 bg-gray-900 border-b border-gray-800 px-6 py-4 flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-100">{t('Agent Profile')}</h2>
              <div className="flex items-center gap-2">
                {/* Export Button */}
                <button
                  onClick={() => setShowExportDialog(true)}
                  className="p-2 rounded-lg hover:bg-gray-800 transition-all text-gray-400 hover:text-gray-200"
                  title={t('Export Agent')}
                >
                  <Download className="w-5 h-5" />
                </button>
                {/* Transfer Button */}
                <button
                  onClick={() => setShowTransferDialog(true)}
                  className="p-2 rounded-lg hover:bg-gray-800 transition-all text-gray-400 hover:text-blue-400"
                  title={t('Transfer to Another Host')}
                >
                  <Send className="w-5 h-5" />
                </button>
                {/* Divider */}
                <div className="w-px h-6 bg-gray-700 mx-1" />
                {/* Save Button */}
                <button
                  onClick={handleSave}
                  disabled={!hasChanges || saving}
                  className={`px-4 py-2 rounded-lg font-medium text-sm transition-all ${
                    hasChanges
                      ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-lg hover:shadow-blue-500/25'
                      : 'bg-gray-700 text-gray-400 cursor-not-allowed'
                  }`}
                >
                  {saving ? (
                    <span className="flex items-center gap-2">
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      {t('Saving')}
                    </span>
                  ) : hasChanges ? (
                    <span className="flex items-center gap-2">
                      <Save className="w-4 h-4" />
                      {t('Save')}
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <CheckCircle className="w-4 h-4" />
                      {t('Saved')}
                    </span>
                  )}
                </button>
                <button
                  onClick={onClose}
                  className="p-2 rounded-lg hover:bg-gray-800 transition-all text-gray-400 hover:text-gray-200"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Content */}
            <div className="p-6 space-y-8">
              {/* Session Status Section - Shows at top for quick access */}
              {sessionStatus && (
                <div className={`rounded-xl p-4 border ${
                  sessionStatus.status === 'online'
                    ? 'bg-green-500/10 border-green-500/30'
                    : 'bg-gray-800 border-gray-700'
                }`}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      {sessionStatus.status === 'online' ? (
                        <>
                          <div className="w-10 h-10 rounded-lg bg-green-500/20 flex items-center justify-center">
                            <Wifi className="w-5 h-5 text-green-400" />
                          </div>
                          <div>
                            <div className="text-sm font-semibold text-green-300">{t('Online')}</div>
                            <div className="text-xs text-gray-400">
                              {t('Session: {tmuxSessionName}', { tmuxSessionName: sessionStatus.tmuxSessionName })}
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="w-10 h-10 rounded-lg bg-gray-700 flex items-center justify-center">
                            <WifiOff className="w-5 h-5 text-gray-400" />
                          </div>
                          <div>
                            <div className="text-sm font-semibold text-gray-300">{t('Offline')}</div>
                            <div className="text-xs text-gray-500">
                              {t('No active session')}
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Start Session Button - Only show when offline */}
                    {sessionStatus.status === 'offline' && onStartSession && (
                      <button
                        onClick={onStartSession}
                        className="flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg font-medium text-sm transition-all shadow-lg hover:shadow-green-500/25"
                      >
                        <Play className="w-4 h-4" />
                        {t('Start Session')}
                      </button>
                    )}
                  </div>

                  {/* Session details when online */}
                  {sessionStatus.status === 'online' && sessionStatus.workingDirectory && (
                    <div className="mt-3 pt-3 border-t border-green-500/20">
                      <div className="flex items-center gap-2 text-xs text-gray-400">
                        <Folder className="w-3 h-3" />
                        <span className="font-mono truncate">{sessionStatus.workingDirectory}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Identity Section */}
              <section>
                <button
                  onClick={() => toggleSection('identity')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.identity ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  {t('Identity')}
                </button>

                {expandedSections.identity && (
                  <div className="space-y-4">
                    {/* Avatar and basic info */}
                    <div className="flex gap-6">
                      <button
                        onClick={() => setShowAvatarPicker(true)}
                        className="w-24 h-24 rounded-xl border-2 border-gray-700 overflow-hidden hover:border-blue-500 hover:scale-105 transition-all flex-shrink-0 bg-gray-800 flex items-center justify-center text-4xl cursor-pointer group relative"
                        title={t('Click to change avatar')}
                      >
                        {agent.avatar ? (
                          <LiveAvatar agentId={agent.id} avatar={agent.avatar} hostUrl={getAgentBaseUrl(agent)} of={agent} fill rounded={false} ring={false} alt={agent.label || agent.name || t('Agent')} />
                        ) : (
                          '🤖'
                        )}
                        <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                          <Edit2 className="w-6 h-6 text-white" />
                        </div>
                      </button>
                      <div className="flex-1 space-y-3">
                        {/* Agent Name - Primary identifier */}
                        <div>
                          <EditableField
                            label={t('Agent Name')}
                            value={agent.name || ''}
                            onChange={(value) => updateField('name', value)}
                            icon={<User className="w-4 h-4" />}
                          />
                          <p className="text-xs text-gray-500 mt-1">
                            {t('Used for tmux session. Changing this will require restarting the agent.')}
                          </p>
                        </div>
                        {/* Display Label - Optional override */}
                        <div>
                          <EditableField
                            label={t('Display Label')}
                            value={agent.label || ''}
                            onChange={(value) => updateField('label', value)}
                            icon={<Tag className="w-4 h-4" />}
                            placeholder={agent.name || t('Same as agent name')}
                          />
                          <p className="text-xs text-gray-500 mt-1">
                            {t('Optional friendly name shown in the sidebar instead of agent name.')}
                          </p>
                        </div>
                      </div>
                    </div>
                    {/* Title: shown after the name, also in notifications on the phone */}
                    <div>
                      <EditableField
                        label={t('Title')}
                        value={agent.title || ''}
                        onChange={(value) => updateField('title', value)}
                        icon={<Briefcase className="w-4 h-4" />}
                        placeholder={t('What this agent is, e.g. AI Maestro product owner')}
                      />
                      <p className="text-xs text-gray-500 mt-1">
                        {t('Shown after the name: notifications on the phone read "{label} ({title}) needs you".', { label: agent.label || agent.name, title: agent.title || t('title') })}
                      </p>
                    </div>
                    {/* Owner and Team */}
                    <div className="grid grid-cols-2 gap-4">
                      <EditableField
                        label={t('Owner')}
                        value={agent.owner || ''}
                        onChange={(value) => updateField('owner', value)}
                        icon={<User className="w-4 h-4" />}
                        placeholder={t('Owner name')}
                      />
                      <EditableField
                        label={t('Team')}
                        value={agent.team || ''}
                        onChange={(value) => updateField('team', value)}
                        icon={<Building2 className="w-4 h-4" />}
                        placeholder={t('Team name')}
                      />
                    </div>
                    {/* The agent's type: what it is made of. simple or Lola, one session; Jarvis, the session plus brain parts (lib/agent-brain.mjs) */}
                    {(jarvisSupport || (agent.type && agent.type !== 'simple')) && (<>
                    <div className="grid grid-cols-2 gap-4" data-testid="agent-type">
                      <label className="block text-xs text-gray-400">
                        {t('Type')}
                        <select
                          value={agent.customType || agent.type || 'simple'}
                          onChange={(e) => {
                            const picked = agentTypes.find(t => t.name === e.target.value)
                            if (!picked) return
                            setAgent({ ...agent, type: picked.base as AgentType, customType: picked.builtIn ? undefined : picked.name, brain: picked.base === 'jarvis' ? (agent.brain ?? { cerebellum: 'when-used' }) : undefined })
                            setTypeChanged(true)
                            setHasChanges(true)
                          }}
                          className="block w-full mt-1 bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-sm text-gray-100"
                        >
                          {agentTypes.map(t => <option key={t.name} value={t.name}>{t.label}: {t.description}</option>)}
                          {agent.customType && !agentTypes.some(t => t.name === agent.customType) && <option value={agent.customType}>{t('{customType} (not installed on this host: runs as {type})', { customType: agent.customType, type: agent.type })}</option>}
                        </select>
                      </label>
                      {agent.type === 'jarvis' && (
                        <label className="block text-xs text-gray-400">
                          {t('Cerebellum (fast voice at its devices)')}
                          <select
                            value={agent.brain?.cerebellum ?? ''}
                            onChange={(e) => updateField('brain', e.target.value ? { ...agent.brain, cerebellum: e.target.value as 'when-used' | 'always' } : null)}
                            className="block w-full mt-1 bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-sm text-gray-100"
                          >
                            <option value="">{t('Off')}</option>
                            <option value="when-used">{t('On, starts when a device is used')}</option>
                            <option value="always">{t('On, always warm')}</option>
                          </select>
                        </label>
                      )}
                    </div>
                    <p className="-mt-2 text-xs text-gray-500">{t("A Jarvis agent is still one agent: its parts load its card, speak as it and have no identity of their own. The cerebellum talks, looks and listens at the agent's devices and hands real work to the main session. Needs Claude Code 2.1.224 or later.")}</p>
                    </>)}
                    {reportsTo.view && (
                      <div className="rounded-lg border border-gray-800 bg-gray-900/40 p-3">
                        {/* The profile cannot open another agent, so names are labels here */}
                        <ManagerSection view={reportsTo.view} onGo={() => {}} onSave={reportsTo.save} />
                        {!reportsTo.loaded && <p className="mt-1 text-[11px] text-gray-600">{t('Loading people and agents…')}</p>}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Voice: saved with the agent, so it is the same on every host and device */}
              <section>
                <button
                  onClick={() => toggleSection('voice')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-300 transition-colors"
                >
                  {expandedSections.voice ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <AudioLines className="w-4 h-4" />
                  {t('Voice')}
                </button>

                {expandedSections.voice && (
                  <div className="space-y-3" data-testid="agent-voice">
                    <label className="block text-xs text-gray-400">
                      {t('Speech')}
                      <select
                        value={agent.voice?.engine ?? ''}
                        onChange={(e) => updateField('voice', e.target.value ? { engine: e.target.value } : undefined)}
                        className="block w-full mt-1 bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-sm text-gray-100"
                      >
                        <option value="">{t('No voice chosen')}</option>
                        <option value="local">{t('Local models on the host (free, stays on your network)')}</option>
                        <option value="elevenlabs">{t('ElevenLabs (paid: what the agent says, and what people say to it at its devices, is sent to ElevenLabs)')}</option>
                      </select>
                    </label>
                    {agent.voice?.engine === 'elevenlabs' && (
                      <>
                        <ElevenLabsVoicePicker baseUrl={baseUrl} voiceId={agent.voice.voiceId} onPick={(voiceId) => updateField('voice', { ...agent.voice!, engine: 'elevenlabs', voiceId })} />
                        <label className="block text-xs text-gray-400" data-testid="backup-local-voice">
                          {t('Backup voice when ElevenLabs cannot be reached (local, Kokoro)')}
                          <input
                            value={agent.voice.localVoiceId ?? ''}
                            maxLength={80}
                            placeholder={t("af_heart (a woman's voice); for example am_michael, am_fenrir, bm_george")}
                            onChange={(e) => {
                              const { localVoiceId: _old, ...rest } = agent.voice!
                              updateField('voice', e.target.value ? { ...rest, localVoiceId: e.target.value } : rest)
                            }}
                            className="block w-full mt-1 bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-sm text-gray-100"
                          />
                        </label>
                      </>
                    )}
                    {agent.voice?.engine && (
                      <label className="block text-xs text-gray-400" data-testid="hearing-language">
                        {t('Language it hears (on calls, in meetings, at its devices)')}
                        <select
                          value={agent.voice.hearingLanguage ?? 'en'}
                          onChange={(e) => updateField('voice', { ...agent.voice!, hearingLanguage: e.target.value })}
                          className="block w-full mt-1 bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-sm text-gray-100"
                        >
                          <option value="en">{t('English')}</option>
                          <option value="es">{t('Spanish')}</option>
                          <option value="pt">{t('Portuguese')}</option>
                          <option value="fr">{t('French')}</option>
                          <option value="de">{t('German')}</option>
                          <option value="it">{t('Italian')}</option>
                        </select>
                      </label>
                    )}
                    {agent.voice?.engine === 'local' && (
                      <label className="block text-xs text-gray-400">
                        {t('Voice name')}
                        <input
                          value={agent.voice.voiceId ?? ''}
                          maxLength={80}
                          placeholder={t("The engine's default")}
                          onChange={(e) => {
                            const { voiceId: _old, ...rest } = agent.voice!
                            updateField('voice', e.target.value ? { ...rest, voiceId: e.target.value } : rest)
                          }}
                          className="block w-full mt-1 bg-gray-900 border border-gray-700 rounded px-2 py-1.5 text-sm text-gray-100"
                        />
                      </label>
                    )}
                    <p className="text-xs text-gray-500">{t('Saved with the agent and moves with it. Devices use the local voice when the host has it (run scripts/install-voice.sh there) and the device allows agent audio; otherwise the device speaks in its own voice. ElevenLabs and calls are not built yet.')}</p>
                  </div>
                )}
              </section>

              {/* Work Configuration Section */}
              <section>
                <button
                  onClick={() => toggleSection('work')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.work ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  {t('Work Configuration')}
                </button>

                {expandedSections.work && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <EditableField
                        label={t('Program')}
                        value={agent.program}
                        onChange={(value) => updateField('program', value)}
                        icon={<Briefcase className="w-4 h-4" />}
                      />
                      <EditableField
                        label={t('Model')}
                        value={agent.model || ''}
                        onChange={(value) => updateField('model', value)}
                        icon={<Cpu className="w-4 h-4" />}
                        placeholder={t('Model version')}
                      />
                    </div>

                    <EditableField
                      label={t('Task Description')}
                      value={agent.taskDescription}
                      onChange={(value) => updateField('taskDescription', value)}
                      icon={<Code2 className="w-4 h-4" />}
                      multiline
                    />

                    <EditableField
                      label={t('Program Arguments (e.g. --continue)')}
                      value={agent.programArgs || ''}
                      onChange={(value) => updateField('programArgs', value)}
                      icon={<Terminal className="w-4 h-4" />}
                    />

                    <label className="flex items-start gap-2 text-xs text-gray-300" data-testid="wake-on-message">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={!!agent.preferences?.wakeOnMessage}
                        onChange={(e) => updateField('preferences', { ...agent.preferences, wakeOnMessage: e.target.checked })}
                      />
                      <span>
                        {t('Wake for messages and board instructions')}
                        <span className="block text-gray-500">{t('When a message or a board instruction arrives while the agent is hibernated, AI Maestro starts it and hands it over. It starts a new conversation and uses memory until you hibernate it again.')}</span>
                      </span>
                    </label>

                    <ExternalPullSection agent={agent} onToggle={(on) => updateField('preferences', { ...agent.preferences, externalPull: on })} />

                    <label className="flex items-start gap-2 text-xs text-gray-300" data-testid="hibernate-when-idle">
                      <span className="flex-1">
                        {t('Hibernate when idle')}
                        <span className="block text-gray-500">{t("Ends the agent's session after it has waited this long with nothing to do (Claude Code agents). Never while it works or has a question open. Turn on Wake for messages so mail still reaches it.")}</span>
                      </span>
                      <select
                        className="bg-gray-800 border border-gray-700 rounded px-1 py-0.5 text-gray-200"
                        value={agent.preferences?.hibernateAfterIdleHours || 0}
                        onChange={(e) => updateField('preferences', { ...agent.preferences, hibernateAfterIdleHours: Number(e.target.value) || null })}
                      >
                        {[0, 1, 4, 12, 24, 72].map(h => <option key={h} value={h}>{h ? t('after {h} h', { h }) : t('Never')}</option>)}
                      </select>
                    </label>

                    {/* Which account or key the agent uses (#65) */}
                    <AgentCredentialSection agentId={agent.id} baseUrl={baseUrl} value={agent.credential}
                      onChange={(next) => updateField('credential', next)} />

                    {/* Tags - Control sidebar tree position */}
                    <div className="space-y-3">
                      <div>
                        <label className="text-xs font-medium text-gray-400 mb-2 flex items-center gap-2">
                          <Tag className="w-4 h-4" />
                          {t('Sidebar Organization (Tags)')}
                        </label>
                        <p className="text-xs text-gray-500 mb-3">
                          {t('Tags determine where the agent appears in the sidebar tree. First tag = folder, second tag = subfolder.')}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {agent.tags?.map((tag, index) => (
                            <span
                              key={tag}
                              className={`px-3 py-1 border rounded-full text-sm flex items-center gap-2 transition-all group ${
                                index === 0
                                  ? 'bg-purple-500/20 text-purple-300 border-purple-500/30 hover:bg-purple-500/30'
                                  : index === 1
                                  ? 'bg-blue-500/20 text-blue-300 border-blue-500/30 hover:bg-blue-500/30'
                                  : 'bg-gray-500/20 text-gray-300 border-gray-500/30 hover:bg-gray-500/30'
                              }`}
                            >
                              <span className="text-[10px] opacity-60">{index === 0 ? t('folder') : index === 1 ? t('subfolder') : t('tag')}</span>
                              {tag}
                              <X
                                className="w-3 h-3 cursor-pointer opacity-0 group-hover:opacity-100 transition-opacity"
                                onClick={() => removeTag(tag)}
                              />
                            </span>
                          ))}
                          <button
                            onClick={() => setShowTagDialog(true)}
                            className="px-3 py-1 border border-dashed border-gray-600 rounded-full text-sm text-gray-400 hover:border-blue-500 hover:text-blue-400 transition-all"
                          >
                            {t('+ Add Tag')}
                          </button>
                        </div>
                      </div>

                      {/* Tree Location Preview */}
                      <div className="p-3 bg-gray-800/30 rounded-lg border border-gray-700/50">
                        <div className="flex items-center gap-2 text-xs font-medium text-gray-400 mb-2">
                          <FolderTree className="w-4 h-4" />
                          {t('Sidebar Location Preview')}
                        </div>
                        <div className="font-mono text-sm text-gray-300 space-y-1">
                          <div className="flex items-center gap-2">
                            <Folder className="w-4 h-4 text-purple-400" />
                            <span className="text-purple-300">{agent.tags?.[0] || t('ungrouped')}</span>
                          </div>
                          <div className="flex items-center gap-2 pl-4">
                            <Folder className="w-4 h-4 text-blue-400" />
                            <span className="text-blue-300">{agent.tags?.[1] || t('default')}</span>
                          </div>
                          <div className="flex items-center gap-2 pl-8">
                            <span className="text-green-400">{'>'}</span>
                            <span className="text-green-300 font-semibold">{agent.label || agent.name}</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              <McpRestartNow agentId={agent.id} baseUrl={baseUrl} state={mcpState} />

              {/* Deployment Section */}
              <section>
                <button
                  onClick={() => toggleSection('deployment')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.deployment ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  {t('Deployment')}
                </button>

                {expandedSections.deployment && agent.deployment && (
                  <div className="space-y-4">
                    {/* Deployment Type Badge */}
                    <div className="bg-gray-800/50 rounded-lg p-4 border border-gray-700">
                      <div className="flex items-center gap-3">
                        {agent.deployment.type === 'cloud' ? (
                          <>
                            <div className="w-12 h-12 rounded-lg bg-blue-500/10 flex items-center justify-center">
                              <Cloud className="w-6 h-6 text-blue-400" />
                            </div>
                            <div>
                              <div className="text-sm font-semibold text-gray-100">{t('Cloud Deployment')}</div>
                              <div className="text-xs text-gray-400 mt-0.5">
                                {agent.deployment.cloud?.provider ? `${agent.deployment.cloud.provider.toUpperCase()} • ${agent.deployment.cloud.region || 'N/A'}` : t('AWS deployment')}
                              </div>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="w-12 h-12 rounded-lg bg-gray-500/10 flex items-center justify-center">
                              <Monitor className="w-6 h-6 text-gray-400" />
                            </div>
                            <div>
                              <div className="text-sm font-semibold text-gray-100">{t('Local Deployment')}</div>
                              <div className="text-xs text-gray-400 mt-0.5">
                                {agent.deployment.local?.hostname || 'localhost'} • {agent.deployment.local?.platform || t('unknown')}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Cloud deployment details (if applicable) */}
                    {agent.deployment.type === 'cloud' && agent.deployment.cloud && (
                      <div className="space-y-3">
                        <div className="grid grid-cols-2 gap-3">
                          <div className="bg-gray-800/30 rounded-lg p-3 border border-gray-700/50">
                            <div className="text-xs text-gray-400 mb-1">{t('Instance Type')}</div>
                            <div className="text-sm font-mono text-gray-200">{agent.deployment.cloud.instanceType || 'N/A'}</div>
                          </div>
                          <div className="bg-gray-800/30 rounded-lg p-3 border border-gray-700/50">
                            <div className="text-xs text-gray-400 mb-1">{t('Status')}</div>
                            <div className="text-sm font-mono text-gray-200 capitalize">{agent.deployment.cloud.status || t('running')}</div>
                          </div>
                        </div>
                        {agent.deployment.cloud.publicIp && (
                          <div className="bg-gray-800/30 rounded-lg p-3 border border-gray-700/50">
                            <div className="text-xs text-gray-400 mb-1">{t('Public IP')}</div>
                            <div className="text-sm font-mono text-gray-200">{agent.deployment.cloud.publicIp}</div>
                          </div>
                        )}
                        {agent.deployment.cloud.apiEndpoint && (
                          <div className="bg-gray-800/30 rounded-lg p-3 border border-gray-700/50">
                            <div className="text-xs text-gray-400 mb-1">{t('API Endpoint')}</div>
                            <div className="text-sm font-mono text-gray-200">{agent.deployment.cloud.apiEndpoint}</div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Local deployment details */}
                    {agent.deployment.type === 'local' && agent.deployment.local && (
                      <div className="grid grid-cols-2 gap-3">
                        <div className="bg-gray-800/30 rounded-lg p-3 border border-gray-700/50">
                          <div className="text-xs text-gray-400 mb-1">{t('Hostname')}</div>
                          <div className="text-sm font-mono text-gray-200">{agent.deployment.local.hostname}</div>
                        </div>
                        <div className="bg-gray-800/30 rounded-lg p-3 border border-gray-700/50">
                          <div className="text-xs text-gray-400 mb-1">{t('Platform')}</div>
                          <div className="text-sm font-mono text-gray-200">{agent.deployment.local.platform}</div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Email Addresses Section */}
              <EmailAddressesSection
                agentId={agent.id}
                hostUrl={hostUrl}
                isExpanded={expandedSections.email}
                onToggle={() => toggleSection('email')}
              />

              {/* Repositories Section */}
              <section>
                <button
                  onClick={() => toggleSection('repositories')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.repositories ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <FolderGit2 className="w-4 h-4" />
                  {t('Git Repositories')}
                  {repositories.length > 0 && (
                    <span className="ml-1 px-1.5 py-0.5 text-xs bg-blue-500/20 text-blue-400 rounded">
                      {repositories.length}
                    </span>
                  )}
                </button>

                {expandedSections.repositories && (
                  <div className="space-y-3">
                    {loadingRepos ? (
                      <div className="flex items-center gap-2 text-gray-400 text-sm p-4 bg-gray-800/50 rounded-lg">
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        {t('Loading repositories...')}
                      </div>
                    ) : repositories.length === 0 ? (
                      <div className="p-4 bg-gray-800/50 rounded-lg border border-gray-700">
                        <p className="text-sm text-gray-400 mb-3">
                          {t('No repositories detected. Click below to scan the working directory.')}
                        </p>
                        <button
                          onClick={handleDetectRepos}
                          disabled={detectingRepos}
                          className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm font-medium transition-all disabled:opacity-50"
                        >
                          {detectingRepos ? (
                            <>
                              <RefreshCw className="w-4 h-4 animate-spin" />
                              {t('Detecting...')}
                            </>
                          ) : (
                            <>
                              <FolderGit2 className="w-4 h-4" />
                              {t('Detect Repositories')}
                            </>
                          )}
                        </button>
                      </div>
                    ) : (
                      <>
                        {/* Repository list */}
                        {repositories.map((repo, idx) => (
                          <div
                            key={idx}
                            className="bg-gray-800/50 rounded-lg p-4 border border-gray-700 hover:border-gray-600 transition-all"
                          >
                            <div className="flex items-start gap-3">
                              <div className="w-10 h-10 rounded-lg bg-orange-500/10 flex items-center justify-center flex-shrink-0">
                                <GitBranch className="w-5 h-5 text-orange-400" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-1">
                                  <span className="font-semibold text-gray-100">{repo.name}</span>
                                  {repo.isPrimary && (
                                    <span className="px-1.5 py-0.5 text-xs bg-blue-500/20 text-blue-400 rounded">
                                      {t('primary')}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-gray-500 truncate mb-1" title={repo.remoteUrl}>
                                  {repo.remoteUrl}
                                </div>
                                <div className="flex items-center gap-4 text-xs text-gray-400">
                                  {repo.currentBranch && (
                                    <span className="flex items-center gap-1">
                                      <GitBranch className="w-3 h-3" />
                                      {repo.currentBranch}
                                    </span>
                                  )}
                                  {repo.lastCommit && (
                                    <span className="font-mono">{repo.lastCommit}</span>
                                  )}
                                </div>
                                {repo.localPath && (
                                  <div className="text-xs text-gray-500 mt-2 flex items-center gap-1 truncate" title={repo.localPath}>
                                    <Folder className="w-3 h-3" />
                                    {repo.localPath}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        ))}

                        {/* Detect more button */}
                        <button
                          onClick={handleDetectRepos}
                          disabled={detectingRepos}
                          className="flex items-center gap-2 text-sm text-gray-400 hover:text-gray-200 transition-all disabled:opacity-50"
                        >
                          {detectingRepos ? (
                            <RefreshCw className="w-4 h-4 animate-spin" />
                          ) : (
                            <RefreshCw className="w-4 h-4" />
                          )}
                          {t('Refresh')}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </section>

              {/* Long-Term Memory Section */}
              <section>
                <button
                  onClick={() => toggleSection('memory')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.memory ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <Brain className="w-4 h-4" />
                  {t('Long-Term Memory')}
                </button>

                {expandedSections.memory && (
                  <MemoryViewer agentId={agent.id} hostUrl={hostUrl} isActive={true} />
                )}
              </section>

              {/* Devices: this agent owns. Nothing is read until it is opened */}
              <section>
                <button
                  onClick={() => toggleSection('homes')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-300 transition-colors"
                >
                  {expandedSections.homes ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <MonitorSmartphone className="w-4 h-4" />
                  {t('Devices')}
                </button>

                {expandedSections.homes && (
                  <AgentHomesSection key={agent.id} agentId={agent.id} hostUrl={hostUrl} />
                )}
              </section>

              {/* Commits Section: which session made a commit (closed until opened; nothing is read before) */}
              <section>
                <button
                  onClick={() => toggleSection('commits')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.commits ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <GitBranch className="w-4 h-4" />
                  {t('Commits')}
                </button>

                {expandedSections.commits && (
                  <AgentCommitsSection agentId={agent.id} hostUrl={hostUrl} />
                )}
              </section>

              {/* Installed Skills Section */}
              <section>
                <button
                  onClick={() => toggleSection('installedSkills')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.installedSkills ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <Zap className="w-4 h-4" />
                  {t('Skills')}
                </button>

                {expandedSections.installedSkills && (
                  <AgentSkillEditor agentId={agent.id} hostUrl={hostUrl} />
                )}
              </section>

              {/* Skill Settings Section */}
              <section>
                <button
                  onClick={() => toggleSection('skillSettings')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.skillSettings ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <Cpu className="w-4 h-4" />
                  {t('Skill Settings')}
                </button>

                {expandedSections.skillSettings && (
                  <SkillsSection agentId={agent.id} hostUrl={hostUrl} />
                )}
              </section>

              {/* Metrics Section */}
              <section>
                <button
                  onClick={() => toggleSection('metrics')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.metrics ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  {t('Metrics Overview')}
                </button>

                {expandedSections.metrics && agent.metrics && (
                  <div className="grid grid-cols-2 gap-4">
                    <MetricCard
                      icon={<Activity className="w-5 h-5 text-orange-400" />}
                      value={agent.metrics.totalSessions || agent.launchCount || 0}
                      label={t('Sessions')}
                    />
                    <MetricCard
                      icon={<Clock className="w-5 h-5 text-purple-400" />}
                      value={`${(agent.metrics.uptimeHours || 0).toFixed(1)}h`}
                      label={t('Active Time')}
                    />
                    <MetricCard
                      icon={<Zap className="w-5 h-5 text-yellow-400" />}
                      value={agent.metrics.averageResponseTime ? `${agent.metrics.averageResponseTime}ms` : 'N/A'}
                      label={t('Avg Response')}
                    />
                    <MetricCard
                      icon={<DollarSign className="w-5 h-5 text-green-400" />}
                      value={agent.metrics.estimatedCost ? `$${agent.metrics.estimatedCost.toFixed(2)}` : '$0.00'}
                      label={t('API Cost')}
                    />
                    <MetricCard
                      icon={<Database className="w-5 h-5 text-cyan-400" />}
                      value={formatNumber(agent.metrics.totalTokensUsed || 0)}
                      label={t('Tokens Used')}
                    />
                    <MetricCard
                      icon={<Activity className="w-5 h-5 text-pink-400" />}
                      value={formatNumber(agent.metrics.totalApiCalls || 0)}
                      label={t('API Calls')}
                    />
                  </div>
                )}
              </section>

              {/* Documentation Section */}
              <section>
                <button
                  onClick={() => toggleSection('documentation')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-gray-500 mb-4 hover:text-gray-400 transition-all"
                >
                  {expandedSections.documentation ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  {t('Documentation')}
                </button>

                {expandedSections.documentation && (
                  <div className="space-y-4">
                    <EditableField
                      label={t('Description')}
                      value={agent.documentation?.description || ''}
                      onChange={(value) => updateDocField('description', value)}
                      icon={<BookOpen className="w-4 h-4" />}
                      multiline
                      placeholder={t("Detailed description of the agent's purpose")}
                    />
                    <EditableField
                      label={t('Runbook URL')}
                      value={agent.documentation?.runbook || ''}
                      onChange={(value) => updateDocField('runbook', value)}
                      icon={<Link2 className="w-4 h-4" />}
                      placeholder="https://..."
                    />
                    <EditableField
                      label={t('Wiki URL')}
                      value={agent.documentation?.wiki || ''}
                      onChange={(value) => updateDocField('wiki', value)}
                      icon={<Link2 className="w-4 h-4" />}
                      placeholder="https://..."
                    />
                    <EditableField
                      label={t('Notes')}
                      value={agent.documentation?.notes || ''}
                      onChange={(value) => updateDocField('notes', value)}
                      icon={<Edit2 className="w-4 h-4" />}
                      multiline
                      placeholder={t('Free-form notes about the agent')}
                    />
                  </div>
                )}
              </section>

              {/* Danger Zone Section */}
              <section ref={dangerZoneRef as React.RefObject<HTMLElement>}>
                <button
                  onClick={() => toggleSection('dangerZone')}
                  className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-red-500 mb-4 hover:text-red-400 transition-all"
                >
                  {expandedSections.dangerZone ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <AlertTriangle className="w-4 h-4" />
                  {t('Danger Zone')}
                </button>

                {expandedSections.dangerZone && (
                  <div className="p-4 bg-red-500/5 border border-red-500/30 rounded-xl space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-lg bg-red-500/20 flex items-center justify-center flex-shrink-0">
                        <Trash2 className="w-5 h-5 text-red-400" />
                      </div>
                      <div className="flex-1">
                        <h4 className="font-semibold text-red-300 mb-1">{t('Delete this agent')}</h4>
                        <p className="text-sm text-gray-400 mb-3">
                          {t('Permanently delete this agent and all associated data. This action cannot be undone.')}
                        </p>
                        <button
                          onClick={() => setShowDeleteDialog(true)}
                          className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium transition-all flex items-center gap-2"
                        >
                          <Trash2 className="w-4 h-4" />
                          {t('Delete Agent')}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </div>

      {/* Add Tag Dialog */}
      {showTagDialog && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] flex items-center justify-center">
          <div className="bg-gray-900 border border-gray-700 rounded-xl p-6 w-full max-w-md mx-4 shadow-2xl">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
                <Tag className="w-5 h-5 text-blue-400" />
              </div>
              <div>
                <h3 className="text-lg font-semibold text-gray-100">{t('Add Tag')}</h3>
                <p className="text-sm text-gray-400">{t('Tags help organize and group agents')}</p>
              </div>
            </div>

            <input
              type="text"
              value={newTagValue}
              onChange={(e) => setNewTagValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAddTagSubmit()
                if (e.key === 'Escape') {
                  setShowTagDialog(false)
                  setNewTagValue('')
                }
              }}
              placeholder={t('Enter tag name...')}
              className="w-full bg-gray-800 border border-gray-600 rounded-lg px-4 py-3 text-gray-100 placeholder-gray-500 focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500 transition-all"
              autoFocus
            />

            <p className="text-xs text-gray-500 mt-2">
              {t('Tags are automatically converted to lowercase')}
            </p>

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => {
                  setShowTagDialog(false)
                  setNewTagValue('')
                }}
                className="flex-1 px-4 py-2 bg-gray-800 text-gray-300 rounded-lg hover:bg-gray-700 transition-all"
              >
                {t('Cancel')}
              </button>
              <button
                onClick={handleAddTagSubmit}
                disabled={!newTagValue.trim()}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
              >
                {t('Add Tag')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer Agent Dialog */}
      {showTransferDialog && agent && (
        <TransferAgentDialog
          agentId={agent.id}
          agentAlias={agent.name || ''}
          agentDisplayName={agent.label}
          currentHostId={agent.hostId}
          onClose={() => setShowTransferDialog(false)}
          onTransferComplete={(result) => {
            if (result.success && result.mode === 'move') {
              // Agent was moved, close the profile
              onClose()
            }
            setShowTransferDialog(false)
          }}
          hostUrl={hostUrl}
        />
      )}

      {/* Export Agent Dialog */}
      {agent && (
        <ExportAgentDialog
          isOpen={showExportDialog}
          onClose={() => setShowExportDialog(false)}
          agentId={agent.id}
          agentAlias={agent.name || ''}
          agentDisplayName={agent.label}
          hostUrl={hostUrl}
        />
      )}

      {/* Delete Agent Dialog */}
      {agent && (
        <DeleteAgentDialog
          isOpen={showDeleteDialog}
          onClose={() => setShowDeleteDialog(false)}
          onConfirm={async () => {
            if (onDeleteAgent) {
              await onDeleteAgent(agent.id)
            }
          }}
          agentId={agent.id}
          agentAlias={agent.name || ''}
          agentDisplayName={agent.label}
          hostUrl={hostUrl}
        />
      )}

      {/* Avatar Picker */}
      <AvatarPicker
        isOpen={showAvatarPicker}
        onClose={() => setShowAvatarPicker(false)}
        onSelect={(avatarUrl) => {
          updateField('avatar', avatarUrl)
        }}
        currentAvatar={agent?.avatar}
        usedAvatars={usedAvatars}
      />
    </>
  )
}

// Editable Field Component
interface EditableFieldProps {
  label: string
  value: string
  onChange: (value: string) => void
  icon?: React.ReactNode
  placeholder?: string
  multiline?: boolean
}

function EditableField({ label, value, onChange, icon, placeholder, multiline }: EditableFieldProps) {
  const t = useT()
  const [isEditing, setIsEditing] = useState(false)
  const [localValue, setLocalValue] = useState(value)
  const fieldId = `editable-${label.toLowerCase().replace(/\s+/g, '-')}`

  useEffect(() => {
    setLocalValue(value)
  }, [value])

  const handleBlur = () => {
    setIsEditing(false)
    if (localValue !== value) {
      onChange(localValue)
    }
  }

  return (
    <div>
      <label htmlFor={fieldId} className="text-xs font-medium text-gray-400 mb-2 flex items-center gap-2">
        {icon}
        {label}
      </label>
      {isEditing ? (
        multiline ? (
          <textarea
            id={fieldId}
            name={fieldId}
            value={localValue}
            onChange={(e) => setLocalValue(e.target.value)}
            onBlur={handleBlur}
            autoFocus
            rows={3}
            className="w-full px-3 py-2 bg-gray-700 border-2 border-blue-500 rounded-lg text-gray-100 placeholder-gray-400 focus:outline-none resize-none"
            placeholder={placeholder}
          />
        ) : (
          <input
            id={fieldId}
            name={fieldId}
            type="text"
            value={localValue}
            onChange={(e) => setLocalValue(e.target.value)}
            onBlur={handleBlur}
            autoFocus
            className="w-full px-3 py-2 bg-gray-700 border-2 border-blue-500 rounded-lg text-gray-100 placeholder-gray-400 focus:outline-none"
            placeholder={placeholder}
          />
        )
      ) : (
        <div
          onClick={() => setIsEditing(true)}
          className="px-3 py-2 rounded-lg hover:bg-gray-700/50 cursor-text transition-all group hover:ring-2 hover:ring-gray-600 min-h-[40px]"
        >
          <span className={value ? 'text-gray-200' : 'text-gray-500'}>{value || placeholder || t('Click to edit')}</span>
          <Edit2 className="w-3 h-3 ml-2 inline opacity-0 group-hover:opacity-100 transition-opacity text-gray-400" />
        </div>
      )}
    </div>
  )
}

// Metric Card Component
interface MetricCardProps {
  icon: React.ReactNode
  value: string | number
  label: string
  trend?: string
}

function MetricCard({ icon, value, label, trend }: MetricCardProps) {
  return (
    <div className="bg-gray-800 rounded-xl p-4 border border-gray-700 hover:border-blue-500/50 transition-all">
      <div className="flex items-start justify-between mb-2">
        <div className="w-10 h-10 rounded-lg bg-blue-500/10 flex items-center justify-center">
          {icon}
        </div>
        {trend && (
          <span className="text-xs text-gray-400 bg-gray-700/50 px-2 py-1 rounded flex items-center gap-1">
            {trend.startsWith('+') ? (
              <TrendingUp className="w-3 h-3 text-green-400" />
            ) : (
              <TrendingDown className="w-3 h-3 text-red-400" />
            )}
            {trend}
          </span>
        )}
      </div>
      <div className="text-2xl font-bold text-gray-100 mb-1">{value}</div>
      <div className="text-sm text-gray-400">{label}</div>
    </div>
  )
}

// Format large numbers
function formatNumber(num: number): string {
  if (num >= 1000000) {
    return `${(num / 1000000).toFixed(1)}M`
  } else if (num >= 1000) {
    return `${(num / 1000).toFixed(1)}K`
  }
  return num.toString()
}
