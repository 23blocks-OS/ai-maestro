import { pollEmailOAuth } from '@/services/email-oauth-service'
import { toResponse } from '@/app/api/_helpers'

/** POST /api/email/oauth/poll { flow }: the flow's status (a device code flow asks Microsoft at most once per interval) */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  return toResponse(await pollEmailOAuth(body))
}
