import { changeMailboxPassword } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** PUT /api/email/mailboxes/:name/password { password, username?, imap?, smtp? }: write only */
export async function PUT(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const body = await request.json().catch(() => null)
  return toResponse(await changeMailboxPassword(name, body, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
