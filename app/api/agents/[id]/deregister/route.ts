import { NextRequest } from 'next/server'
import { deregisterRemoteAgent } from '@/services/agents-core-service'
import { toResponse } from '@/app/api/_helpers'

/**
 * POST /api/agents/[id]/deregister
 * A remote agent out of service before its platform suspends its machine: it reads hibernated at once (F158)
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(deregisterRemoteAgent(id))
}
