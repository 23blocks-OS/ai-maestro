import { pasteEmailOAuth } from '@/services/email-oauth-service'
import { toResponse } from '@/app/api/_helpers'

/** POST /api/email/oauth/paste { flow, url }: the address of the tab the provider sent back, when it could not load */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  return toResponse(await pasteEmailOAuth(body))
}
