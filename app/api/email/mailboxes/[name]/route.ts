import { disconnectMailbox } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** DELETE /api/email/mailboxes/:name: disconnect, and delete its password from the vault */
export async function DELETE(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  return toResponse(await disconnectMailbox(name, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
