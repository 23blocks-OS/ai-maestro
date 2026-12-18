import { startEmailOAuth } from '@/services/email-oauth-service'
import { toResponse } from '@/app/api/_helpers'

/** POST /api/email/oauth/start: Sign in with Google or Microsoft; answers the flow handle and where to sign in, never a secret */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  return toResponse(await startEmailOAuth(body))
}
