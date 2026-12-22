/**
 * GET  /api/calls  — calls on this host, newest first (?caller= ?callee= ?active=1 filter)
 * POST /api/calls  — { caller, callee, ttlSeconds? } start a call (state: inviting)
 */

import { NextRequest } from 'next/server'
import { getCalls, startCallFromRequest } from '@/services/calls-service'
import { callerFromHeaders } from '@/lib/caller-identity'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams
  return toResponse(getCalls({ caller: q.get('caller'), callee: q.get('callee'), active: q.get('active') === '1' }))
}

export async function POST(request: NextRequest) {
  // A JSON null or number is not a body: treat it as empty rather than failing with a 500
  const parsed = await request.json().catch(() => ({}))
  const body = parsed && typeof parsed === 'object' ? parsed : {}
  return toResponse(await startCallFromRequest(body, undefined, callerFromHeaders(request.headers)))
}
