import { checkMailboxNow } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'

/** POST /api/email/mailboxes/:name/check: sign in and read the recent headers again ("Check now") */
export async function POST(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  return toResponse(await checkMailboxNow(name))
}
