import { NextRequest } from 'next/server'
import { rotateRemoteTokens } from '@/services/agents-core-service'
import { toResponse } from '@/app/api/_helpers'

/**
 * POST /api/agents/[id]/rotate-tokens
 * New tokens for a remote agent, given once; the old ones work until the agent uses the new ones (F154)
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await request.json().catch(() => ({}))
  return toResponse(await rotateRemoteTokens(id, body))
}
