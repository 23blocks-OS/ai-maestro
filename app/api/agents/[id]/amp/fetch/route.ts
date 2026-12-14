import { NextRequest } from 'next/server'
import { fetchExternalMailRequest, externalMailStatusRequest } from '@/services/agents-wake-service'
import { toResponse } from '@/app/api/_helpers'

/** POST: pull the agent's outside AMP mail now (202; F169). GET: its outside registrations and last results. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const body = await request.json().catch(() => ({}))
  return toResponse(await fetchExternalMailRequest(id, body))
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(await externalMailStatusRequest(id))
}
