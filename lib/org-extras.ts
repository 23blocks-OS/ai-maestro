/**
 * Fields an optional part of an installation adds to an organization record: none in this one. The organization
 * record, service and page call these, so a part that adds fields replaces only this file.
 */
export type OrgExtras = Record<never, never>

/** The record keys these fields use */
export const ORG_EXTRA_KEYS: readonly string[] = []
