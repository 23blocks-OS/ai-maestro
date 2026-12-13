import { NextRequest } from 'next/server'
import { remotePartsCall } from '@/services/remote-parts-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/**
 * POST /api/agents/:id/parts { op, args }: a remote agent's parts (its cerebellum, in its own machine) use this host's
 * devices, voice, calls and chat as that agent. Its host bearer is required (F162, services/remote-parts-service.ts).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await request.json().catch(() => null)
  return toResponse(await remotePartsCall(id, request.headers.get('authorization'), body))
}
