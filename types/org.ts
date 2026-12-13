
/**
 * An organization record: the name and description behind an `org:<id>` tag.
 *
 * The id is the tag value (lowercase slug), so agents are linked to an organization by their tags,
 * not by a second list. A record is optional: an organization that only exists as tags is still listed.
 * Records live on the host where they were created; the Org page joins every host's records by id.
 */
export interface Organization {
  /** The `org:` tag value: lowercase letters, digits and hyphens */
  id: string
  name: string
  description?: string
  /** When an agent of this company restarts to load changed MCP servers (services/mcp-restart-service.ts). Unset: the defaults */
  mcpRestart?: OrgMcpRestart
  createdAt: string
  updatedAt: string
}

/** A record as a host returns it, with the host that stores it */
export interface OrganizationRecord extends Organization {
  hostId: string
}

/** Minutes an agent must be Ready, and minutes with no person at its terminal, before an MCP restart (defaults 2 and 10) */
export interface OrgMcpRestart {
  readyMinutes?: number
  personMinutes?: number
}
