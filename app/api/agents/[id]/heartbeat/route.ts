import { NextRequest, NextResponse } from 'next/server'
import { heartbeat } from '@/services/sessions-service'
import { toResponse } from '@/app/api/_helpers'
import { getAgent, getAgentByName } from '@/lib/agent-registry'
import { readAgentToken } from '@/lib/agent-token.mjs'
import { bearerOf, sameToken } from '@/lib/access-token.mjs'

export const dynamic = 'force-dynamic'

/**
 * POST /api/agents/:id/heartbeat
 * Standalone agents call this periodically to appear in the dashboard.
 * Body: { status?: 'active' | 'idle' | 'waiting' }
 *
 * An agent that has a token (a container agent, lib/agent-token.mjs) must send it as a bearer; anything else is 401.
 * An agent without one is unchanged.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const agent = getAgent(id) || getAgentByName(id)
    const token = agent ? readAgentToken(agent.id) : ''
    if (token && !sameToken(bearerOf({ authorization: request.headers.get('authorization') || undefined }) || '', token)) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    }
    const body = await request.json().catch(() => ({}))
    const result = heartbeat(id, body.status, body.claudeSessionId, body.credentialSeen)
    return toResponse(result)
  } catch (error) {
    console.error('[Heartbeat API] Error:', error)
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
