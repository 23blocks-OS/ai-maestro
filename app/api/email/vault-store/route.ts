import { chooseEmailFileVault } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'

/** POST /api/email/vault-store { backend: 'file' }: use the vault's encrypted file store on this host */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  return toResponse(chooseEmailFileVault(body, request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
