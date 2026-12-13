import { NextRequest } from 'next/server'
import { restartAgentRequest } from '@/services/agents-wake-service'
import { toResponse } from '@/app/api/_helpers'

/**
 * POST /api/agents/[id]/restart
 * A person's "Restart now": stop the agent's program and start it again in the same conversation. 409 with the
 * reason, and nothing stopped, while a question, approval, running turn or unsent text is open. Proxied to the
 * agent's host (services/agents-wake-service.ts, shared with the headless router).
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const body = await request.json().catch(() => ({}))
  return toResponse(await restartAgentRequest(id, body))
}
