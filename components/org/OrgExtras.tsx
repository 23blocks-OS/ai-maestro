'use client'

/** The extra fields of an organization (lib/org-extras): none in this installation */
import type { OrgExtras } from '@/lib/org-extras'

export function OrgExtrasFields(_props: { org?: OrgExtras | null; onChange: (fields: Record<string, unknown>) => void }) {
  return null
}

export function OrgExtrasSummary(_props: { org: OrgExtras }) {
  return null
}
