/**
 * POST /api/agents/{id}/avatar — upload a picture as the agent's avatar (multipart field "file").
 * GET  /api/agents/{id}/avatar[?size=128|256] — the stored WebP.
 * See services/agent-avatar-service.ts.
 */
import { NextRequest } from 'next/server'
import { readAgentAvatar, receiveAvatarUpload } from '@/services/agent-avatar-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(await receiveAvatarUpload(id, request))
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const q = request.nextUrl.searchParams
  const result = readAgentAvatar(id, q.get('size'), q.has('v'))
  if (!Buffer.isBuffer(result.data)) return toResponse(result)
  return new Response(new Uint8Array(result.data), { status: 200, headers: result.headers })
}
