/**
 * GET /api/calls/:id  — one call and its current state
 */

import { NextRequest } from 'next/server'
import { getCallById } from '@/services/calls-service'
import { callerFromHeaders } from '@/lib/caller-identity'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(getCallById(id, callerFromHeaders(request.headers)))
}
