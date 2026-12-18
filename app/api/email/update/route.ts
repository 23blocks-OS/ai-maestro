import { updateEmailGateway } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** POST /api/email/update: switch to the pinned version, back to the old one if it is not healthy in 2 minutes */
export async function POST(request: Request) {
  return toResponse(await updateEmailGateway(request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
