import { getEmailChanges } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/** GET /api/email/changes?limit=: the change log, newest first */
export async function GET(request: Request) {
  return toResponse(getEmailChanges(new URL(request.url).searchParams.get('limit')))
}
