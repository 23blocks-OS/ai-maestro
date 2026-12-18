import { restartEmailGateway } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** POST /api/email/restart { fromNow? }: restart the email gateway; fromNow skips mail that came while it was stopped */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}))
  return toResponse(await restartEmailGateway(body, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
