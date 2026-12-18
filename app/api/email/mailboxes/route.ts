import { connectMailbox } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** POST /api/email/mailboxes: connect a mailbox (the password goes to the vault and is never returned) */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  return toResponse(await connectMailbox(body, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
