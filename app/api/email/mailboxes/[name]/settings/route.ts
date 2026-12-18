import { updateMailboxSettings } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** PUT /api/email/mailboxes/:name/settings: the mailbox-wide rules and who may receive mail */
export async function PUT(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const body = await request.json().catch(() => null)
  return toResponse(await updateMailboxSettings(name, body, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
