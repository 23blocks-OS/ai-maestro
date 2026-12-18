import { suggestEmailServers } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/** GET /api/email/servers?address=: the IMAP and SMTP servers for an address, when the provider is known */
export async function GET(request: Request) {
  return toResponse(await suggestEmailServers(new URL(request.url).searchParams.get('address')))
}
