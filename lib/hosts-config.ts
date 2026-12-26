/**
 * Host Configuration Manager
 *
 * In a mesh network, every host is identified by its hostname.
 * There is no "local" vs "remote" - just hosts with URLs.
 *
 * Key functions:
 * - isSelf(hostId): Check if hostId refers to this machine
 * - getSelfHostId(): Get this machine's hostname
 * - getSelfHost(): Get this machine's host config
 * - getPeerHosts(): Get all other hosts
 */

import { Host, HostsConfig } from '@/types/host'
import fs from 'fs'
import path from 'path'
import os from 'os'

// Cached aliases from the self host entry in hosts.json.
// Loaded once at startup so isSelf() can recognize old hostnames
// after macOS hostname drift without reading disk on every call.
let storedSelfAliasesCache: string[] = []

function loadStoredSelfAliases(): void {
  try {
    const configPath = path.join(os.homedir(), '.aimaestro', 'hosts.json')
    if (!fs.existsSync(configPath)) { storedSelfAliasesCache = []; return }
    const config = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as HostsConfig
    const selfId = hostnameId()

    // Pass 1: Match by hostname or legacy 'local' (guaranteed safe)
    for (const host of config.hosts) {
      const id = host.id.toLowerCase()
      if (id === selfId || id === 'local') {
        storedSelfAliasesCache = [id, ...(host.aliases || []).map(a => a.toLowerCase())]
        return
      }
    }

    // Pass 2: Hostname drifted — no id matches. Find the host whose aliases
    // contain one of our current IPs. Only trust this if exactly one host
    // matches (ambiguous = skip). This is the macOS hostname drift case.
    const selfIPs = getLocalIPs().map(i => i.ip.toLowerCase())
    if (selfIPs.length === 0) { storedSelfAliasesCache = []; return }

    const matches: Host[] = []
    for (const host of config.hosts) {
      const hostAliases = (host.aliases || []).map(a => a.toLowerCase())
      if (selfIPs.some(ip => hostAliases.includes(ip))) {
        matches.push(host)
      }
    }

    if (matches.length === 1) {
      const match = matches[0]
      storedSelfAliasesCache = [match.id.toLowerCase(), ...(match.aliases || []).map(a => a.toLowerCase())]
      return
    }

    storedSelfAliasesCache = []
  } catch (err) {
    console.warn('[Hosts] Failed to load stored self aliases:', err)
    storedSelfAliasesCache = []
  }
}
loadStoredSelfAliases()

// File lock state
let lockHeld = false
const lockQueue: Array<{ resolve: () => void; reject: (err: Error) => void }> = []
const LOCK_TIMEOUT = 5000 // 5 second timeout for acquiring lock

/**
 * Acquire a lock for file operations
 */
async function acquireLock(): Promise<void> {
  if (!lockHeld) {
    lockHeld = true
    return
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      const index = lockQueue.findIndex(item => item.resolve === resolve)
      if (index !== -1) {
        lockQueue.splice(index, 1)
      }
      reject(new Error('Lock acquisition timeout'))
    }, LOCK_TIMEOUT)

    lockQueue.push({
      resolve: () => {
        clearTimeout(timeout)
        resolve()
      },
      reject: (err: Error) => {
        clearTimeout(timeout)
        reject(err)
      },
    })
  })
}

/**
 * Release the lock and process next in queue
 */
function releaseLock(): void {
  if (lockQueue.length > 0) {
    const next = lockQueue.shift()
    if (next) {
      next.resolve()
    }
  } else {
    lockHeld = false
  }
}

/**
 * Execute a function with lock protection
 */
async function withLock<T>(fn: () => T | Promise<T>): Promise<T> {
  await acquireLock()
  try {
    return await fn()
  } finally {
    releaseLock()
  }
}

// ============================================================================
// CORE IDENTITY FUNCTIONS
// ============================================================================

/**
 * Get this machine's hostname - the canonical host ID
 * Always returns lowercase for case-insensitive consistency
 * Strips .local suffix (macOS Bonjour/mDNS) for cross-platform consistency
 */
/** This machine's OS hostname as an id. macOS changes it when the network does (e.g. "mac.attlocal.net"). */
function hostnameId(): string {
  return os.hostname().toLowerCase().replace(/\.local$/, '')
}

/**
 * This host's id: the id hosts.json gives it (found by hostname, or by IP when the hostname drifted), else the
 * hostname. Peers know us by that id; a drifted hostname sent as X-Forwarded-From got every mesh forward refused.
 */
export function getSelfHostId(): string {
  return storedSelfAliasesCache[0] || hostnameId()
}

/**
 * Get all local IP addresses for this machine
 * Returns IPs from all network interfaces (excluding loopback)
 * Prioritizes: Tailscale IPs (100.x.x.x) > LAN IPs (10.x, 192.168.x, 172.16-31.x) > others
 */
export function getLocalIPs(): { ip: string; family: string; internal: boolean; interface: string }[] {
  const interfaces = os.networkInterfaces()
  const ips: { ip: string; family: string; internal: boolean; interface: string }[] = []

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue
    for (const addr of addrs) {
      // Skip loopback and internal addresses
      if (addr.internal) continue
      // Only IPv4 for now (more compatible)
      if (addr.family === 'IPv4') {
        // Skip Docker/container bridge IPs (172.16-31.x.x) — these are identical
        // on every Docker host and cause false positives in isSelf() and isSameHost()
        if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr.address)) continue

        ips.push({
          ip: addr.address,
          family: addr.family,
          internal: addr.internal,
          interface: name,
        })
      }
    }
  }

  return ips
}

/**
 * Get the preferred IP address for external communication
 * Priority: Tailscale (100.x) > LAN (10.x, 192.168.x) > other
 * NEVER returns localhost or 127.0.0.1
 */
export function getPreferredIP(): string | null {
  const ips = getLocalIPs()

  // Priority 1: Tailscale IPs (100.x.x.x range used by Tailscale)
  const tailscaleIP = ips.find(i => i.ip.startsWith('100.'))
  if (tailscaleIP) return tailscaleIP.ip

  // Priority 2: Private LAN IPs
  const lanIP = ips.find(i =>
    i.ip.startsWith('10.') ||
    i.ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(i.ip)
  )
  if (lanIP) return lanIP.ip

  // Priority 3: Any other non-internal IP
  if (ips.length > 0) return ips[0].ip

  // Fallback: null (caller should handle this)
  return null
}

/**
 * Get all aliases for this host (all IPs, hostname, etc.)
 * Used for duplicate detection in mesh network
 * All aliases are lowercase for case-insensitive consistency
 */
export function getSelfAliases(): string[] {
  const hostname = getSelfHostId() // Already lowercase
  const ips = getLocalIPs().map(i => i.ip)

  // Include hostname variations and all IPs (all lowercase)
  const aliases = new Set<string>([
    hostname,
    ...ips,
    // Also include URL forms for matching
    ...ips.map(ip => `http://${ip}:23000`),
  ])

  return Array.from(aliases)
}

/**
 * Check if a hostId refers to this machine
 * This is the ONLY place where self-detection should happen
 * Checks against hostname and all known IPs/aliases
 */
export function isSelf(hostId: string): boolean {
  if (!hostId) return false

  const selfId = getSelfHostId()
  const hostIdLower = hostId.toLowerCase()

  // Direct match: our id, or the OS hostname now
  if (hostIdLower === selfId.toLowerCase() || hostIdLower === hostnameId()) return true

  // Legacy 'local' value (DEPRECATED)
  if (hostId === 'local') return true

  // Check against all our IPs
  const selfIPs = getLocalIPs().map(i => i.ip.toLowerCase())
  if (selfIPs.includes(hostIdLower)) return true

  // Check if it's a URL pointing to one of our IPs
  try {
    const url = new URL(hostId)
    const urlHost = url.hostname.toLowerCase()
    if (urlHost === selfId.toLowerCase() || selfIPs.includes(urlHost)) return true
  } catch {
    // Not a URL, that's fine
  }

  // Fast path: stored aliases cache (loaded once at startup from hosts.json).
  // Catches old hostnames after macOS hostname drift without walking cachedHosts.
  if (storedSelfAliasesCache.includes(hostIdLower)) return true

  // Fallback: check if hostId matches a cached host whose URL/aliases
  // resolve to this machine. This catches stale hostnames (e.g. when
  // the machine was previously known as 'milo-dock.internal' but is
  // now 'shanes-m3-pro-mbp'). The cachedHosts guard prevents recursion
  // during initial loadHostsConfig() -> validateHosts() -> isSelf() chain.
  if (cachedHosts !== null) {
    // Find host by id OR by alias (handles old hostnames like dock vs WiFi)
    const matchedHost = cachedHosts.find(h =>
      h.id.toLowerCase() === hostIdLower ||
      (h.aliases || []).some(a => a.toLowerCase() === hostIdLower)
    )
    if (matchedHost) {
      // Check the host's URL against our IPs (don't recurse into isSelfHost
      // to avoid circular calls — just do the URL/alias check inline)
      if (matchedHost.url) {
        try {
          const urlHost = new URL(matchedHost.url).hostname.toLowerCase()
          if (selfIPs.includes(urlHost) || urlHost === selfId) return true
        } catch { /* invalid URL */ }
      }
      if (matchedHost.aliases) {
        for (const alias of matchedHost.aliases) {
          const aliasLower = alias.toLowerCase()
          if (aliasLower === selfId || selfIPs.includes(aliasLower)) return true
          try {
            const aliasHost = new URL(aliasLower).hostname.toLowerCase()
            if (selfIPs.includes(aliasHost) || aliasHost === selfId) return true
          } catch { /* not a URL */ }
        }
      }
    }
  }

  return false
}

/**
 * Check if a Host object refers to this machine.
 * Unlike isSelf(id), this also checks the host's URL and stored aliases,
 * which handles hostname changes gracefully (e.g., when a laptop moves
 * between dock and wireless, changing its hostname but keeping its
 * Tailscale IP).
 */
/**
 * Does this host own the agent? Empty hostId, isSelf(hostId), or isSelf(hostUrl): hostId can be stale after a
 * hostname change while hostUrl still points here. Wake (remoteUrlOf) and the external pull (F169) both ask this,
 * so they never disagree about which host acts for an agent.
 */
export function isLocalAgent(agent?: { hostId?: string; hostUrl?: string } | null): boolean {
  return !agent?.hostId || isSelf(agent.hostId) || (agent.hostUrl ? isSelf(agent.hostUrl) : false)
}

export function isSelfHost(host: Host): boolean {
  // First try the simple ID-based check
  if (isSelf(host.id)) return true

  const selfIPs = getLocalIPs().map(i => i.ip.toLowerCase())
  const selfId = getSelfHostId()

  // Check if the host's URL points to one of our IPs
  if (host.url) {
    try {
      const urlHost = new URL(host.url).hostname.toLowerCase()
      if (selfIPs.includes(urlHost) || urlHost === selfId) return true
    } catch {
      // Not a valid URL, skip
    }
  }

  // Check if any stored alias matches our IPs or hostname
  if (host.aliases) {
    for (const alias of host.aliases) {
      const aliasLower = alias.toLowerCase()
      if (aliasLower === selfId) return true
      if (selfIPs.includes(aliasLower)) return true
      // Check URL-form aliases
      try {
        const aliasHost = new URL(aliasLower).hostname.toLowerCase()
        if (selfIPs.includes(aliasHost) || aliasHost === selfId) return true
      } catch {
        // Not a URL alias, skip
      }
    }
  }
  return false
}

/**
 * Get the default host configuration for this machine
 * Uses actual IP address, NEVER localhost
 */
function getDefaultSelfHost(): Host {
  const hostname = getSelfHostId()
  const preferredIP = getPreferredIP()
  const aliases = getSelfAliases()

  // Use actual IP for URL, fallback to hostname if no IP found
  // NEVER use localhost - it's useless in a mesh network
  const url = preferredIP
    ? `http://${preferredIP}:23000`
    : `http://${hostname}:23000`

  return {
    id: hostname,
    name: hostname,
    url,
    aliases,
    enabled: true,
    description: 'This machine',
  }
}

// ============================================================================
// CONFIGURATION LOADING
// ============================================================================

const HOSTS_ENV_VAR = 'AIMAESTRO_HOSTS'
// Use user's home directory for hosts.json - shared across all projects
const HOSTS_CONFIG_PATH = path.join(os.homedir(), '.aimaestro', 'hosts.json')

let cachedHosts: Host[] | null = null
// server.mjs and the Next bundle each hold their own copy of this module: a clear in one must reach the others
let cachedGeneration = 0
const hostsGeneration = (): number => (globalThis as any)._hostsCacheGeneration || 0

/**
 * Migrate and normalize host config
 * - Convert id:'local' to hostname
 * - Normalize host ID to lowercase
 */
function migrateHost(host: Host): Host {
  const selfId = getSelfHostId() // Already lowercase

  // Migrate id:'local' to actual hostname
  if (host.id === 'local') {
    return {
      ...host,
      id: selfId,
      name: host.name || selfId,
    }
  }

  // Normalize host ID to lowercase for case-insensitive consistency
  return {
    ...host,
    id: host.id.toLowerCase(),
  }
}

/**
 * Load hosts configuration from environment variable or file
 * Priority: AIMAESTRO_HOSTS env var > .aimaestro/hosts.json > default self host
 */
export function loadHostsConfig(): Host[] {
  const generation = hostsGeneration()
  if (cachedHosts !== null) {
    if (cachedGeneration === generation) return cachedHosts
    loadStoredSelfAliases()
  }

  let hosts: Host[] = []

  // Try environment variable first
  const envHosts = process.env[HOSTS_ENV_VAR]
  if (envHosts) {
    try {
      const parsed = JSON.parse(envHosts) as Host[]
      hosts = validateHosts(parsed)
      console.log(`[Hosts] Loaded ${hosts.length} host(s) from ${HOSTS_ENV_VAR}`)
    } catch (error) {
      console.error(`[Hosts] Failed to parse ${HOSTS_ENV_VAR}:`, error)
    }
  }

  // Try file
  if (hosts.length === 0 && fs.existsSync(HOSTS_CONFIG_PATH)) {
    try {
      const fileContent = fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')
      const config = JSON.parse(fileContent) as HostsConfig
      hosts = validateHosts(config.hosts)
      console.log(`[Hosts] Loaded ${hosts.length} host(s) from ${HOSTS_CONFIG_PATH}`)
    } catch (error) {
      console.error(`[Hosts] Failed to load hosts config from file:`, error)
    }
  }

  // Default to self host only
  if (hosts.length === 0) {
    hosts = [getDefaultSelfHost()]
    console.log('[Hosts] No configuration found, using self host only')
  }

  cachedHosts = hosts
  cachedGeneration = generation
  return hosts
}

/**
 * Validate and filter hosts configuration
 * - Migrates legacy 'local' IDs to hostname
 * - Filters out disabled hosts
 * - Validates required fields
 * - Ensures self host exists
 */
function validateHosts(hosts: Host[]): Host[] {
  // Migrate and filter
  const migratedHosts = hosts.map(migrateHost)
  const enabledHosts = migratedHosts.filter(host => host.enabled !== false)

  // Validate required fields (type is no longer required)
  const validHosts = enabledHosts.filter(host => {
    if (!host.id || !host.name || !host.url) {
      console.warn(`[Hosts] Skipping invalid host config:`, host)
      return false
    }
    return true
  })

  // Ensure self host exists — use isSelfHost() which checks URL/aliases too,
  // so we can detect ourselves even after a hostname change
  const selfIdx = validHosts.findIndex(host => isSelfHost(host))
  if (selfIdx === -1) {
    validHosts.unshift(getDefaultSelfHost())
    console.log('[Hosts] Added default self host')
  } else {
    // Auto-migrate stale hostname: if isSelfHost(host) matched via URL/alias
    // but isSelf(host.id) fails, the hostname has changed — update the stored ID
    const selfHost = validHosts[selfIdx]
    if (!isSelf(selfHost.id)) {
      const newId = getSelfHostId()
      const oldId = selfHost.id
      console.log(`[Hosts] Hostname changed: '${oldId}' → '${newId}', auto-migrating`)
      // Merge old aliases + old hostname with current aliases so previous
      // hostnames (e.g., dock vs WiFi) remain recognizable by isSelf()
      const mergedAliases = Array.from(new Set([
        ...getSelfAliases(),
        ...(selfHost.aliases || []),
        oldId,
      ]))
      validHosts[selfIdx] = {
        ...selfHost,
        id: newId,
        aliases: mergedAliases,
      }
      // Persist the migration so it doesn't repeat every load
      setImmediate(() => {
        const all = loadAllHostsRaw()
        saveHosts(all.length ? all.map(h => (h.id === oldId ? validHosts[selfIdx] : h)) : validHosts)
        console.log('[Hosts] Persisted hostname migration to hosts.json')
      })
    }
  }

  return validHosts
}

// ============================================================================
// HOST ACCESSORS
// ============================================================================

/**
 * Get all configured hosts
 */
export function getHosts(): Host[] {
  return loadHostsConfig()
}

/**
 * Get a specific host by ID
 */
export function getHostById(hostId: string): Host | undefined {
  const hosts = getHosts()
  // Also check for legacy 'local' ID
  if (hostId === 'local') {
    return hosts.find(host => isSelf(host.id))
  }
  return hosts.find(host => host.id === hostId || host.id.toLowerCase() === hostId.toLowerCase())
}

/**
 * Find a host by any of its known identifiers (ID, URL, IP, or aliases)
 * Used for duplicate detection in mesh network
 *
 * @param identifier - Can be hostname, IP address, URL, or any alias
 * @returns The matching host, or undefined if not found
 */
export function findHostByAnyIdentifier(identifier: string): Host | undefined {
  if (!identifier) return undefined

  const hosts = getHosts()
  const identifierLower = identifier.toLowerCase()

  // Extract IP/hostname from URL if it's a URL
  let identifierHost = identifierLower
  try {
    const url = new URL(identifier)
    identifierHost = url.hostname.toLowerCase()
  } catch {
    // Not a URL, use as-is
  }

  for (const host of hosts) {
    // Check ID
    if (host.id.toLowerCase() === identifierLower) return host
    if (host.id.toLowerCase() === identifierHost) return host

    // Check URL
    if (host.url) {
      try {
        const hostUrl = new URL(host.url)
        if (hostUrl.hostname.toLowerCase() === identifierHost) return host
      } catch {
        // Invalid URL in host config
      }
    }

    // Check aliases
    if (host.aliases) {
      for (const alias of host.aliases) {
        const aliasLower = alias.toLowerCase()
        if (aliasLower === identifierLower) return host
        if (aliasLower === identifierHost) return host

        // Also check URL hostname in alias
        try {
          const aliasUrl = new URL(alias)
          if (aliasUrl.hostname.toLowerCase() === identifierHost) return host
        } catch {
          // Not a URL alias
        }
      }
    }
  }

  return undefined
}

/**
 * Check if a host with any of the given identifiers already exists
 * Returns the matching host if found, undefined otherwise
 *
 * @param identifiers - Array of IPs, hostnames, URLs to check
 */
export function findExistingHostByIdentifiers(identifiers: string[]): Host | undefined {
  for (const identifier of identifiers) {
    const existing = findHostByAnyIdentifier(identifier)
    if (existing) return existing
  }
  return undefined
}

/**
 * Get this machine's host configuration
 */
export function getSelfHost(): Host {
  const hosts = getHosts()
  const selfHost = hosts.find(host => isSelf(host.id))
  return selfHost || getDefaultSelfHost()
}

/**
 * Get all peer hosts (hosts that are not this machine)
 */
export function getPeerHosts(): Host[] {
  const hosts = getHosts()
  return hosts.filter(host => !isSelf(host.id))
}

// DEPRECATED: Use getSelfHost() instead
export function getLocalHost(): Host {
  return getSelfHost()
}

// DEPRECATED: Use getPeerHosts() instead
export function getRemoteHosts(): Host[] {
  return getPeerHosts()
}

/**
 * Clear the cached hosts configuration
 */
export function clearHostsCache(): void {
  cachedHosts = null
  ;(globalThis as any)._hostsCacheGeneration = hostsGeneration() + 1
  loadStoredSelfAliases()

  // Also clear the .mjs twin's cache. Both modules cache hosts.json independently
  // (different module systems), so when the .ts side writes hosts.json (circuit
  // breaker, sync, manual edit), the .mjs side must also invalidate.
  if (typeof (globalThis as any)._clearMjsHostsCache === 'function') {
    ;(globalThis as any)._clearMjsHostsCache()
  }
}

/**
 * Create example configuration file
 */
export function createExampleConfig(): HostsConfig {
  const selfId = getSelfHostId()
  // Get actual URL for self host - never localhost
  const selfHost = getSelfHost()
  return {
    hosts: [
      {
        id: selfId,
        name: selfId,
        url: selfHost.url,
        type: 'local',
        enabled: true,
        description: 'This machine',
      },
      {
        id: 'mac-mini',
        name: 'Mac Mini',
        url: 'http://100.80.12.6:23000',
        enabled: true,
        tailscale: true,
        tags: ['homelab', 'development'],
        description: 'Mac Mini via Tailscale VPN',
      },
      {
        id: 'cloud-server-1',
        name: 'Cloud Server 1',
        url: 'http://100.123.45.67:23000',
        enabled: false,
        tailscale: true,
        tags: ['cloud', 'production'],
        description: 'Cloud server for production workloads',
      },
    ],
  }
}

// ============================================================================
// HOST MANAGEMENT
// ============================================================================

/**
 * Save hosts configuration to file
 */
export function saveHosts(hosts: Host[]): { success: boolean; error?: string } {
  try {
    const configDir = path.dirname(HOSTS_CONFIG_PATH)
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true })
    }

    // Read existing config to preserve non-hosts fields (organization, etc.)
    let existing: HostsConfig = { hosts: [] }
    if (fs.existsSync(HOSTS_CONFIG_PATH)) {
      try {
        existing = JSON.parse(fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')) as HostsConfig
      } catch {
        // Corrupted file — start fresh but log it
        console.warn('[Hosts] Could not parse existing hosts.json, preserving only hosts array')
      }
    }

    const config: HostsConfig = { ...existing, hosts }
    fs.writeFileSync(HOSTS_CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8')
    clearHostsCache()

    return { success: true }
  } catch (error) {
    console.error('[Hosts] Failed to save hosts configuration:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to save configuration',
    }
  }
}

/**
 * Save hosts configuration with lock protection
 */
export async function saveHostsAsync(hosts: Host[]): Promise<{ success: boolean; error?: string }> {
  return withLock(() => saveHosts(hosts))
}

/**
 * Extract hostname/IP from a URL for duplicate detection
 */
function extractHostFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    return parsed.hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * Check if two hosts are the same machine based on URL/IP
 * This prevents duplicate hosts when hostname changes but IP stays the same
 */
function isSameHost(host1: Host, host2: Host): boolean {
  // Same ID is obviously the same
  if (host1.id.toLowerCase() === host2.id.toLowerCase()) return true

  // Same URL is the same host
  if (host1.url && host2.url) {
    const url1 = host1.url.toLowerCase()
    const url2 = host2.url.toLowerCase()
    if (url1 === url2) return true

    // Same IP in URL is the same host
    const ip1 = extractHostFromUrl(host1.url)
    const ip2 = extractHostFromUrl(host2.url)
    if (ip1 && ip2 && ip1 === ip2) return true
  }

  // Check aliases overlap — exclude Docker/container bridge IPs which are
  // identical on every host (172.17.x, 172.18.x, 172.19.x, etc.)
  const isDockerBridgeIP = (ip: string) => /^(172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|http:\/\/172\.(1[6-9]|2\d|3[01])\.\d+\.\d+:\d+)$/.test(ip)
  const aliases1 = new Set(
    (host1.aliases || []).filter(a => !isDockerBridgeIP(a)).map(a => a.toLowerCase())
  )
  const aliases2 = (host2.aliases || []).filter(a => !isDockerBridgeIP(a))
  for (const alias of aliases2) {
    if (aliases1.has(alias.toLowerCase())) return true
  }

  return false
}

/**
 * Add a new host
 * Includes duplicate detection by URL/IP to prevent same machine with different hostnames
 */
export function addHost(host: Host): { success: boolean; host?: Host; error?: string; existingHost?: Host } {
  try {
    const currentHosts = allHostsForWrite()

    // Check for duplicate by ID
    const existingById = currentHosts.find(h => h.id.toLowerCase() === host.id.toLowerCase())
    if (existingById) {
      return {
        success: false,
        error: `Host with ID '${host.id}' already exists`,
        existingHost: existingById,
      }
    }

    // Check for duplicate by URL/IP (prevents same machine with different hostname)
    const existingByUrl = currentHosts.find(h => isSameHost(h, host))
    if (existingByUrl) {
      console.warn(`[Hosts] Duplicate detected: '${host.id}' has same URL/IP as '${existingByUrl.id}'`)
      return {
        success: false,
        error: `Host '${host.id}' appears to be the same machine as '${existingByUrl.id}' (same URL: ${host.url}). Use the existing host or remove it first.`,
        existingHost: existingByUrl,
      }
    }

    const updatedHosts = [...currentHosts, host]
    const result = saveHosts(updatedHosts)
    if (!result.success) {
      return result
    }

    return { success: true, host }
  } catch (error) {
    console.error('[Hosts] Failed to add host:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to add host',
    }
  }
}

/**
 * Add a new host with lock protection
 */
export async function addHostAsync(host: Host): Promise<{ success: boolean; host?: Host; error?: string }> {
  return withLock(() => addHost(host))
}

/**
 * Update an existing host
 */
export function updateHost(
  hostId: string,
  updates: Partial<Host>
): { success: boolean; host?: Host; error?: string } {
  try {
    const currentHosts = allHostsForWrite()

    const hostIndex = currentHosts.findIndex(h => h.id === hostId)
    if (hostIndex === -1) {
      return {
        success: false,
        error: `Host with ID '${hostId}' not found`,
      }
    }

    if (updates.id && updates.id !== hostId) {
      return {
        success: false,
        error: 'Cannot change host ID',
      }
    }

    // Prevent disabling self host
    const existingHost = currentHosts[hostIndex]
    if (isSelf(existingHost.id) && updates.enabled === false) {
      return {
        success: false,
        error: 'Cannot disable self host',
      }
    }

    const updatedHost = { ...existingHost, ...updates, id: hostId }
    const updatedHosts = [...currentHosts]
    updatedHosts[hostIndex] = updatedHost

    const result = saveHosts(updatedHosts)
    if (!result.success) {
      return result
    }

    return { success: true, host: updatedHost }
  } catch (error) {
    console.error('[Hosts] Failed to update host:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update host',
    }
  }
}

/**
 * Load ALL hosts from hosts.json without filtering by enabled status.
 * Used by circuit breaker reactivation flow where we need to find disabled hosts.
 */
/**
 * The list a write starts from: every host in the file, disabled ones included. getHosts() hides disabled hosts,
 * and saving its list erased them (how Leonidas, an offline host kept on purpose, left two hosts' lists).
 */
function allHostsForWrite(): Host[] {
  const raw = loadAllHostsRaw()
  return raw.length ? raw : getHosts()
}

export function loadAllHostsRaw(): Host[] {
  try {
    if (!fs.existsSync(HOSTS_CONFIG_PATH)) {
      return [getDefaultSelfHost()]
    }
    const fileContent = fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')
    const config = JSON.parse(fileContent) as HostsConfig
    return config.hosts.map(migrateHost)
  } catch (error) {
    console.error('[Hosts] Failed to load raw hosts:', error)
    return []
  }
}

/**
 * Update a host in the raw (unfiltered) host list.
 * Unlike updateHost(), this can find and update disabled hosts.
 * Refuses to disable the self host.
 */
export function updateHostRaw(
  hostId: string,
  updates: Partial<Host>
): { success: boolean; host?: Host; error?: string } {
  try {
    const allHosts = loadAllHostsRaw()
    const hostIndex = allHosts.findIndex(
      h => h.id.toLowerCase() === hostId.toLowerCase()
    )
    if (hostIndex === -1) {
      return { success: false, error: `Host '${hostId}' not found` }
    }

    // Prevent disabling self host
    if (isSelf(allHosts[hostIndex].id) && updates.enabled === false) {
      return { success: false, error: 'Cannot disable self host' }
    }

    const updatedHost = { ...allHosts[hostIndex], ...updates, id: allHosts[hostIndex].id }
    allHosts[hostIndex] = updatedHost

    const result = saveHosts(allHosts)
    if (!result.success) {
      return result
    }

    return { success: true, host: updatedHost }
  } catch (error) {
    console.error('[Hosts] Failed to update host (raw):', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update host',
    }
  }
}

/**
 * Delete a host
 */
export function deleteHost(hostId: string): { success: boolean; error?: string } {
  try {
    const currentHosts = allHostsForWrite()

    const host = currentHosts.find(h => h.id === hostId)
    if (!host) {
      return {
        success: false,
        error: `Host with ID '${hostId}' not found`,
      }
    }

    // Prevent deleting self host
    if (isSelf(host.id)) {
      return {
        success: false,
        error: 'Cannot delete self host',
      }
    }

    const updatedHosts = currentHosts.filter(h => h.id !== hostId)
    const result = saveHosts(updatedHosts)
    if (!result.success) {
      return result
    }

    return { success: true }
  } catch (error) {
    console.error('[Hosts] Failed to delete host:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete host',
    }
  }
}

// ============================================================================
// ORGANIZATION MANAGEMENT
// ============================================================================

/**
 * Validation regex for organization name
 * Must be 1-63 characters, lowercase alphanumeric + hyphens
 * Must start with letter, cannot start/end with hyphen
 */
const ORGANIZATION_REGEX = /^[a-z][a-z0-9-]{0,61}[a-z0-9]$|^[a-z]$/

/**
 * Validate organization name format
 */
export function isValidOrganizationName(name: string): boolean {
  return ORGANIZATION_REGEX.test(name)
}

/**
 * Get the current organization name from hosts config
 * Returns null if not set
 */
export function getOrganization(): string | null {
  try {
    if (!fs.existsSync(HOSTS_CONFIG_PATH)) {
      return null
    }
    const fileContent = fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')
    const config = JSON.parse(fileContent) as HostsConfig
    return config.organization || null
  } catch (error) {
    console.error('[Hosts] Failed to read organization:', error)
    return null
  }
}

/**
 * Get full organization info (name, when set, who set it)
 */
export function getOrganizationInfo(): {
  organization: string | null
  setAt: string | null
  setBy: string | null
} {
  try {
    if (!fs.existsSync(HOSTS_CONFIG_PATH)) {
      return { organization: null, setAt: null, setBy: null }
    }
    const fileContent = fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')
    const config = JSON.parse(fileContent) as HostsConfig
    return {
      organization: config.organization || null,
      setAt: config.organizationSetAt || null,
      setBy: config.organizationSetBy || null,
    }
  } catch (error) {
    console.error('[Hosts] Failed to read organization info:', error)
    return { organization: null, setAt: null, setBy: null }
  }
}

/**
 * Check if organization is set
 */
export function hasOrganization(): boolean {
  return getOrganization() !== null
}

/**
 * Set the organization name
 * Can only be set once - returns error if already set
 *
 * @param name - Organization name (1-63 chars, lowercase alphanumeric + hyphens)
 * @param setBy - Host ID that is setting the organization (optional, defaults to self)
 */
export function setOrganization(
  name: string,
  setBy?: string
): { success: boolean; error?: string } {
  try {
    // Validate name format
    if (!isValidOrganizationName(name)) {
      return {
        success: false,
        error: 'Invalid organization name. Must be 1-63 lowercase characters (letters, numbers, hyphens). Must start with a letter and cannot start/end with a hyphen.',
      }
    }

    // Read existing config
    let config: HostsConfig = { hosts: [] }
    if (fs.existsSync(HOSTS_CONFIG_PATH)) {
      const fileContent = fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')
      config = JSON.parse(fileContent) as HostsConfig
    }

    // Check if already set
    if (config.organization) {
      return {
        success: false,
        error: `Organization already set to "${config.organization}". Cannot change organization name.`,
      }
    }

    // Set organization
    config.organization = name.toLowerCase()
    config.organizationSetAt = new Date().toISOString()
    config.organizationSetBy = setBy || getSelfHostId()

    // Ensure directory exists
    const configDir = path.dirname(HOSTS_CONFIG_PATH)
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true })
    }

    // Save config
    fs.writeFileSync(HOSTS_CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8')
    clearHostsCache()

    console.log(`[Hosts] Organization set to "${name}" by ${config.organizationSetBy}`)
    return { success: true }
  } catch (error) {
    console.error('[Hosts] Failed to set organization:', error)
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to set organization',
    }
  }
}

/**
 * Adopt organization from a peer during mesh sync
 * Only succeeds if local organization is NOT set
 *
 * @param organization - Organization name from peer
 * @param setAt - When the peer set it (ISO timestamp)
 * @param setBy - Which host originally set it
 */
export function adoptOrganization(
  organization: string,
  setAt: string,
  setBy: string
): { success: boolean; adopted: boolean; error?: string } {
  try {
    // Read existing config
    let config: HostsConfig = { hosts: [] }
    if (fs.existsSync(HOSTS_CONFIG_PATH)) {
      const fileContent = fs.readFileSync(HOSTS_CONFIG_PATH, 'utf-8')
      config = JSON.parse(fileContent) as HostsConfig
    }

    // If we already have an organization, check for conflict
    if (config.organization) {
      if (config.organization === organization) {
        // Same organization, nothing to do
        return { success: true, adopted: false }
      }
      // Different organization - this is a conflict
      return {
        success: false,
        adopted: false,
        error: `Organization mismatch: local is "${config.organization}", peer is "${organization}". Cannot join incompatible networks.`,
      }
    }

    // Adopt the peer's organization
    config.organization = organization.toLowerCase()
    config.organizationSetAt = setAt
    config.organizationSetBy = setBy

    // Ensure directory exists
    const configDir = path.dirname(HOSTS_CONFIG_PATH)
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true })
    }

    // Save config
    fs.writeFileSync(HOSTS_CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8')
    clearHostsCache()

    console.log(`[Hosts] Adopted organization "${organization}" from ${setBy}`)
    return { success: true, adopted: true }
  } catch (error) {
    console.error('[Hosts] Failed to adopt organization:', error)
    return {
      success: false,
      adopted: false,
      error: error instanceof Error ? error.message : 'Failed to adopt organization',
    }
  }
}
