import { NextResponse } from 'next/server'
import { installEmailGatewayFromFile } from '@/services/email-gateway-service'
import { toResponse } from '@/app/api/_helpers'
import { CLIENT_ADDRESS_HEADER } from '@/lib/access-token.mjs'
import { MAX_BUNDLE_BYTES } from '@/lib/email-gateway'

/** POST /api/email/install/file: install from an uploaded file (the body); it must have the pinned SHA-256 */
export async function POST(request: Request) {
  const tooLarge = () => NextResponse.json({ error: 'payload_too_large', message: 'The file is too large' }, { status: 413 })
  if (Number(request.headers.get('content-length') || 0) > MAX_BUNDLE_BYTES) return tooLarge()
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_BUNDLE_BYTES) { await reader.cancel(); return tooLarge() }
    chunks.push(value)
  }
  return toResponse(await installEmailGatewayFromFile(Buffer.concat(chunks), request.headers.get(CLIENT_ADDRESS_HEADER) || 'unknown'))
}
