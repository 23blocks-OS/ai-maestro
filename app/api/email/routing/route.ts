import { getEmailRouting } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/** GET /api/email/routing: the generated routing.yaml (no secrets), for support */
export async function GET() {
  return toResponse(getEmailRouting())
}
