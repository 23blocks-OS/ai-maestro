/**
 * Portable Agent Types
 * Types for exporting and importing agents between AI Maestro instances
 */

import type { Agent, Repository, AMPExternalRegistration } from './agent'
import type { EstateReport } from '@/lib/agent-estate'

/**
 * Export manifest that describes the exported agent package
 */
export interface AgentExportManifest {
  version: string              // Export format version (e.g., "1.0.0")
  exportedAt: string           // ISO timestamp
  exportedFrom: {
    hostname: string           // Source machine hostname
    platform: string           // Source OS platform
    aiMaestroVersion: string   // AI Maestro version
  }
  agent: {
    id: string                 // Original agent ID
    name: string               // Agent name (primary identifier)
    label?: string             // Optional display label
    // Deprecated fields for backwards compatibility
    alias?: string             // DEPRECATED: Use name instead
    displayName?: string       // DEPRECATED: Use label instead
  }
  contents: {
    hasRegistry: boolean       // Has registry.json (agent metadata)
    hasDatabase: boolean       // Has agent.db (CozoDB database)
    hasMessages: boolean       // Has messages directory
    messageStats?: {
      inbox: number            // Number of inbox messages
      sent: number             // Number of sent messages
      archived: number         // Number of archived messages
    }
    // Skills support (v1.1.0)
    hasSkills?: boolean        // Has skills directory
    skillStats?: {
      marketplace: number      // Number of marketplace skills
      aiMaestro: number        // Number of AI Maestro skills
      custom: number           // Number of custom skills
    }
    hasHooks?: boolean         // Has hooks directory
    // AMP Identity support (v1.2.0)
    hasKeys?: boolean          // Has keys directory (Ed25519 keypair)
    hasRegistrations?: boolean // Has external provider registrations
    devices?: 'included' | 'left-out' // It has devices (ADP); their key is in the export only when asked
    registrationProviders?: string[] // List of registered providers (e.g., ["crabmail"])
    // Real identity and the rest of the agent (v1.3.0)
    amp?: {                    // The AMP identity in amp/ (config.json, keys/public.pem; private key only in amp/sealed.json)
      address: string
      tenant?: string
      publicKeyHex: string
      fingerprint: string
      sealed: boolean          // amp/sealed.json is there (a transfer); a plain export never has it
    }
    hasSchedule?: boolean      // schedule.json
    hostSchedules?: number     // host-schedules.json: its entries in the host-wide schedules.json
    transcriptsFrom?: string   // transcripts/ came from ~/.claude/projects/<encoding of this folder>
    workingFolder?: string     // workdir.tar holds this folder's files
    estate?: EstateReport // F168: what estate.yaml asked; carried items are in estate/
  }
  // Git repositories the agent works with (for cloning on import)
  repositories?: PortableRepository[]
  checksum?: string            // Optional SHA-256 checksum of contents
}

/**
 * Repository info for portable export (excludes local paths)
 */
export interface PortableRepository {
  name: string                 // Friendly name
  remoteUrl: string            // Git remote URL (required for cloning)
  defaultBranch?: string       // Default branch
  isPrimary?: boolean          // Is this the primary repo
  originalPath?: string        // Original local path (for reference only)
}

/**
 * Import options when importing an agent
 */
export interface AgentImportOptions {
  newName?: string             // Override the agent name
  newAlias?: string            // DEPRECATED: Use newName instead
  newId?: boolean              // Generate a new ID instead of keeping original
  skipMessages?: boolean       // Don't import messages
  overwrite?: boolean          // Overwrite existing agent with same name

  // Repository handling
  cloneRepositories?: boolean  // Whether to clone repos on import
  repositoryMappings?: RepositoryMapping[]  // Custom path mappings for repos

  // Skills & hooks handling (v1.1.0)
  skipSkills?: boolean         // Don't import skills
  skipHooks?: boolean          // Don't import hooks

  // AMP Identity handling (v1.2.0)
  skipKeys?: boolean           // Don't import keys (will generate new ones)
  skipRegistrations?: boolean  // Don't import external provider registrations
  renameOrganization?: boolean // Accept a package from another organization: its address moves to this one (v1.3.0)
  allowUnsealedKey?: boolean   // Accept a private key in clear (a package from before v1.3.0) for this one import
}

/**
 * Mapping of repository to local path on target machine
 */
export interface RepositoryMapping {
  remoteUrl: string            // The git remote URL to identify the repo
  localPath: string            // Where to clone or find the repo on target
  skip?: boolean               // Skip this repo (don't clone)
}

/**
 * Import result after importing an agent
 */
export interface AgentImportResult {
  success: boolean
  agent?: Agent
  warnings: string[]           // Non-fatal issues encountered
  errors: string[]             // Fatal errors
  stats: {
    registryImported: boolean
    databaseImported: boolean
    messagesImported: {
      inbox: number
      sent: number
      archived: number
    }
    repositoriesCloned?: number  // Number of repos cloned
    repositoriesSkipped?: number // Number of repos skipped
    // AMP Identity stats (v1.2.0)
    keysImported?: boolean       // Were keys imported?
    keysGenerated?: boolean      // Were new keys generated?
    devicesImported?: boolean    // Were its devices and their key imported?
    registrationsImported?: number // Number of provider registrations imported
    workingFolderImported?: boolean // workdir.tar was unpacked into the working folder (v1.3.0)
    estateFilesImported?: number   // F168: files written from estate/ under the home folder
    transcriptsImported?: boolean   // Claude Code transcripts were copied (v1.3.0)
    schedulesImported?: number      // entries of host-schedules.json added to this host's schedules.json
  }
  // Details about repository handling
  repositoryResults?: RepositoryImportResult[]
  // Ed25519 signature by the installed private key over this transfer's key id and the agent id (v1.3.0, lib/transfer-seal)
  identityProof?: string
}

/**
 * Result of importing/cloning a single repository
 */
export interface RepositoryImportResult {
  name: string
  remoteUrl: string
  status: 'cloned' | 'skipped' | 'exists' | 'failed'
  localPath?: string           // Where the repo now exists
  error?: string               // Error message if failed
}

/**
 * Export result returned by the export API
 */
export interface AgentExportResult {
  success: boolean
  filename?: string
  size?: number
  manifest?: AgentExportManifest
  error?: string
}
