'use client'

import { useState, useEffect } from 'react'
import { QrCode, Server, Plus, Trash2, Edit2, CheckCircle, X, AlertCircle, Loader2, ArrowUpCircle, Package, Users, Wifi, RefreshCw, Link2, Building2, Shield, ShieldCheck, ShieldAlert, ShieldOff } from 'lucide-react'
import type { Host } from '@/types/host'
import { isRemoteHost, isSelfHost } from '@/lib/host-kind'
import localVersion from '@/version.json'
import ConnectPhoneDialog from '@/components/ConnectPhoneDialog'
import HostCapabilitiesRow from '@/components/settings/HostCapabilitiesRow'
import type { HostCapabilities } from '@/lib/host-capabilities'
import { useT, getT, msg, rich } from '@/lib/i18n'
import { serverText } from '@/lib/server-text'

interface OrganizationInfo {
  organization: string | null
  setAt: string | null
  setBy: string | null
  isSet: boolean
}

interface SyncResult {
  localAdd: boolean
  backRegistered: boolean
  peersExchanged: number
  peersShared: number
  errors: string[]
}

/**
 * Compare two semver-like version strings
 * Returns: -1 if a < b, 0 if a === b, 1 if a > b
 */
function compareVersions(a: string, b: string): number {
  const partsA = a.split('.').map(Number)
  const partsB = b.split('.').map(Number)

  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const numA = partsA[i] || 0
    const numB = partsB[i] || 0
    if (numA < numB) return -1
    if (numA > numB) return 1
  }
  return 0
}


const TRANSPORT_LABEL: Record<string, string> = {
  https: msg('HTTPS (encrypted)'),
  tailscale: msg('Tailscale (encrypted)'),
  loopback: msg('this machine only'),
  http: msg('plain HTTP (not encrypted)'),
}

/** The access model of one host, in words (docs/ACCESS-MODES.md). `asks` is what its health check found. */
function accessModel(host: Host, online: boolean, asks?: { needsToken?: boolean; needsHttps?: boolean }) {
  const t = getT()
  const over = t(TRANSPORT_LABEL[host.transport || 'http'])
  if (host.isSelf) {
    const a = host.access
    if (!a) return { kind: 'unknown' as const, title: t('Access model not known'), lines: [t('This AI Maestro did not report its access gate.')] }
    if (!a.token) return { kind: 'open' as const, title: t('Open: no access token'), lines: [
      t('No access token is set on this host. Anyone who can reach it on the network can use it.'),
      t('The network is the trust boundary: keep it on your own network or Tailscale.'),
      t('To protect it, set an access token (docs/ACCESS-MODES.md).'),
    ] }
    return { kind: 'protected' as const, title: t('Protected by an access token'), lines: [
      t('Browsers, the phone app and other hosts must give the token.'),
      t('The token travels only over HTTPS or Tailscale. A sign-in over plain HTTP from the LAN or the internet is refused.'),
      a.loopback === 'require' ? t('Programs on this machine (hook, scripts) must give the token too.') : t('Programs on this machine (hook, scripts) pass without the token.'),
      a.amp === 'require' ? t('Messages (AMP) from other hosts must give the token.') : t('Messages (AMP) from other hosts arrive without the token; they are signed.'),
    ] }
  }
  if (asks?.needsHttps) return { kind: 'problem' as const, title: t('Asks for a token this address cannot carry'), lines: [
    t('This host is protected by an access token, but this address is plain HTTP on a LAN or the internet, where the token would travel in the clear.'),
    t('Edit the host and use its HTTPS address or its Tailscale address (100.x or .ts.net).'),
  ] }
  if (asks?.needsToken) return { kind: 'problem' as const, title: t('Protected, and no valid token saved'), lines: [
    t('This host asks for an access token. The one saved here is missing or wrong, so its agents cannot be reached.'),
    t('Edit the host and add its token (ask its operator).'),
  ] }
  if (host.hasToken && host.transport === 'http') return { kind: 'problem' as const, title: t('Token saved, but not sent'), lines: [
    t('A token is saved for this host, but it is never sent over plain HTTP on a LAN or the internet.'),
    t('Edit the host and use its HTTPS or Tailscale address.'),
  ] }
  if (host.hasToken) return { kind: 'protected' as const, title: t('Protected by an access token'), lines: [
    t('This host sends its saved token on every call, over {over}.', { over }),
  ] }
  if (online) return { kind: 'open' as const, title: t('Open: no token needed'), lines: [
    t('It answers without a token, over {over}. The network is the trust boundary.', { over }),
  ] }
  return { kind: 'unknown' as const, title: t('Access model not known yet'), lines: [t('It shows once the host answers.')] }
}

const ACCESS_ICON = {
  protected: { Icon: ShieldCheck, cls: 'text-green-400' },
  open: { Icon: ShieldOff, cls: 'text-gray-400' },
  problem: { Icon: ShieldAlert, cls: 'text-amber-400' },
  unknown: { Icon: Shield, cls: 'text-gray-600' },
}

export default function HostsSection() {
  const t = useT()
  const [connectHost, setConnectHost] = useState<Host | null>(null)
  const [hosts, setHosts] = useState<Host[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showWizard, setShowWizard] = useState(false)
  const [healthStatus, setHealthStatus] = useState<Record<string, 'checking' | 'online' | 'offline'>>({})
  const [hostAsks, setHostAsks] = useState<Record<string, { needsToken?: boolean; needsHttps?: boolean }>>({})
  const [accessOpen, setAccessOpen] = useState<string | null>(null)
  const [hostVersions, setHostVersions] = useState<Record<string, string>>({})
  const [hostSessionCounts, setHostSessionCounts] = useState<Record<string, number>>({})
  const [organizationInfo, setOrganizationInfo] = useState<OrganizationInfo | null>(null)
  // What each host can run (F109): this host's own probe plus the copies from /mesh
  const [capabilities, setCapabilities] = useState<{ self?: HostCapabilities; peers: Record<string, HostCapabilities> }>({ peers: {} })
  useEffect(() => {
    fetch('/api/mesh/capabilities').then(r => (r.ok ? r.json() : null)).then((d) => {
      if (d) setCapabilities({ self: d.self, peers: Object.fromEntries((d.peers || []).map((p: { hostId: string; data: HostCapabilities }) => [p.hostId, p.data])) })
    }).catch(() => {})
  }, [])

  // Form state
  const [formData, setFormData] = useState<Partial<Host>>({
    id: '',
    name: '',
    url: '',
    type: 'remote',
    enabled: true,
    description: '',
    tailscale: false,
  })

  // Load hosts and organization on mount
  useEffect(() => {
    fetchHosts()
    fetchOrganization()
  }, [])

  const fetchOrganization = async () => {
    try {
      const response = await fetch('/api/organization')
      if (response.ok) {
        const data = await response.json()
        setOrganizationInfo(data)
      }
    } catch (err) {
      console.error('Failed to fetch organization:', err)
    }
  }

  // Function to refresh all hosts health/version
  const refreshAllHosts = () => {
    // Get all enabled hosts
    const enabledHosts = hosts.filter(h => h.enabled)

    // Set ALL hosts to 'checking' state first (so user sees all spinners)
    const checkingState: Record<string, 'checking'> = {}
    enabledHosts.forEach(h => { checkingState[h.id] = 'checking' })
    setHealthStatus(prev => ({ ...prev, ...checkingState }))

    // Then check each host
    enabledHosts.forEach(host => {
      if (host.isSelf) {
        // For this machine, fetch version and sessions directly (no proxy needed)
        Promise.all([
          fetch('/api/config').then(res => res.json()),
          fetch('/api/sessions').then(res => res.json())
        ])
          .then(([configData, sessionsData]) => {
            if (configData.version) {
              setHostVersions(prev => ({ ...prev, [host.id]: configData.version }))
            }
            if (sessionsData.sessions && Array.isArray(sessionsData.sessions)) {
              setHostSessionCounts(prev => ({ ...prev, [host.id]: sessionsData.sessions.length }))
            }
            setHealthStatus(prev => ({ ...prev, [host.id]: 'online' }))
          })
          .catch(() => {
            setHealthStatus(prev => ({ ...prev, [host.id]: 'offline' }))
          })
      } else {
        // For remote hosts, use the health proxy (don't set 'checking' again, already done above)
        checkHealthWithoutSettingChecking(host)
      }
    })
  }

  // Check health without setting 'checking' state (used by refreshAllHosts which sets it upfront)
  const checkHealthWithoutSettingChecking = async (host: Host) => {
    try {
      const response = await fetch(`/api/hosts/health?url=${encodeURIComponent(host.url)}`, {
        signal: AbortSignal.timeout(15000),
      })

      if (response.ok) {
        const data = await response.json()
        setHealthStatus(prev => ({ ...prev, [host.id]: 'online' }))
        setHostAsks(prev => ({ ...prev, [host.id]: { needsToken: !!data.needsToken, needsHttps: !!data.needsHttps } }))
        if (data.version) {
          setHostVersions(prev => ({ ...prev, [host.id]: data.version }))
        }
        if (typeof data.sessionCount === 'number') {
          setHostSessionCounts(prev => ({ ...prev, [host.id]: data.sessionCount }))
        }
      } else {
        setHealthStatus(prev => ({ ...prev, [host.id]: 'offline' }))
      }
    } catch {
      setHealthStatus(prev => ({ ...prev, [host.id]: 'offline' }))
    }
  }

  // Auto-check health for all hosts on mount to get versions
  useEffect(() => {
    if (hosts.length > 0) {
      refreshAllHosts()
    }
  }, [hosts]) // Run when hosts change (not just length)

  const fetchHosts = async () => {
    try {
      setLoading(true)
      const response = await fetch('/api/hosts')
      if (!response.ok) throw new Error(t('Failed to fetch hosts'))
      const data = await response.json()
      setHosts(data.hosts || [])
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Failed to fetch hosts'))
    } finally {
      setLoading(false)
    }
  }

  const checkHealth = async (host: Host) => {
    setHealthStatus(prev => ({ ...prev, [host.id]: 'checking' }))

    try {
      // Use proxy endpoint to avoid CORS and network accessibility issues
      const response = await fetch(`/api/hosts/health?url=${encodeURIComponent(host.url)}`, {
        signal: AbortSignal.timeout(15000), // 15 second timeout (remote /api/sessions can take 5-10s)
      })

      if (response.ok) {
        const data = await response.json()
        setHealthStatus(prev => ({ ...prev, [host.id]: 'online' }))
        setHostAsks(prev => ({ ...prev, [host.id]: { needsToken: !!data.needsToken, needsHttps: !!data.needsHttps } }))
        // Store version if available
        if (data.version) {
          setHostVersions(prev => ({ ...prev, [host.id]: data.version }))
        }
        // Store session count if available
        if (typeof data.sessionCount === 'number') {
          setHostSessionCounts(prev => ({ ...prev, [host.id]: data.sessionCount }))
        }
      } else {
        setHealthStatus(prev => ({ ...prev, [host.id]: 'offline' }))
      }
    } catch (err) {
      console.error(`Health check failed for ${host.id}:`, err)
      setHealthStatus(prev => ({ ...prev, [host.id]: 'offline' }))
    }
  }

  const handleAdd = async (hostData: Partial<Host>): Promise<SyncResult | void> => {
    try {
      const response = await fetch('/api/hosts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hostData),
      })

      const data = await response.json()

      if (!response.ok) {
        throw new Error(data.message || data.error || t('Failed to add host'))
      }

      await fetchHosts()

      // Return sync result if available
      if (data.sync) {
        return data.sync as SyncResult
      }
    } catch (err) {
      throw err
    }
  }

  const handleUpdate = async (hostId: string) => {
    try {
      const response = await fetch(`/api/hosts/${hostId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.message || data.error || t('Failed to update host'))
      }

      await fetchHosts()
      setEditingId(null)
      resetForm()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Failed to update host'))
    }
  }

  const handleDelete = async (hostId: string) => {
    if (!confirm(t('Are you sure you want to delete this host?'))) return

    try {
      const response = await fetch(`/api/hosts/${hostId}`, {
        method: 'DELETE',
      })

      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.message || data.error || t('Failed to delete host'))
      }

      await fetchHosts()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Failed to delete host'))
    }
  }

  const startEditing = (host: Host) => {
    setEditingId(host.id)
    setFormData(host)
    setShowWizard(false)
  }

  const cancelEditing = () => {
    setEditingId(null)
    setShowWizard(false)
    resetForm()
  }

  const resetForm = () => {
    setFormData({
      id: '',
      name: '',
      url: '',
      type: 'remote',
      enabled: true,
      description: '',
      tailscale: false,
    })
  }

  const getHealthStatusIndicator = (hostId: string) => {
    const status = healthStatus[hostId]

    if (status === 'checking') {
      return <div className="w-3 h-3 rounded-full bg-yellow-500 animate-pulse" />
    }
    if (status === 'online') {
      return <div className="w-3 h-3 rounded-full bg-green-500" />
    }
    if (status === 'offline') {
      return <div className="w-3 h-3 rounded-full bg-red-500" />
    }
    return <div className="w-3 h-3 rounded-full bg-gray-600" />
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-gray-400">{t('Loading hosts...')}</div>
      </div>
    )
  }

  // Format date for display
  const formatDate = (isoString: string | null) => {
    if (!isoString) return t('Unknown')
    try {
      return new Date(isoString).toLocaleDateString(getT().locale('en-US'), {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    } catch {
      return t('Unknown')
    }
  }

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      {/* Organization Banner */}
      {organizationInfo?.isSet && (
        <div className="p-4 bg-gradient-to-r from-blue-900/30 to-purple-900/30 border border-blue-500/30 rounded-xl">
          <div className="flex items-start gap-3">
            <div className="p-2 bg-blue-500/20 rounded-lg">
              <Building2 className="w-5 h-5 text-blue-400" />
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1">
                <h2 className="text-lg font-semibold text-white">{t('Organization')}</h2>
                <span className="px-2 py-0.5 text-xs bg-blue-500/20 border border-blue-500/30 text-blue-300 rounded">
                  {t('Permanent')}
                </span>
              </div>
              <p className="text-xl font-mono text-blue-300 mb-2">{organizationInfo.organization}</p>
              <p className="text-xs text-gray-500">
                {rich(t('Set by {name} on '), { name: <span className="text-gray-400">{organizationInfo.setBy}</span> })}
                <span className="text-gray-400">{formatDate(organizationInfo.setAt)}</span>
              </p>
              <p className="text-xs text-gray-600 mt-2">
                {rich(t('Agents are addressed as: {code}'), { code: <code className="text-blue-400">name@{organizationInfo.organization}.aimaestro.local</code> })}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-white mb-2">{t('Host Management')}</h1>
          <p className="text-sm text-gray-400">
            {t('Configure remote AI Maestro peers for distributed session management')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={refreshAllHosts}
            disabled={Object.values(healthStatus).some(s => s === 'checking')}
            className="flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg transition-colors disabled:opacity-50"
            title={t('Refresh all host versions and status')}
          >
            <RefreshCw className={`w-4 h-4 ${Object.values(healthStatus).some(s => s === 'checking') ? 'animate-spin' : ''}`} />
            {t('Refresh')}
          </button>
          <button
            onClick={() => {
              setShowWizard(true)
              setEditingId(null)
              resetForm()
            }}
            className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
          >
            <Plus className="w-4 h-4" />
            {t('Add Host')}
          </button>
        </div>
      </div>

      {/* Error Display */}
      {error && (
        <div className="flex items-center gap-2 p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <p className="text-sm">{serverText(error)}</p>
          <button
            onClick={() => setError(null)}
            className="ml-auto text-red-400 hover:text-red-300"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Edit Form */}
      {editingId && (
        <EditHostForm
          formData={formData}
          setFormData={setFormData}
          onSave={() => handleUpdate(editingId)}
          onCancel={cancelEditing}
        />
      )}

      {/* Hosts List */}
      <div className="space-y-3">
        {hosts.map((host) => (
          <div
            key={host.id}
            className="p-4 bg-gray-800/30 border border-gray-700 rounded-lg hover:bg-gray-800/50 transition-colors"
          >
            <div className="flex items-start justify-between">
              <div className="flex items-start gap-3 flex-1">
                {/* Status Indicator */}
                <div className="mt-1.5">
                  {getHealthStatusIndicator(host.id)}
                </div>

                {/* Host Info */}
                <div className="flex-1 min-w-0">
                  {/* Title Row */}
                  <div className="flex items-center gap-3 mb-1">
                    <h3 className="text-lg font-medium text-white">{host.name}</h3>
                    {(() => {
                      const m = accessModel(host, healthStatus[host.id] === 'online', hostAsks[host.id])
                      const { Icon, cls } = ACCESS_ICON[m.kind]
                      return (
                        <button type="button" onClick={() => setAccessOpen(accessOpen === host.id ? null : host.id)} aria-expanded={accessOpen === host.id} aria-label={t('Access: {title}', { title: m.title })} title={m.title} className="p-0.5 rounded hover:bg-gray-700/50">
                          <Icon className={`w-4 h-4 ${cls}`} />
                        </button>
                      )
                    })()}
                    {host.tailscale && (
                      <span className="px-2 py-0.5 text-xs bg-purple-500/10 border border-purple-500/30 text-purple-400 rounded">
                        Tailscale
                      </span>
                    )}
                    {!host.enabled && (
                      <span className="px-2 py-0.5 text-xs bg-gray-500/10 border border-gray-500/30 text-gray-400 rounded">
                        {t('Disabled')}
                      </span>
                    )}
                  </div>

                  {accessOpen === host.id && (() => {
                    const m = accessModel(host, healthStatus[host.id] === 'online', hostAsks[host.id])
                    const { Icon, cls } = ACCESS_ICON[m.kind]
                    return (
                      <div className="mb-3 p-3 text-xs rounded border border-gray-700 bg-gray-900/60 space-y-1">
                        <p className={`flex items-center gap-1.5 font-medium ${cls}`}><Icon className="w-3.5 h-3.5" /> {m.title}</p>
                        <p className="text-gray-400">{t('Address: {transport}', { transport: t(TRANSPORT_LABEL[host.transport || 'http']) })}</p>
                        {m.lines.map((l) => <p key={l} className="text-gray-300">{l}</p>)}
                      </div>
                    )
                  })()}

                  {/* URL */}
                  <div className="text-sm text-gray-400 mb-3">
                    <code className="text-gray-500">{host.url}</code>
                  </div>

                  {host.description && (
                    <p className="text-sm text-gray-500 mb-3">{host.description}</p>
                  )}

                  {/* Stats Bar */}
                  <div className="flex items-center gap-4 text-xs text-gray-400">
                    {/* Version */}
                    {hostVersions[host.id] && (
                      <div className={`flex items-center gap-1.5 ${
                        compareVersions(hostVersions[host.id], localVersion.version) < 0
                          ? 'text-orange-400'
                          : 'text-gray-400'
                      }`}>
                        {compareVersions(hostVersions[host.id], localVersion.version) < 0 ? (
                          <ArrowUpCircle className="w-3.5 h-3.5" />
                        ) : (
                          <Package className="w-3.5 h-3.5" />
                        )}
                        <span className="font-mono">
                          v{hostVersions[host.id]}
                          {compareVersions(hostVersions[host.id], localVersion.version) < 0 && (
                            <span className="text-gray-500 ml-1">{t('(update available)')}</span>
                          )}
                        </span>
                      </div>
                    )}

                    {/* Separator */}
                    {hostVersions[host.id] && typeof hostSessionCounts[host.id] === 'number' && (
                      <span className="text-gray-600">•</span>
                    )}

                    {/* Sessions */}
                    {typeof hostSessionCounts[host.id] === 'number' && (
                      <div className="flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5" />
                        <span>{t.n(hostSessionCounts[host.id], '{n} session', '{n} sessions')}</span>
                      </div>
                    )}

                    {/* Separator */}
                    {(hostVersions[host.id] || typeof hostSessionCounts[host.id] === 'number') && healthStatus[host.id] && (
                      <span className="text-gray-600">•</span>
                    )}

                    {/* Status */}
                    {healthStatus[host.id] === 'online' && (
                      <div className="flex items-center gap-1.5 text-green-400">
                        <Wifi className="w-3.5 h-3.5" />
                        <span>{t('Online')}</span>
                      </div>
                    )}
                    {healthStatus[host.id] === 'offline' && (
                      <div className="flex items-center gap-1.5 text-red-400">
                        <AlertCircle className="w-3.5 h-3.5" />
                        <span>{t('Offline')}</span>
                      </div>
                    )}
                    {healthStatus[host.id] === 'checking' && (
                      <div className="flex items-center gap-1.5 text-yellow-400">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{t('Checking...')}</span>
                      </div>
                    )}

                    {/* Sync Status (for remote hosts with sync info) */}
                    {isRemoteHost(host) && host.syncSource && (
                      <>
                        <span className="text-gray-600">•</span>
                        <div className="flex items-center gap-1.5 text-purple-400">
                          <Link2 className="w-3.5 h-3.5" />
                          <span>
                            {host.syncSource === 'manual' ? t('Manual') : host.syncSource === 'peer-registration' ? t('Auto-registered') : host.syncSource?.startsWith('peer-exchange') ? t('Peer discovery') : t('Synced')}
                          </span>
                        </div>
                      </>
                    )}

                    {/* Last Sync Error */}
                    {isRemoteHost(host) && host.lastSyncError && (
                      <>
                        <span className="text-gray-600">•</span>
                        <div className="flex items-center gap-1.5 text-orange-400" title={serverText(host.lastSyncError)}>
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>{t('Sync warning')}</span>
                        </div>
                      </>
                    )}
                  </div>

                  {/* What this host can run (F109) */}
                  <HostCapabilitiesRow caps={isRemoteHost(host) ? capabilities.peers[host.id] : capabilities.self} />
                </div>
              </div>

              {/* Actions */}
              <div className="flex items-center gap-2 ml-4">
                <button
                  onClick={() => setConnectHost(host)}
                  className="p-2 hover:bg-gray-700 rounded transition-colors"
                  title={t('Connect your phone to this host')}
                  aria-label={t('Connect your phone to {name}', { name: host.name })}
                >
                  <QrCode className="w-4 h-4 text-gray-400" />
                </button>
                {isRemoteHost(host) && (
                  <button
                    onClick={() => checkHealth(host)}
                    disabled={healthStatus[host.id] === 'checking'}
                    className="p-2 hover:bg-gray-700 rounded transition-colors disabled:opacity-50"
                    title={t('Test connection')}
                  >
                    <CheckCircle className="w-4 h-4 text-gray-400" />
                  </button>
                )}

                <button
                  onClick={() => startEditing(host)}
                  className="p-2 hover:bg-gray-700 rounded transition-colors"
                  title={t('Edit host')}
                >
                  <Edit2 className="w-4 h-4 text-gray-400" />
                </button>

                {!isSelfHost(host) && (
                  <button
                    onClick={() => handleDelete(host.id)}
                    className="p-2 hover:bg-gray-700 rounded transition-colors"
                    title={t('Delete host')}
                  >
                    <Trash2 className="w-4 h-4 text-red-400" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {hosts.length === 0 && (
        <div className="flex flex-col items-center justify-center h-64 text-gray-400">
          <Server className="w-12 h-12 mb-4 opacity-50" />
          <p>{t('No hosts configured')}</p>
          <p className="text-sm text-gray-500 mt-2">{t('Add a remote host to get started')}</p>
        </div>
      )}

      {connectHost && <ConnectPhoneDialog baseUrl={isSelfHost(connectHost) ? '' : connectHost.url} onClose={() => setConnectHost(null)} />}

      {/* Add Host Wizard */}
      {showWizard && (
        <AddHostWizard
          onAdd={handleAdd}
          onClose={() => {
            setShowWizard(false)
            resetForm()
          }}
        />
      )}
    </div>
  )
}

// Add Host Wizard Component
function AddHostWizard({
  onAdd,
  onClose,
}: {
  onAdd: (host: Partial<Host>) => Promise<SyncResult | void>
  onClose: () => void
}) {
  const t = useT()
  const [step, setStep] = useState<'url' | 'details' | 'success'>('url')
  const [url, setUrl] = useState('')
  const [discovering, setDiscovering] = useState(false)
  const [discoveryError, setDiscoveryError] = useState<string | null>(null)
  const [needsToken, setNeedsToken] = useState(false)
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null)
  const [hostData, setHostData] = useState<Partial<Host>>({
    id: '',
    name: '',
    url: '',
    type: 'remote',
    enabled: true,
    tailscale: false,
  })

  const handleDiscover = async () => {
    setDiscovering(true)
    setDiscoveryError(null)

    try {
      // Validate URL format
      let testUrl = url.trim()
      if (!testUrl.startsWith('http://') && !testUrl.startsWith('https://')) {
        testUrl = 'http://' + testUrl
      }

      // Remove trailing slash to prevent double slashes in API calls
      testUrl = testUrl.replace(/\/$/, '')

      const parsedUrl = new URL(testUrl)

      // Test connection via proxy endpoint to avoid CORS issues
      const response = await fetch(`/api/hosts/health?url=${encodeURIComponent(testUrl)}`, {
        signal: AbortSignal.timeout(15000), // 15 second timeout (remote /api/sessions can take 5-10s)
      })

      if (!response.ok) {
        throw new Error(t('Host is not reachable or is not an AI Maestro instance'))
      }
      const health = await response.json().catch(() => ({}))
      if (health.needsHttps) {
        throw new Error(t('That host asks for an access token, and this address is plain HTTP on a local network or the internet, where the token would travel in the clear. Use its https address or its Tailscale address (100.x or .ts.net).'))
      }
      setNeedsToken(!!health.needsToken)

      // Generate suggested ID from hostname
      const hostname = parsedUrl.hostname.replace(/\./g, '-')
      const suggestedId = hostname === 'localhost' || hostname === '127-0-0-1'
        ? `remote-${Date.now()}`
        : hostname

      // Set discovered data
      setHostData({
        id: suggestedId,
        name: parsedUrl.hostname,
        url: testUrl,
        type: 'remote',
        enabled: true,
        tailscale: !!parsedUrl.hostname.match(/^100\./), // Auto-detect Tailscale
      })

      setStep('details')
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setDiscoveryError(t('Connection timeout - host is not reachable'))
      } else {
        setDiscoveryError(err instanceof Error ? err.message : t('Invalid URL or host not reachable'))
      }
    } finally {
      setDiscovering(false)
    }
  }

  const handleSave = async () => {
    try {
      const result = await onAdd(hostData)
      if (result) {
        setSyncResult(result)
      }
      setStep('success')
      setTimeout(() => onClose(), 3000) // Give more time to read sync results
    } catch (err) {
      setDiscoveryError(err instanceof Error ? err.message : t('Failed to add host'))
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-gray-800 rounded-xl p-6 w-full max-w-md shadow-2xl border border-gray-700" onClick={(e) => e.stopPropagation()}>
        {step === 'url' && (
          <>
            <h3 className="text-lg font-semibold text-white mb-4">{t('Add Remote Host')}</h3>
            <p className="text-sm text-gray-400 mb-4">
              {t("Enter the URL of your remote AI Maestro instance. We'll automatically discover the connection details.")}
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Host URL')}{' '}<span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="http://100.80.12.6:23000 or 192.168.1.10:23000"
                  className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && url.trim()) {
                      handleDiscover()
                    }
                  }}
                />
                <p className="mt-1 text-xs text-gray-500">
                  {t('Examples: http://100.80.12.6:23000 (Tailscale), http://192.168.1.10:23000 (Local network)')}
                </p>
              </div>

              {discoveryError && (
                <div className="flex items-start gap-2 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400">
                  <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                  <p className="text-sm">{serverText(discoveryError)}</p>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 mt-6">
              <button
                onClick={onClose}
                disabled={discovering}
                className="px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors rounded-lg hover:bg-gray-700"
              >
                {t('Cancel')}
              </button>
              <button
                onClick={handleDiscover}
                disabled={discovering || !url.trim()}
                className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors disabled:opacity-50"
              >
                {discovering ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t('Discovering...')}
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-4 h-4" />
                    {t('Discover Host')}
                  </>
                )}
              </button>
            </div>
          </>
        )}

        {step === 'details' && (
          <>
            <h3 className="text-lg font-semibold text-white mb-4">{t('Configure Host Details')}</h3>
            <p className="text-sm text-gray-400 mb-4">
              {t('Customize the host configuration before saving.')}
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Host ID')}{' '}<span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={hostData.id}
                  onChange={(e) => setHostData({ ...hostData, id: e.target.value })}
                  placeholder={t('e.g., mac-mini')}
                  className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
                />
                <p className="mt-1 text-xs text-gray-500">{t('Alphanumeric, dashes, and underscores only')}</p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Name')}{' '}<span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={hostData.name}
                  onChange={(e) => setHostData({ ...hostData, name: e.target.value })}
                  placeholder={t('e.g., Mac Mini')}
                  className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('URL')}{' '}<span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={hostData.url}
                  onChange={(e) => setHostData({ ...hostData, url: e.target.value })}
                  className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Description (Optional)')}
                </label>
                <textarea
                  value={hostData.description || ''}
                  onChange={(e) => setHostData({ ...hostData, description: e.target.value })}
                  placeholder={t('Optional description...')}
                  rows={2}
                  className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 resize-none"
                />
              </div>

              <div>
                <label htmlFor="token-wizard" className="block text-sm font-medium text-gray-300 mb-2">
                  {t('Access token')}{' '}{needsToken ? <span className="text-red-400">*</span> : <span className="text-gray-500">{t('(Optional)')}</span>}
                </label>
                <input
                  id="token-wizard"
                  type="password"
                  autoComplete="off"
                  value={hostData.token || ''}
                  onChange={(e) => setHostData({ ...hostData, token: e.target.value || undefined })}
                  placeholder={needsToken ? t('This host asks for its access token') : t('Only if that host asks for one')}
                  className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
                />
                {needsToken && <p className="mt-1 text-xs text-amber-300">{t('This host is protected by an access token. Ask its operator for it (docs/ACCESS-MODES.md).')}</p>}
              </div>

              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="tailscale-wizard"
                  checked={hostData.tailscale || false}
                  onChange={(e) => setHostData({ ...hostData, tailscale: e.target.checked })}
                  className="w-4 h-4 rounded border-gray-700 bg-gray-900 text-blue-600 focus:ring-blue-500"
                />
                <label htmlFor="tailscale-wizard" className="text-sm text-gray-300">
                  {t('Connected via Tailscale VPN')}
                </label>
              </div>

              {discoveryError && (
                <div className="flex items-start gap-2 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400">
                  <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                  <p className="text-sm">{serverText(discoveryError)}</p>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 mt-6">
              <button
                onClick={() => setStep('url')}
                className="px-4 py-2 text-sm font-medium text-gray-300 hover:text-white transition-colors rounded-lg hover:bg-gray-700"
              >
                {t('Back')}
              </button>
              <button
                onClick={handleSave}
                disabled={!hostData.id || !hostData.name || !hostData.url || (needsToken && !hostData.token)}
                className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors disabled:opacity-50"
              >
                <CheckCircle className="w-4 h-4" />
                {t('Add Host')}
              </button>
            </div>
          </>
        )}

        {step === 'success' && (
          <div className="text-center py-6">
            <div className="w-16 h-16 bg-green-500/10 border border-green-500/30 rounded-full flex items-center justify-center mx-auto mb-4">
              <CheckCircle className="w-8 h-8 text-green-400" />
            </div>
            <h3 className="text-lg font-semibold text-white mb-2">{t('Host Added Successfully!')}</h3>

            {/* Sync Status Details */}
            {syncResult && (
              <div className="mt-4 space-y-2 text-left bg-gray-900/50 rounded-lg p-4">
                <h4 className="text-sm font-medium text-gray-300 mb-3">{t('Sync Status')}</h4>

                <div className="flex items-center gap-2 text-sm">
                  {syncResult.localAdd ? (
                    <CheckCircle className="w-4 h-4 text-green-400" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-yellow-400" />
                  )}
                  <span className="text-gray-400">
                    {syncResult.localAdd ? t('Added to local registry') : t('Already in local registry')}
                  </span>
                </div>

                <div className="flex items-center gap-2 text-sm">
                  {syncResult.backRegistered ? (
                    <Link2 className="w-4 h-4 text-green-400" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-orange-400" />
                  )}
                  <span className="text-gray-400">
                    {syncResult.backRegistered ? t('Registered with remote host') : t('Could not register with remote host')}
                  </span>
                </div>

                {syncResult.peersExchanged > 0 && (
                  <div className="flex items-center gap-2 text-sm">
                    <Users className="w-4 h-4 text-blue-400" />
                    <span className="text-gray-400">
                      {t.n(syncResult.peersExchanged, 'Discovered {n} new peer', 'Discovered {n} new peers')}
                    </span>
                  </div>
                )}

                {syncResult.peersShared > 0 && (
                  <div className="flex items-center gap-2 text-sm">
                    <RefreshCw className="w-4 h-4 text-purple-400" />
                    <span className="text-gray-400">
                      {t.n(syncResult.peersShared, 'Shared with {n} existing peer', 'Shared with {n} existing peers')}
                    </span>
                  </div>
                )}

                {syncResult.errors.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-gray-700">
                    <p className="text-xs text-orange-400 mb-1">{t('Warnings:')}</p>
                    {syncResult.errors.map((err, i) => (
                      <p key={i} className="text-xs text-gray-500">{err}</p>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!syncResult && (
              <p className="text-sm text-gray-400">
                {t('You can now create sessions on this remote host.')}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// Edit Host Form Component
function EditHostForm({
  formData,
  setFormData,
  onSave,
  onCancel,
}: {
  formData: Partial<Host>
  setFormData: (data: Partial<Host>) => void
  onSave: () => void
  onCancel: () => void
}) {
  const t = useT()
  const isLocal = formData.type === 'local'

  return (
    <div className="p-6 bg-gray-800/50 border border-gray-700 rounded-lg space-y-4">
      <h2 className="text-lg font-medium text-white">{t('Edit Host')}</h2>

      {isLocal && (
        <div className="p-3 bg-blue-900/20 border border-blue-700/30 rounded-lg">
          <p className="text-sm text-blue-300">
            {t('This is your local host. You can customize the display name to make it easier to identify when accessing from other devices.')}
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            {t('Host ID')}{' '}<span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            value={formData.id}
            disabled
            className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-gray-500 opacity-50 cursor-not-allowed"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-300 mb-2">
            {t('Display Name')}{' '}<span className="text-red-400">*</span>
          </label>
          <input
            type="text"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={isLocal ? t("e.g., Juan's MacBook Pro") : ""}
            className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
          />
        </div>

        {!isLocal && (
          <div className="col-span-2">
            <label className="block text-sm font-medium text-gray-300 mb-2">
              {t('URL')}{' '}<span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={formData.url}
              onChange={(e) => setFormData({ ...formData, url: e.target.value })}
              className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-blue-500"
            />
          </div>
        )}

        <div className="col-span-2">
          <label className="block text-sm font-medium text-gray-300 mb-2">
            {t('Description')}
          </label>
          <textarea
            value={formData.description || ''}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
            placeholder={isLocal ? t('e.g., Main development machine') : ""}
            rows={2}
            className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white focus:outline-none focus:border-blue-500 resize-none"
          />
        </div>

        {!isLocal && (
          <>
            {/* F058: the token this host asks for (docs/ACCESS-MODES.md). Never shown back: only whether one is set. */}
            <div className="col-span-2">
              <label htmlFor="token-edit" className="block text-sm font-medium text-gray-300 mb-2">
                {t('Access token')}
              </label>
              <input
                id="token-edit"
                type="password"
                autoComplete="off"
                value={formData.token || ''}
                onChange={(e) => setFormData({ ...formData, token: e.target.value || undefined })}
                placeholder={formData.hasToken ? t('Set. Type a new one to replace it') : t('Only if that host asks for one')}
                className="w-full px-3 py-2 bg-gray-900 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
              {formData.hasToken && (
                <label className="mt-2 flex items-center gap-2 text-xs text-gray-400">
                  <input
                    type="checkbox"
                    checked={formData.token === ''}
                    onChange={(e) => setFormData({ ...formData, token: e.target.checked ? '' : undefined })}
                    className="w-4 h-4 rounded border-gray-700 bg-gray-900 text-blue-600"
                  />
                  {t('Remove the saved token')}
                </label>
              )}
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="tailscale-edit"
                checked={formData.tailscale || false}
                onChange={(e) => setFormData({ ...formData, tailscale: e.target.checked })}
                className="w-4 h-4 rounded border-gray-700 bg-gray-900 text-blue-600"
              />
              <label htmlFor="tailscale-edit" className="text-sm text-gray-300">
                {t('Tailscale VPN')}
              </label>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="enabled-edit"
                checked={formData.enabled}
                onChange={(e) => setFormData({ ...formData, enabled: e.target.checked })}
                className="w-4 h-4 rounded border-gray-700 bg-gray-900 text-blue-600"
              />
              <label htmlFor="enabled-edit" className="text-sm text-gray-300">
                {t('Enabled')}
              </label>
            </div>
          </>
        )}
      </div>

      <div className="flex items-center gap-3 pt-4">
        <button
          onClick={onSave}
          className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
        >
          <CheckCircle className="w-4 h-4" />
          {t('Update Host')}
        </button>
        <button
          onClick={onCancel}
          className="flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg transition-colors"
        >
          <X className="w-4 h-4" />
          {t('Cancel')}
        </button>
      </div>
    </div>
  )
}
