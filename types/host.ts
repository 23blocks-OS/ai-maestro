/**
 * Host Configuration Types
 *
 * In a mesh network, every host is identified by its hostname.
 * There is no "local" vs "remote" distinction - just hosts with URLs.
 */

/**
 * A host in the mesh network
 *
 * id: The hostname (e.g., 'macbook-pro', 'mac-mini')
 * url: How to reach this host's API (e.g., 'http://localhost:23000')
 */
export interface Host {
  /** Unique identifier = hostname (e.g., "macbook-pro", "mac-mini") */
  id: string

  /** Human-readable display name */
  name: string

  /** Base URL for the AI Maestro API (e.g., "http://10.0.0.5:23000") */
  url: string

  /**
   * All known ways to reach this host (IPs, hostnames, URLs)
   * Used for duplicate detection and fallback connections
   * Examples: ['10.0.0.5', '100.104.178.57', 'macbook-pro.local', 'http://10.0.0.5:23000']
   */
  aliases?: string[]

  /** Whether this host is enabled */
  enabled?: boolean

  /** Reason the host was disabled (e.g. "circuit-breaker: 3 consecutive failures") */
  offlineReason?: string

  /** ISO timestamp when the host was disabled */
  offlineSince?: string

  /** Whether this host is accessed via Tailscale VPN */
  tailscale?: boolean

  /**
   * The access token this host asks for (F058), sent as `Authorization: Bearer` on every call and WebSocket to it.
   * Lives in hosts.json only; the API never returns it.
   */
  token?: string

  /** In API answers only: whether hosts.json holds a token for this host (the token itself is never sent) */
  hasToken?: boolean

  /** In API answers only: how this host's address travels (urlTransport in lib/access-token.mjs) */
  transport?: 'https' | 'loopback' | 'tailscale' | 'http'

  /** In API answers, this host only: its own access gate (F058). null when unknown */
  access?: { token: boolean; loopback: string; amp: string } | null

  /** Custom tags for organization */
  tags?: string[]

  /** Description of the host */
  description?: string

  /** When this host was synced (ISO timestamp) */
  syncedAt?: string

  /** How this host was added (manual, peer-registration, peer-exchange) */
  syncSource?: string

  /** Last successful sync timestamp */
  lastSyncSuccess?: string

  /** Last sync error message */
  lastSyncError?: string

  // DEPRECATED: type field is no longer meaningful
  // In a mesh network, all hosts are equal. Use isSelf for self-detection.
  // Kept for backward compatibility during migration - will be removed.
  type?: 'local' | 'remote'

  /** Whether this host is the current machine (set by API, not stored) */
  isSelf?: boolean

  /** Runtime capabilities detected on this host */
  capabilities?: {
    docker?: boolean
    dockerVersion?: string
    cloud?: {
      aws?: boolean          // AWS CLI + terraform both available and configured
      terraform?: boolean    // terraform CLI on PATH
      awsRegion?: string     // default region from profile
    }
  }
}

export interface HostsConfig {
  /** Organization/network name - used as tenant in AMP addresses */
  organization?: string

  /** ISO timestamp when organization was first set */
  organizationSetAt?: string

  /** Host ID that first set the organization (leader) */
  organizationSetBy?: string

  /** List of configured hosts */
  hosts: Host[]
}

// Note: isSelf() and getSelfHostId() are in lib/hosts-config.ts (server-side only)
// because they require the `os` module which doesn't work in browsers.
