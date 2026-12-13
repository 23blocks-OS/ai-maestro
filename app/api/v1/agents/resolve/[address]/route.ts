/**
 * AMP v1 Agent Address Resolution
 *
 * GET /api/v1/agents/resolve/:address
 *
 * Thin wrapper - business logic in services/amp-service.ts
 */

import { NextRequest, NextResponse } from 'next/server'
import { resolveAgentAddressInMesh } from '@/services/amp-service'
import { MESH_OK_HEADER } from '@/lib/access-token.mjs'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ address: string }> }
) {
  const authHeader = request.headers.get('Authorization')
  const { address } = await params

  const result = await resolveAgentAddressInMesh(authHeader, address, request.headers.get('X-Forwarded-From'), request.headers.get(MESH_OK_HEADER) === '1')
  return NextResponse.json(result.data!, { status: result.status })
}
