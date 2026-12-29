'use client'

import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import { X, ChevronRight, Monitor, Server, Cloud, Lock, Wifi, WifiOff, Box } from 'lucide-react'
import CreateAgentAnimation, { getPreviewAvatarUrl } from './CreateAgentAnimation'
import DirectoryPicker from './DirectoryPicker'
import LaunchChoicePanel from './launch/LaunchChoicePanel'
import AgentCredentialSection from './AgentCredentialSection'
import type { AgentCredential } from '@/types/agent'
import { useLaunchChoice, type LaunchChoice } from '@/hooks/useLaunchChoice'
import PluginPicker from '@/components/PluginPicker'
import { programForCreate, CONTAINER_TOOL_IDS, PROGRAM_CHOICES } from '@/lib/program-choices'
import { MODE_SUMMARY } from '@/lib/freedom'
import { useHosts } from '@/hooks/useHosts'
import type { Host } from '@/types/host'
import { getRandomAlias } from '@/lib/agent-utils'
import { useExperiment } from '@/hooks/useExperiment'
import { useAgentTypes } from '@/hooks/useAgentTypes'
import type { AgentTypeInfo } from '@/services/agent-types-service'
import { useT, getT, msg, rich } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'
import { copyText } from '@/lib/copy-text'

/** The types offered for a runtime: a Jarvis-based agent's parts expect a terminal session on a host */
const typesFor = (runtime: string, types: AgentTypeInfo[]) => types.filter(t => t.base !== 'jarvis' || runtime === 'tmux')

// --- Types ---

interface DockerMount {
  hostPath: string
  containerPath: string
  readOnly: boolean
}

interface DockerEnvVar {
  key: string
  value: string
}

type Runtime = 'tmux' | 'docker' | 'ec2' | 'ecs'

interface DeploymentOption {
  id: string
  hostId: string
  runtime: Runtime
  label: string
  description: string
  group: 'local' | 'mesh' | 'cloud'
  available: boolean
  reason?: string  // Why it's unavailable
  hostOnline?: boolean
}

// --- Constants ---

// --- Build deployment options from hosts ---

function buildDeploymentOptions(hosts: Host[]): DeploymentOption[] {
  const t = getT()
  const options: DeploymentOption[] = []
  const selfHost = hosts.find(h => h.isSelf)

  // LOCAL: This Mac (direct)
  if (selfHost) {
    options.push({
      id: `${selfHost.id}-tmux`,
      hostId: selfHost.id,
      runtime: 'tmux',
      label: t('This Mac (direct)'),
      description: t('Run directly in a tmux session'),
      group: 'local',
      available: true,
    })

    // LOCAL: This Mac (Docker)
    options.push({
      id: `${selfHost.id}-docker`,
      hostId: selfHost.id,
      runtime: 'docker',
      label: t('This Mac (Docker container)'),
      description: t('Run in an isolated Docker container'),
      group: 'local',
      available: !!selfHost.capabilities?.docker,
      reason: selfHost.capabilities?.docker ? undefined : t('Install Docker to enable'),
    })
  }

  // MESH SERVERS
  const remoteHosts = hosts.filter(h => !h.isSelf)
  for (const host of remoteHosts) {
    const isOnline = getHostStatus(host) === 'online'

    options.push({
      id: `${host.id}-tmux`,
      hostId: host.id,
      runtime: 'tmux',
      label: t('{name} (direct)', { name: host.name || host.id }),
      description: host.url,
      group: 'mesh',
      available: isOnline,
      reason: isOnline ? undefined : t('Host is offline'),
      hostOnline: isOnline,
    })

    // Remote host Docker (we can't know capabilities for remote hosts unless they report it)
    if (host.capabilities?.docker) {
      options.push({
        id: `${host.id}-docker`,
        hostId: host.id,
        runtime: 'docker',
        label: `${host.name || host.id} (Docker)`,
        description: host.url,
        group: 'mesh',
        available: isOnline,
        reason: isOnline ? undefined : t('Host is offline'),
        hostOnline: isOnline,
      })
    }
  }

  // CLOUD
  const hasAws = selfHost?.capabilities?.cloud?.aws
  const awsRegion = selfHost?.capabilities?.cloud?.awsRegion || 'us-east-1'

  options.push({
    id: 'cloud-ec2',
    hostId: selfHost?.id || '',
    runtime: 'ec2',
    label: t('AWS EC2 (dedicated server)'),
    description: hasAws ? t('Region: {awsRegion}', { awsRegion }) : t('Dedicated virtual machine on AWS'),
    group: 'cloud',
    available: !!hasAws,
    reason: hasAws ? undefined : t("Run 'aws configure' and install Terraform to enable"),
  })

  options.push({
    id: 'cloud-ecs',
    hostId: selfHost?.id || '',
    runtime: 'ecs',
    label: t('AWS ECS (serverless container)'),
    description: hasAws ? t('Region: {awsRegion}', { awsRegion }) : t('Serverless container on AWS Fargate'),
    group: 'cloud',
    available: !!hasAws,
    reason: hasAws ? undefined : t("Run 'aws configure' and install Terraform to enable"),
  })

  return options
}

function getHostStatus(host: Host): 'online' | 'offline' | 'unknown' {
  if (host.isSelf) return 'online'
  if (host.lastSyncSuccess) {
    const syncAge = Date.now() - new Date(host.lastSyncSuccess).getTime()
    // Consider online if synced within last 5 minutes
    return syncAge < 300000 ? 'online' : 'offline'
  }
  if (host.lastSyncError) return 'offline'
  return 'unknown'
}

// --- Props ---

interface AgentCreationWizardProps {
  onClose: () => void
  onComplete: () => void
}

// --- Component ---

export default function AgentCreationWizard({ onClose, onComplete }: AgentCreationWizardProps) {
  const t = useT()
  const { hosts, loading: hostsLoading } = useHosts()
  const [robotAvatarIndex] = useState(() => Math.floor(Math.random() * 45))
  const robotAvatarUrl = `/avatars/robots_${robotAvatarIndex.toString().padStart(2, '0')}.png`


  // Agent configuration
  const [workingDirectory, setWorkingDirectory] = useState('')
  const [selectedDeployment, setSelectedDeployment] = useState<DeploymentOption | null>(null)
  const [hostId, setHostId] = useState('')
  // The type list of the host the agent is made on: custom types are installed per host
  const typeHost = hosts.find(h => h.id === hostId)
  const agentTypes = useAgentTypes(typeHost && !typeHost.isSelf ? typeHost.url : '')
  const [runtime, setRuntime] = useState<Runtime>('tmux')

  // Docker advanced options
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [dockerCpus, setDockerCpus] = useState(2)
  const [dockerMemory, setDockerMemory] = useState('4g')
  const [dockerMounts, setDockerMounts] = useState<DockerMount[]>([])
  const [dockerEnvVars, setDockerEnvVars] = useState<DockerEnvVar[]>([])
  const [dockerOnWake, setDockerOnWake] = useState('')
  const [dockerOnHibernate, setDockerOnHibernate] = useState('')
  const [dockerGithubToken, setDockerGithubToken] = useState('')
  // The tool and how freely it acts, for a local agent. Starts on Claude Code, Careful, as the wizard always did.
  const launch = useLaunchChoice({ defaultProgram: 'claude-code', defaultPermissionMode: 'supervised' })
  const [credential, setCredential] = useState<AgentCredential | null>(null)  // which account it uses (#65)
  // A container image carries three tools. Moving to Docker or AWS from a tool it does not have goes back to Claude Code.
  useEffect(() => {
    if (runtime === 'tmux' || (CONTAINER_TOOL_IDS as readonly string[]).includes(launch.selectedId)) return
    const claude = PROGRAM_CHOICES.find((c) => c.id === 'claude')
    if (claude) launch.handleProgramChange(claude)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runtime, launch.selectedId])
  const [dockerMeshAware, setDockerMeshAware] = useState(false)
  const [dockerAutoRemove, setDockerAutoRemove] = useState(false)

  // Cloud state
  const [cloudEcrImageOverride, setCloudEcrImageOverride] = useState('')
  const [cloudDomain, setCloudDomain] = useState('')
  const [cloudSslEmail, setCloudSslEmail] = useState('')
  const [cloudKeyName, setCloudKeyName] = useState('')
  const [cloudAwsRegion, setCloudAwsRegion] = useState('us-east-1')
  const [cloudInstanceType, setCloudInstanceType] = useState('t4g.small')
  const [cloudEcsCpu, setCloudEcsCpu] = useState(512)
  const [cloudEcsMemory, setCloudEcsMemory] = useState(1024)
  const [cloudAnthropicKey, setCloudAnthropicKey] = useState('')
  const [cloudGithubToken, setCloudGithubToken] = useState('')

  // Creation state
  const [isCreating, setIsCreating] = useState(false)
  const [animationPhase, setAnimationPhase] = useState<'preparing' | 'creating' | 'ready' | 'error'>('preparing')
  const [animationProgress, setAnimationProgress] = useState(0)
  const [creationSuccess, setCreationSuccess] = useState(false)
  const [showLetsGo, setShowLetsGo] = useState(false)
  const [creationError, setCreationError] = useState('')
  // The agent was created but its PROGRAM did not start. Not a failure — the
  // agent exists — but the pane is a bare shell, so anything typed at it would
  // be executed by the shell rather than read (#426). Shown on the success
  // screen rather than swallowed.
  const [creationWarning, setCreationWarning] = useState('')
  // Where the agent's folder ended up, and anything to know about it (WSL)
  const [folderNotes, setFolderNotes] = useState<{ workingDirectory?: string; warnings?: string[]; windowsPath?: string } | null>(null)

  // Input state
  const [nameInput, setNameInput] = useState('')
  const [nameError, setNameError] = useState('')
  const [skillPlugins, setSkillPlugins] = useState<string[]>([])
  const [agentType, setAgentType] = useState<string>('simple')
  const { enabled: jarvisSupport } = useExperiment('jarvis-agents')
  const agentName = nameInput.trim()

  // The form starts filled in: this computer, run directly, its own folder. Typing a name and pressing Create is the fast path.
  const [initialized, setInitialized] = useState(false)
  useEffect(() => {
    if (hostsLoading || initialized) return
    setInitialized(true)
    const first = buildDeploymentOptions(hosts).find(o => o.group === 'local' && o.runtime === 'tmux' && o.available)
    if (first) {
      setSelectedDeployment(first)
      setHostId(first.hostId)
      setRuntime(first.runtime)
    } else {
      const selfHost = hosts.find(h => h.isSelf) || hosts[0]
      if (selfHost) setHostId(selfHost.id)
    }
  }, [hostsLoading, initialized, hosts])

  const handleDeploymentSelect = useCallback((option: DeploymentOption) => {
    if (!option.available) return
    setSelectedDeployment(option)
    setHostId(option.hostId)
    setRuntime(option.runtime)
  }, [])

  // --- Create agent ---
  const handleCreate = useCallback(async () => {
    if (!agentName) { setNameError(getT()('Give it a name')); return }
    if (!/^[a-zA-Z0-9_\-]+$/.test(agentName)) { setNameError(getT()('Only letters, numbers, dashes, and underscores')); return }
    setNameError('')
    setIsCreating(true)

    const personaName = getRandomAlias(agentName)
    const avatarUrl = getPreviewAvatarUrl(agentName)
    // The tool chosen in the summary. A container runs it by its command (claude, codex, gemini); a local agent is stored under its program name.
    const program = runtime === 'tmux' ? programForCreate(launch.selected) : launch.selected.command
    const chosenType = jarvisSupport && typesFor(runtime, agentTypes).some(type => type.name === agentType) && agentType !== 'simple' ? agentType : undefined

    try {
      if (runtime === 'ec2' || runtime === 'ecs') {
        const cloudPayload: Record<string, unknown> = {
          name: agentName,
          provider: runtime,
          label: personaName,
          avatar: avatarUrl,
          program,
          agentType: chosenType,
        }
        if (runtime === 'ecs' && cloudEcrImageOverride) cloudPayload.ecrImageUrl = cloudEcrImageOverride
        if (cloudAwsRegion !== 'us-east-1') cloudPayload.awsRegion = cloudAwsRegion
        if (cloudDomain) cloudPayload.domainName = cloudDomain
        if (runtime === 'ec2') {
          if (cloudSslEmail) cloudPayload.sslEmail = cloudSslEmail
          if (cloudKeyName) cloudPayload.keyName = cloudKeyName
          if (cloudInstanceType !== 't4g.small') cloudPayload.instanceType = cloudInstanceType
        }
        if (runtime === 'ecs') {
          if (cloudEcsCpu !== 512) cloudPayload.cpu = cloudEcsCpu
          if (cloudEcsMemory !== 1024) cloudPayload.memory = cloudEcsMemory
        }
        if (cloudAnthropicKey && launch.selected.kind === 'claude') cloudPayload.anthropicKey = cloudAnthropicKey
        if (cloudGithubToken) cloudPayload.githubToken = cloudGithubToken

        const response = await fetch('/api/agents/cloud/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cloudPayload),
        })
        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.message || data.error || getT()('Failed to create cloud agent'))
        }
      } else if (runtime === 'docker') {
        const dockerPayload: Record<string, unknown> = {
          name: agentName,
          agentType: chosenType,
          workingDirectory: workingDirectory || undefined,
          hostId: hostId || undefined,
          program,
          label: personaName,
          avatar: avatarUrl,
        }

        // How freely it acts is part of the tool choice now, so it is sent whether or not Advanced is open.
        if (launch.modes.length > 0 && launch.permissionMode !== 'supervised') dockerPayload.permissionMode = launch.permissionMode

        if (showAdvanced) {
          if (dockerCpus !== 2) dockerPayload.cpus = dockerCpus
          if (dockerMemory !== '4g') dockerPayload.memory = dockerMemory
          if (dockerMounts.length > 0) dockerPayload.mounts = dockerMounts
          if (dockerEnvVars.length > 0) {
            const extraEnv: Record<string, string> = {}
            dockerEnvVars.forEach(e => { if (e.key && e.value) extraEnv[e.key] = e.value })
            if (Object.keys(extraEnv).length > 0) dockerPayload.extraEnv = extraEnv
          }
          if (dockerOnWake || dockerOnHibernate) {
            const hooks: Record<string, string> = {}
            if (dockerOnWake) hooks['on-wake'] = dockerOnWake
            if (dockerOnHibernate) hooks['on-hibernate'] = dockerOnHibernate
            dockerPayload.hooks = hooks
          }
          if (dockerGithubToken) dockerPayload.githubToken = dockerGithubToken
          if (dockerMeshAware) dockerPayload.meshAware = true
          if (dockerAutoRemove) dockerPayload.autoRemove = true
        }

        const response = await fetch('/api/agents/docker/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(dockerPayload),
        })
        if (!response.ok) {
          const data = await response.json()
          throw new Error(data.message || data.error || getT()('Failed to create Docker agent'))
        }
      } else {
        const response = await fetch('/api/sessions/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: agentName,
            workingDirectory: workingDirectory || undefined,
            hostId: hostId || undefined,
            label: personaName,
            avatar: avatarUrl,
            program,
            // Sent only for a tool that has them; the server drops anything the tool cannot honour.
            permissionMode: launch.modes.length > 0 ? launch.permissionMode : undefined,
            launchOptions: launch.decls.length > 0 ? launch.clean : undefined,
            credential: launch.selected.kind === 'claude' && credential ? credential : undefined,
            agentType: chosenType,
          }),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(data.message || data.error || getT()('Failed to create agent'))
        }
        if (skillPlugins.length > 0 && data?.agentId) {
          const picked = await fetch(`/api/agents/${data.agentId}/skills/install`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ plugins: skillPlugins }),
          }).then(r => r.json()).catch(() => null)
          const failedPlugins = (picked?.results || []).filter((r: { installed: boolean }) => !r.installed)
          if (!picked || failedPlugins.length > 0) {
            setCreationWarning(getT()('The agent was created, but {skills} did not install. Add them from its profile.', { skills: picked ? failedPlugins.map((r: { plugin: string; error?: string }) => `${r.plugin}${r.error ? ` (${r.error})` : ''}`).join(', ') : getT()('its skills') }))
          }
        }
        if (data?.programStarted === false && data?.programError) {
          setCreationWarning(data.programError)
        }
        if (data?.warnings?.length || data?.windowsPath) {
          setFolderNotes({ workingDirectory: data.workingDirectory, warnings: data.warnings, windowsPath: data.windowsPath })
        }
      }
      setCreationSuccess(true)
    } catch (err) {
      setCreationError(err instanceof Error ? err.message : getT()('Failed to create agent'))
      setAnimationPhase('error')
      setIsCreating(false)
    }
  }, [agentName, workingDirectory, hostId, runtime, showAdvanced, dockerCpus, dockerMemory, dockerMounts, dockerEnvVars, dockerOnWake, dockerOnHibernate, dockerGithubToken, dockerMeshAware, dockerAutoRemove, cloudEcrImageOverride, cloudDomain, cloudSslEmail, cloudKeyName, cloudAwsRegion, cloudInstanceType, cloudEcsCpu, cloudEcsMemory, cloudAnthropicKey, cloudGithubToken, launch, credential, skillPlugins])

  // Animation timer
  const isCloudRuntime = runtime === 'ec2' || runtime === 'ecs'

  useEffect(() => {
    if (!isCreating) return
    setAnimationPhase('preparing')
    setAnimationProgress(5)

    if (!isCloudRuntime) {
      const timers = [
        setTimeout(() => setAnimationProgress(12), 500),
        setTimeout(() => setAnimationProgress(20), 1000),
        setTimeout(() => setAnimationProgress(28), 1800),
        setTimeout(() => { setAnimationPhase('creating'); setAnimationProgress(35) }, 2500),
        setTimeout(() => setAnimationProgress(45), 3200),
        setTimeout(() => setAnimationProgress(55), 3900),
        setTimeout(() => setAnimationProgress(65), 4600),
        setTimeout(() => setAnimationProgress(78), 5300),
        setTimeout(() => setAnimationProgress(90), 6000),
        setTimeout(() => { setAnimationPhase('ready'); setAnimationProgress(100) }, 6500),
        setTimeout(() => { if (creationSuccess) setShowLetsGo(true) }, 8000),
      ]
      return () => timers.forEach(clearTimeout)
    } else {
      const timers = [
        setTimeout(() => setAnimationProgress(8), 2000),
        setTimeout(() => { setAnimationPhase('creating'); setAnimationProgress(15) }, 5000),
        setTimeout(() => setAnimationProgress(22), 15000),
        setTimeout(() => setAnimationProgress(30), 30000),
        setTimeout(() => setAnimationProgress(40), 60000),
        setTimeout(() => setAnimationProgress(50), 90000),
        setTimeout(() => setAnimationProgress(60), 120000),
        setTimeout(() => setAnimationProgress(70), 180000),
        setTimeout(() => setAnimationProgress(78), 240000),
        setTimeout(() => setAnimationProgress(85), 300000),
      ]
      return () => timers.forEach(clearTimeout)
    }
  }, [isCreating, creationSuccess, isCloudRuntime])

  // Snap to complete on success
  useEffect(() => {
    if (creationSuccess && animationPhase !== 'ready') {
      setAnimationPhase('ready')
      setAnimationProgress(100)
      const timer = setTimeout(() => setShowLetsGo(true), 1500)
      return () => clearTimeout(timer)
    }
  }, [creationSuccess, animationPhase])

  // Computed
  const deploymentOptions = buildDeploymentOptions(hosts)

  // --- Render ---
  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4" onClick={isCreating ? undefined : onClose}>
      <div
        className="bg-gray-900 rounded-xl w-full max-w-3xl shadow-2xl border border-gray-700 overflow-hidden flex flex-col"
        style={{ maxHeight: '85vh' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-700/50">
          <h3 className="text-base font-semibold text-gray-100">{t('New Agent')}</h3>
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-gray-800 text-gray-400 hover:text-gray-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Left (robot) + Right (chat) */}
        <div className="flex flex-1 min-h-0">
          {/* Left panel - Robot avatar (hidden on mobile) */}
          <div className="hidden md:flex w-[45%] items-center justify-center bg-gray-950/60 p-6 relative overflow-hidden">
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="w-56 h-56 rounded-full bg-blue-500/10 blur-3xl" />
            </div>
            <div className="relative">
              <motion.div
                className="absolute -inset-3 rounded-full bg-gradient-to-br from-blue-500/30 via-purple-500/20 to-cyan-500/30 blur-md"
                animate={{ opacity: [0.4, 0.7, 0.4], scale: [0.98, 1.02, 0.98] }}
                transition={{ duration: 3, repeat: Infinity, ease: 'easeInOut' }}
              />
              <img
                src={robotAvatarUrl}
                alt={t('Robot assistant')}
                className="w-44 h-44 rounded-full object-cover ring-2 ring-blue-500/40 relative z-10"
              />
            </div>
          </div>

          {/* Right panel - Chat */}
          <div className="flex-1 flex flex-col min-h-0 min-w-0">
            {hostsLoading ? (
              <div className="flex-1 flex items-center justify-center p-6">
                <div className="text-center">
                  <div className="w-8 h-8 border-2 border-blue-500/30 border-t-blue-500 rounded-full animate-spin mx-auto mb-3" />
                  <p className="text-sm text-gray-400">{t('Preparing...')}</p>
                </div>
              </div>
            ) : isCreating ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6">
                <div className="text-center mb-2">
                  <h3 className="text-lg font-semibold text-gray-100">
                    {animationPhase === 'ready' ? t('Your Agent is Ready!') : t('Creating Your Agent')}
                  </h3>
                  {animationPhase !== 'ready' && <p className="text-sm text-gray-400">{agentName}</p>}
                </div>
                <CreateAgentAnimation
                  phase={animationPhase}
                  agentName={agentName}
                  agentAlias={getRandomAlias(agentName)}
                  avatarUrl={getPreviewAvatarUrl(agentName)}
                  progress={animationProgress}
                  showNextSteps={showLetsGo}
                />
                {showLetsGo && (
                  <div className="mt-6 flex justify-center">
                    <button
                      onClick={onComplete}
                      className="px-8 py-3 bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 text-white font-semibold rounded-xl shadow-lg shadow-green-500/25 hover:shadow-green-500/40 transition-all duration-300 transform hover:scale-105 flex items-center gap-2"
                    >
                      {t("Let's Go!")}
                    </button>
                  </div>
                )}
                {folderNotes && (
                  <div className="mt-4 mx-auto max-w-md rounded-xl border border-gray-700 bg-gray-800/60 p-4 text-left space-y-2">
                    {folderNotes.warnings?.map((w, i) => (
                      <p key={i} className="text-amber-200/90 text-xs leading-relaxed">{w}</p>
                    ))}
                    {folderNotes.windowsPath && (
                      <div className="text-xs text-gray-300">
                        <p className="text-gray-400 mb-1">{t("Its files, from Windows (paste into File Explorer's address bar):")}</p>
                        <div className="flex items-center gap-2">
                          <code className="font-mono text-gray-200 bg-gray-900/70 rounded px-2 py-1 truncate">{folderNotes.windowsPath}</code>
                          <button
                            onClick={() => copyText(folderNotes.windowsPath || '').catch(() => {})}
                            className="px-2 py-1 rounded bg-gray-700 hover:bg-gray-600 text-gray-200 flex-shrink-0"
                          >{t('Copy')}</button>
                        </div>
                        <p className="text-gray-500 mt-1">{rich(t("Or, in the agent's terminal, run {code} to open it in VS Code."), { code: <code className="font-mono">code .</code> })}</p>
                      </div>
                    )}
                  </div>
                )}
                {creationWarning && (
                  <div className="mt-4 mx-auto max-w-md rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-left">
                    <p className="text-amber-300 text-sm font-semibold mb-1">
                      {t('Created, but the program did not start')}
                    </p>
                    <p className="text-amber-200/80 text-xs leading-relaxed">{serverText(creationWarning)}</p>
                    <p className="text-amber-200/60 text-xs mt-2">
                      {t('The agent exists, but its terminal is sitting at a shell prompt — messages sent to it now would be run as shell commands, not read.')}
                    </p>
                  </div>
                )}
                {creationError && (
                  <div className="mt-4 text-center">
                    <p className="text-red-400 text-sm mb-3">{serverText(creationError)}</p>
                    <button
                      onClick={() => {
                        setIsCreating(false)
                        setCreationError('')
                      }}
                      className="px-4 py-2 text-sm bg-gray-800 text-gray-200 rounded-lg hover:bg-gray-700 transition-colors"
                    >
                      {t('Go Back')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <CreateForm
                nameInput={nameInput}
                nameError={nameError}
                onNameChange={(v) => { setNameInput(v); setNameError('') }}
                onCreate={handleCreate}
                workingDirectory={workingDirectory}
                onDirectoryChange={setWorkingDirectory}
                hosts={hosts}
                hostId={hostId}
                deploymentOptions={deploymentOptions}
                selectedDeployment={selectedDeployment}
                onDeploymentSelect={handleDeploymentSelect}
                skillPlugins={skillPlugins}
                onSkillPluginsChange={setSkillPlugins}
                agentType={jarvisSupport ? agentType : null}
                agentTypes={agentTypes}
                onAgentTypeChange={setAgentType}
                state={{
                  agentName, workingDirectory, hostId, runtime, selectedDeployment,
                  showAdvanced, setShowAdvanced,
                  dockerCpus, setDockerCpus, dockerMemory, setDockerMemory,
                  dockerMounts, setDockerMounts, dockerEnvVars, setDockerEnvVars,
                  dockerOnWake, setDockerOnWake, dockerOnHibernate, setDockerOnHibernate,
                  dockerGithubToken, setDockerGithubToken,
                  dockerMeshAware, setDockerMeshAware,
                  dockerAutoRemove, setDockerAutoRemove,
                  cloudEcrImageOverride, setCloudEcrImageOverride,
                  cloudDomain, setCloudDomain, cloudSslEmail, setCloudSslEmail,
                  cloudKeyName, setCloudKeyName, cloudAwsRegion, setCloudAwsRegion,
                  cloudInstanceType, setCloudInstanceType,
                  cloudEcsCpu, setCloudEcsCpu, cloudEcsMemory, setCloudEcsMemory,
                  cloudAnthropicKey, setCloudAnthropicKey, cloudGithubToken, setCloudGithubToken,
                  launch, credential, setCredential,
                }}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// --- Chat Bubble ---

interface BubbleState {
  agentName: string
  workingDirectory: string
  hostId: string
  runtime: Runtime
  selectedDeployment: DeploymentOption | null
  showAdvanced: boolean
  setShowAdvanced: (v: boolean) => void
  dockerCpus: number; setDockerCpus: (v: number) => void
  dockerMemory: string; setDockerMemory: (v: string) => void
  dockerMounts: DockerMount[]; setDockerMounts: (v: DockerMount[]) => void
  dockerEnvVars: DockerEnvVar[]; setDockerEnvVars: (v: DockerEnvVar[]) => void
  dockerOnWake: string; setDockerOnWake: (v: string) => void
  dockerOnHibernate: string; setDockerOnHibernate: (v: string) => void
  dockerGithubToken: string; setDockerGithubToken: (v: string) => void
  launch: LaunchChoice
  credential: AgentCredential | null
  setCredential: (c: AgentCredential | null) => void
  dockerMeshAware: boolean; setDockerMeshAware: (v: boolean) => void
  dockerAutoRemove: boolean; setDockerAutoRemove: (v: boolean) => void
  cloudEcrImageOverride: string; setCloudEcrImageOverride: (v: string) => void
  cloudDomain: string; setCloudDomain: (v: string) => void
  cloudSslEmail: string; setCloudSslEmail: (v: string) => void
  cloudKeyName: string; setCloudKeyName: (v: string) => void
  cloudAwsRegion: string; setCloudAwsRegion: (v: string) => void
  cloudInstanceType: string; setCloudInstanceType: (v: string) => void
  cloudEcsCpu: number; setCloudEcsCpu: (v: number) => void
  cloudEcsMemory: number; setCloudEcsMemory: (v: number) => void
  cloudAnthropicKey: string; setCloudAnthropicKey: (v: string) => void
  cloudGithubToken: string; setCloudGithubToken: (v: string) => void
}

// --- Widgets ---

function DeploymentPicker({
  options,
  onSelect,
  selectedId,
}: {
  options: DeploymentOption[]
  onSelect: (opt: DeploymentOption) => void
  selectedId?: string
}) {
  const t = useT()
  const localOptions = options.filter(o => o.group === 'local')
  const meshOptions = options.filter(o => o.group === 'mesh')
  const cloudOptions = options.filter(o => o.group === 'cloud')

  return (
    <div className="space-y-3">
      {/* LOCAL */}
      <DeploymentGroup
        title={t('LOCAL')}
        icon={<Monitor className="w-3.5 h-3.5" />}
        options={localOptions}
        onSelect={onSelect}
        selectedId={selectedId}
      />

      {/* MESH SERVERS */}
      {meshOptions.length > 0 && (
        <DeploymentGroup
          title={t('MESH SERVERS')}
          icon={<Server className="w-3.5 h-3.5" />}
          options={meshOptions}
          onSelect={onSelect}
        selectedId={selectedId}
        />
      )}

      {/* CLOUD */}
      <DeploymentGroup
        title={t('CLOUD')}
        icon={<Cloud className="w-3.5 h-3.5" />}
        options={cloudOptions}
        onSelect={onSelect}
        selectedId={selectedId}
      />
    </div>
  )
}

function DeploymentGroup({
  title,
  icon,
  options,
  onSelect,
  selectedId,
}: {
  title: string
  icon: React.ReactNode
  options: DeploymentOption[]
  onSelect: (opt: DeploymentOption) => void
  selectedId?: string
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 mb-1.5">
        <span className="text-gray-500">{icon}</span>
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">{title}</span>
      </div>
      <div className="space-y-1">
        {options.map(opt => (
          <button
            key={opt.id}
            onClick={() => opt.available && onSelect(opt)}
            disabled={!opt.available}
            className={`w-full text-left px-3 py-2 rounded-lg border text-sm transition-all ${
              opt.id === selectedId
                ? 'bg-blue-500/10 border-blue-500 cursor-pointer'
                : opt.available
                ? 'bg-gray-800/60 border-gray-700 hover:border-blue-500/50 hover:bg-gray-800 cursor-pointer'
                : 'bg-gray-800/20 border-gray-800 opacity-50 cursor-not-allowed'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {opt.runtime === 'docker' && <Box className="w-3.5 h-3.5 text-blue-400 flex-shrink-0" />}
                <span className={`font-medium ${opt.available ? 'text-gray-200' : 'text-gray-500'}`}>
                  {opt.label}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {opt.hostOnline !== undefined && (
                  opt.hostOnline
                    ? <Wifi className="w-3 h-3 text-green-500" />
                    : <WifiOff className="w-3 h-3 text-red-400" />
                )}
                {!opt.available && <Lock className="w-3 h-3 text-gray-600" />}
              </div>
            </div>
            {opt.available ? (
              <div className="text-xs text-gray-500 mt-0.5">{opt.description}</div>
            ) : (
              <div className="text-xs text-amber-500/70 mt-0.5">{opt.reason}</div>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h4 className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1.5">{title}</h4>
      {children}
    </section>
  )
}

/**
 * The whole create flow on one page: a name, where it works, where it runs, then what runs it and the Create button.
 * Everything is pre-filled (this computer, run directly, its own folder, Claude Code, Careful), so the fast path is to
 * type a name and press Create; "Change" opens the other choices.
 */
function CreateForm({
  nameInput, nameError, onNameChange, onCreate, workingDirectory, onDirectoryChange,
  hosts, hostId, deploymentOptions, selectedDeployment, onDeploymentSelect, skillPlugins, onSkillPluginsChange, agentType, agentTypes, onAgentTypeChange, state,
}: {
  nameInput: string
  nameError: string
  onNameChange: (v: string) => void
  onCreate: () => void
  workingDirectory: string
  onDirectoryChange: (v: string) => void
  hosts: Host[]
  hostId: string
  deploymentOptions: DeploymentOption[]
  selectedDeployment: DeploymentOption | null
  onDeploymentSelect: (opt: DeploymentOption) => void
  skillPlugins: string[]
  onSkillPluginsChange: (refs: string[]) => void
  agentType: string | null // null: Jarvis agent support is off in this browser
  agentTypes: AgentTypeInfo[] // the target host's types (GET /api/agent-types)
  onAgentTypeChange: (t: string) => void
  state: BubbleState
}) {
  const t = useT()
  const [showFolder, setShowFolder] = useState(false)
  const [showWhere, setShowWhere] = useState(false)
  const [showSkills, setShowSkills] = useState(false)
  const isCloud = state.runtime === 'ec2' || state.runtime === 'ecs'
  const host = hosts.find(h => h.id === hostId)
  const remoteHostId = host && !host.isSelf ? host.id : undefined
  const name = nameInput.trim()

  return (
    <>
    <div className="flex-1 overflow-y-auto p-4 space-y-4" data-testid="create-form">
      <FormSection title={t('Name')}>
        <input
          type="text"
          value={nameInput}
          onChange={(e) => onNameChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onCreate() }}
          placeholder="my-agent"
          autoFocus
          data-testid="create-name"
          className="w-full px-3 py-2 bg-gray-800 border border-gray-600 rounded-lg text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50"
        />
        {nameError
          ? <p className="text-xs text-red-400 mt-1">{nameError}</p>
          : <p className="text-xs text-gray-500 mt-1">{t('Letters, numbers, dashes, and underscores only')}</p>}
      </FormSection>

      {agentType && (
        <FormSection title={t('Type')}>
          <div className="grid grid-cols-3 gap-2" data-testid="create-type">
            {typesFor(state.runtime, agentTypes).map(({ name: id, label, description }) => (
              <button
                key={id}
                type="button"
                onClick={() => onAgentTypeChange(id)}
                aria-pressed={(typesFor(state.runtime, agentTypes).some(t => t.name === agentType) ? agentType : 'simple') === id}
                className={`text-left px-3 py-2 rounded-lg border text-sm ${(typesFor(state.runtime, agentTypes).some(t => t.name === agentType) ? agentType : 'simple') === id ? 'border-blue-500 bg-blue-500/10 text-gray-100' : 'border-gray-700 bg-gray-800 text-gray-300 hover:border-gray-500'}`}
              >
                <span className="block font-medium">{label}</span>
                <span className="block text-xs text-gray-500">{description}</span>
              </button>
            ))}
          </div>
        </FormSection>
      )}

      {!isCloud && (
        <FormSection title={t('Where it works')}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-gray-200 truncate" data-testid="create-folder">
              {workingDirectory || `~/agents/${name || '<name>'}`}
              {!workingDirectory && <span className="text-gray-500">{' '}{t('(its own folder)')}</span>}
            </span>
            <button
              type="button"
              onClick={() => { if (showFolder && workingDirectory) onDirectoryChange(''); setShowFolder(!showFolder) }}
              className="text-xs text-blue-400 hover:text-blue-300 flex-shrink-0"
            >
              {showFolder ? t('Use its own folder') : t('Change')}
            </button>
          </div>
          {showFolder && (
            <div className="mt-2">
              <DirectoryPicker value={workingDirectory} onChange={onDirectoryChange} hostId={remoteHostId} />
            </div>
          )}
        </FormSection>
      )}

      <FormSection title={t('Where it runs')}>
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="text-gray-200 truncate" data-testid="create-where">
            {selectedDeployment?.label || t('Choose where it runs')}
            {selectedDeployment && <span className="text-gray-500"> · {selectedDeployment.description}</span>}
          </span>
          <button type="button" onClick={() => setShowWhere(!showWhere)} className="text-xs text-blue-400 hover:text-blue-300 flex-shrink-0">
            {showWhere ? t('Done') : t('Change')}
          </button>
        </div>
        {showWhere && (
          <div className="mt-2">
            <DeploymentPicker options={deploymentOptions} onSelect={(o) => { onDeploymentSelect(o); setShowWhere(false) }} selectedId={selectedDeployment?.id} />
          </div>
        )}
      </FormSection>

      <FormSection title={t('What runs it')}>
        <LaunchSection state={state} hosts={hosts} />
      </FormSection>

      {/* Plugins install into the agent's folder on this computer, for Claude Code */}
      {state.runtime === 'tmux' && !remoteHostId && state.launch.selected.kind === 'claude' && (
        <FormSection title={t('Skills (optional)')}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-gray-200 truncate" data-testid="create-skills">
              {skillPlugins.length === 0
                ? <span className="text-gray-500">{t('None')}</span>
                : skillPlugins.map(r => r.split('@')[0]).join(', ')}
            </span>
            <button type="button" onClick={() => setShowSkills(!showSkills)} className="text-xs text-blue-400 hover:text-blue-300 flex-shrink-0">
              {showSkills ? t('Done') : skillPlugins.length === 0 ? t('Add') : t('Change')}
            </button>
          </div>
          {showSkills && (
            <div className="mt-2">
              <PluginPicker selected={skillPlugins} onChange={onSkillPluginsChange} />
              <p className="text-[11px] text-gray-500 mt-2">{t('Installed for this agent only, in its folder. Plugins can include hooks that run in its sessions.')}</p>
            </div>
          )}
        </FormSection>
      )}
    </div>
    <CreateFooter state={state} hosts={hosts} onCreate={onCreate} skillPlugins={skillPlugins} />
    </>
  )
}

const RUNTIME_LABEL: Record<Runtime, string> = {
  tmux: msg('Direct (tmux)'),
  docker: msg('Docker container'),
  ec2: 'AWS EC2 (dedicated)',
  ecs: 'AWS ECS Fargate (serverless)',
}

/** The pinned bottom of the form: one sentence saying what will be created, and the Create button. */
function CreateFooter({ state, hosts, onCreate, skillPlugins }: { state: BubbleState; hosts: Host[]; onCreate: () => void; skillPlugins: string[] }) {
  const t = useT()
  const host = hosts.find(h => h.id === state.hostId)
  const isCloud = state.runtime === 'ec2' || state.runtime === 'ecs'
  const isEc2MissingRequired = state.runtime === 'ec2' && (!state.cloudDomain || !state.cloudSslEmail || !state.cloudKeyName)
  const who = state.agentName || t('Your agent')
  const where = host?.isSelf ? t('this computer') : (host?.name || state.hostId || t('this computer'))
  const folder = state.workingDirectory || `~/agents/${state.agentName || '<name>'}`
  const how = state.launch.modes.length > 0 && !isCloud ? `, ${t(MODE_SUMMARY[state.launch.permissionMode])}` : ''
  const reviewText = isCloud
    ? t('{who} will run {name}, deployed to AWS ({runtime}).', { who, name: state.launch.selected.name, runtime: t(RUNTIME_LABEL[state.runtime]) })
    : state.runtime === 'docker'
      ? t('{who} will run {name}{how}, in {folder}, in a Docker container on {where}.', { who, name: state.launch.selected.name, how, folder, where })
      : t('{who} will run {name}{how}, in {folder} on {where}{skills}.', { who, name: state.launch.selected.name, how, folder, where, skills: skillPlugins.length > 0 ? t.n(skillPlugins.length, ', with the skill {names}', ', with the skills {names}', { names: skillPlugins.map(r => r.split('@')[0]).join(', ') }) : '' })
  const disabled = isEc2MissingRequired || !state.agentName

  return (
    <div className="px-4 py-3 border-t border-gray-700/50 bg-gray-900">
      <p className="text-xs text-gray-400 leading-relaxed mb-2" data-testid="create-review">{reviewText}</p>
      <button
        onClick={onCreate}
        disabled={disabled}
        data-testid="create-submit"
        className={`w-full px-4 py-2.5 text-white font-semibold rounded-lg shadow-lg transition-all duration-300 text-sm ${
          disabled
            ? 'bg-gray-600 cursor-not-allowed shadow-none'
            : 'bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700 shadow-green-500/25 hover:shadow-green-500/40'
        }`}
      >
        {isCloud ? t('Deploy to AWS!') : t('Create Agent!')}
      </button>
    </div>
  )
}

/** What runs it: the launch choice for a local agent, plus the Docker and AWS options. */
function LaunchSection({ state, hosts }: { state: BubbleState; hosts: Host[] }) {
  const t = useT()
  const host = hosts.find(h => h.id === state.hostId)

  return (
    <div className="rounded-xl bg-gray-800/60 border border-gray-700 p-4 space-y-2.5">
      {state.runtime === 'tmux' ? (
        <div data-testid="create-launch-choice">
          <LaunchChoicePanel c={state.launch} displayName={state.agentName || t('your agent')} compact creating hostUrl={host && !host.isSelf ? host.url : undefined} />
          {state.launch.preview && (
            <p className="mt-2 text-[11px] text-gray-500 break-all" data-testid="create-preview">
              {rich(t('Will run: {code}'), { code: <code className="text-gray-300 font-mono">{state.launch.preview}</code> })}
            </p>
          )}
          {state.launch.selected.kind === 'claude' && (
            <div className="mt-3" data-testid="create-credential">
              <AgentCredentialSection baseUrl={host && !host.isSelf ? host.url : ''} value={state.credential} onChange={state.setCredential} />
            </div>
          )}
        </div>
      ) : (
        <div data-testid="create-launch-choice">
          <LaunchChoicePanel
            c={state.launch}
            displayName={state.agentName || t('your agent')}
            compact
            onlyTools={CONTAINER_TOOL_IDS}
            hideFreedom={state.runtime !== 'docker'}
            note={state.runtime === 'docker'
              ? t('The container image has Claude Code, Codex CLI and Gemini CLI installed.')
              : t('The server installs the tool you choose when it is set up.')}
          />
        </div>
      )}

      {/* Advanced options — collapsible */}
      {(state.runtime === 'docker' || state.runtime === 'ec2' || state.runtime === 'ecs') && (
        <div className="border-t border-gray-700/50 pt-2">
          <button
            onClick={() => state.setShowAdvanced(!state.showAdvanced)}
            className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-200 transition-colors w-full"
          >
            <ChevronRight className={`w-3 h-3 transition-transform ${state.showAdvanced ? 'rotate-90' : ''}`} />
            {t('Advanced Options')}
          </button>

          {state.showAdvanced && (
            <div className="mt-2 space-y-3 text-sm">
              {/* Docker advanced */}
              {state.runtime === 'docker' && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs text-gray-400">{t('CPUs')}</label>
                      <select value={state.dockerCpus} onChange={(e) => state.setDockerCpus(Number(e.target.value))} className="w-full mt-0.5 px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500">
                        {[1, 2, 4, 8].map(n => <option key={n} value={n}>{t.n(n, '{n} CPU', '{n} CPUs')}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="text-xs text-gray-400">{t('Memory')}</label>
                      <select value={state.dockerMemory} onChange={(e) => state.setDockerMemory(e.target.value)} className="w-full mt-0.5 px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500">
                        {['1g', '2g', '4g', '8g', '16g'].map(m => <option key={m} value={m}>{m.toUpperCase()}</option>)}
                      </select>
                    </div>
                  </div>

                  {/* Mounts */}
                  <div className="space-y-1.5">
                    <label className="text-xs text-gray-500 font-medium">{t('Bind Mounts')}</label>
                    {state.dockerMounts.map((mount, i) => (
                      <div key={i} className="flex gap-1 items-center">
                        <input type="text" value={mount.hostPath} onChange={(e) => { const u = [...state.dockerMounts]; u[i] = { ...u[i], hostPath: e.target.value }; state.setDockerMounts(u) }} placeholder="/host/path" className="flex-1 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                        <span className="text-gray-600 text-xs">:</span>
                        <input type="text" value={mount.containerPath} onChange={(e) => { const u = [...state.dockerMounts]; u[i] = { ...u[i], containerPath: e.target.value }; state.setDockerMounts(u) }} placeholder="/container/path" className="flex-1 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                        <button onClick={() => state.setDockerMounts(state.dockerMounts.filter((_, j) => j !== i))} className="text-gray-500 hover:text-red-400 text-xs px-1"><X className="w-3 h-3" /></button>
                      </div>
                    ))}
                    <button onClick={() => state.setDockerMounts([...state.dockerMounts, { hostPath: '', containerPath: '', readOnly: false }])} className="text-xs text-blue-400 hover:text-blue-300 transition-colors">{t('+ Add mount')}</button>
                  </div>

                  {/* Env vars */}
                  <div className="space-y-1.5">
                    <label className="text-xs text-gray-500 font-medium">{t('Environment Variables')}</label>
                    {state.dockerEnvVars.map((env, i) => (
                      <div key={i} className="flex gap-1 items-center">
                        <input type="text" value={env.key} onChange={(e) => { const u = [...state.dockerEnvVars]; u[i] = { ...u[i], key: e.target.value }; state.setDockerEnvVars(u) }} placeholder="KEY" className="w-28 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500 font-mono" />
                        <span className="text-gray-600 text-xs">=</span>
                        <input type="text" value={env.value} onChange={(e) => { const u = [...state.dockerEnvVars]; u[i] = { ...u[i], value: e.target.value }; state.setDockerEnvVars(u) }} placeholder={t('value')} className="flex-1 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                        <button onClick={() => state.setDockerEnvVars(state.dockerEnvVars.filter((_, j) => j !== i))} className="text-gray-500 hover:text-red-400 text-xs px-1"><X className="w-3 h-3" /></button>
                      </div>
                    ))}
                    <button onClick={() => state.setDockerEnvVars([...state.dockerEnvVars, { key: '', value: '' }])} className="text-xs text-blue-400 hover:text-blue-300 transition-colors">{t('+ Add variable')}</button>
                  </div>

                  {/* Toggles */}
                  <div className="space-y-1">
                    <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
                      <input type="checkbox" checked={state.dockerMeshAware} onChange={(e) => state.setDockerMeshAware(e.target.checked)} className="rounded border-gray-600" />
                      {t('Mesh networking')}
                    </label>
                    <label className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
                      <input type="checkbox" checked={state.dockerAutoRemove} onChange={(e) => state.setDockerAutoRemove(e.target.checked)} className="rounded border-gray-600" />
                      {t('Auto-remove container on delete')}
                    </label>
                  </div>
                </>
              )}

              {/* EC2 required fields */}
              {state.runtime === 'ec2' && (
                <>
                  <div className="space-y-1">
                    <label className="text-xs text-gray-500 font-medium">{t('Domain *')}</label>
                    <input type="text" value={state.cloudDomain} onChange={(e) => state.setCloudDomain(e.target.value)} placeholder="agent.example.com" className="w-full px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-xs text-gray-400">{t('SSL Email *')}</label>
                      <input type="text" value={state.cloudSslEmail} onChange={(e) => state.setCloudSslEmail(e.target.value)} placeholder="admin@example.com" className="w-full mt-0.5 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>
                    <div>
                      <label className="text-xs text-gray-400">{t('SSH Key Name *')}</label>
                      <input type="text" value={state.cloudKeyName} onChange={(e) => state.setCloudKeyName(e.target.value)} placeholder="my-key" className="w-full mt-0.5 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>
                  </div>
                  <div>
                    <label className="text-xs text-gray-400">{t('Instance Type')}</label>
                    <select value={state.cloudInstanceType} onChange={(e) => state.setCloudInstanceType(e.target.value)} className="w-full mt-0.5 px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500">
                      {['t4g.micro', 't4g.small', 't4g.medium', 't4g.large', 't4g.xlarge'].map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                </>
              )}

              {/* ECS options */}
              {state.runtime === 'ecs' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs text-gray-400">{t('CPU (Fargate units)')}</label>
                    <select value={state.cloudEcsCpu} onChange={(e) => state.setCloudEcsCpu(Number(e.target.value))} className="w-full mt-0.5 px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500">
                      {[256, 512, 1024, 2048, 4096].map(n => <option key={n} value={n}>{t('{n} ({n2} vCPU)', { n, n2: n / 1024 })}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-gray-400">{t('Memory (MB)')}</label>
                    <select value={state.cloudEcsMemory} onChange={(e) => state.setCloudEcsMemory(Number(e.target.value))} className="w-full mt-0.5 px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500">
                      {[512, 1024, 2048, 4096, 8192].map(n => <option key={n} value={n}>{t('{n} MB', { n })}</option>)}
                    </select>
                  </div>
                </div>
              )}

              {/* Cloud shared: Region + API keys */}
              {(state.runtime === 'ec2' || state.runtime === 'ecs') && (
                <>
                  <div>
                    <label className="text-xs text-gray-400">{t('AWS Region')}</label>
                    <select value={state.cloudAwsRegion} onChange={(e) => state.setCloudAwsRegion(e.target.value)} className="w-full mt-0.5 px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500">
                      {['us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-southeast-1'].map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs text-gray-500 font-medium">{t('API Keys (optional)')}</label>
                    {state.launch.selected.kind === 'claude' && <div>
                      <label className="text-xs text-gray-400">{t('Anthropic API Key')}</label>
                      <input type="password" value={state.cloudAnthropicKey} onChange={(e) => state.setCloudAnthropicKey(e.target.value)} placeholder="sk-ant-..." className="w-full mt-0.5 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>}
                    <div>
                      <label className="text-xs text-gray-400">{t('GitHub Token')}</label>
                      <input type="password" value={state.cloudGithubToken} onChange={(e) => state.setCloudGithubToken(e.target.value)} placeholder="ghp_..." className="w-full mt-0.5 px-2 py-1 bg-gray-900 border border-gray-600 rounded text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

    </div>
  )
}
