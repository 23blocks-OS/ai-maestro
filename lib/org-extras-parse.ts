/** Server side of lib/org-extras: no extra fields in this installation */
/** Check the extra fields a client sent: the values to store (null removes one), or the field in error */
export function parseOrgExtras(_params: Record<string, unknown>): { extras: Record<string, unknown> } | { field: string; error: string } {
  return { extras: {} }
}
