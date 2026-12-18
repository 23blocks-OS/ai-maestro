import { removeEmailAddress, updateEmailAddress } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

type Params = { params: Promise<{ name: string; address: string }> }

/** PUT /api/email/mailboxes/:name/addresses/:address: agent, rules and switches of one address ("default" = all other mail) */
export async function PUT(request: Request, { params }: Params) {
  const { name, address } = await params
  const body = await request.json().catch(() => null)
  return toResponse(await updateEmailAddress(name, address, body, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}

/** DELETE /api/email/mailboxes/:name/addresses/:address: take the address off the list */
export async function DELETE(request: Request, { params }: Params) {
  const { name, address } = await params
  return toResponse(await removeEmailAddress(name, address, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
