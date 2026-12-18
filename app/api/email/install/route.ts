import { installEmailGateway } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** POST /api/email/install: download the pinned email gateway and check its SHA-256 */
export async function POST(request: Request) {
  return toResponse(await installEmailGateway(request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
