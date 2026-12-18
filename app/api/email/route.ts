import { getEmailState } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/** GET /api/email: the gateway, each mailbox, each address and its status (F170). Never a secret. */
export async function GET() {
  return toResponse(await getEmailState())
}
