import { testEmailSend } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** POST /api/email/mailboxes/:name/addresses/:address/send-test: the From test; Send turns on only when it passes */
export async function POST(request: Request, { params }: { params: Promise<{ name: string; address: string }> }) {
  const { name, address } = await params
  return toResponse(await testEmailSend(name, address, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
