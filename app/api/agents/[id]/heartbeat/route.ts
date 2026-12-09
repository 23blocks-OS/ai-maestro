import { NextRequest, NextResponse } from 'next/server'
import { heartbeat } from '@/services/sessions-service'
import { toResponse } from '@/app/api/_helpers'
import { getAgent, getAgentByName } from '@/lib/agent-registry'
import { checkRemoteAgentBearer } from '@/lib/remote-agent-client'

export const dynamic = 'force-dynamic'

/**
 * POST /api/agents/:id/heartbeat
 * Standalone agents call this periodically to appear in the dashboard.
 * Body: { status?: 'active' | 'idle' | 'waiting' }
 * An agent with a token must send it as a bearer: heartbeat() checks it (services/sessions-service.ts).
 * A remote agent (deployment.cloud.provider 'remote') must send the value of its hostTokenSecret as that bearer.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const refused = await checkRemoteAgentBearer(getAgent(id) || getAgentByName(id), request.headers.get('authorization'))
    if (refused) return NextResponse.json({ success: false, error: refused.error }, { status: refused.status })
    const body = await request.json().catch(() => ({}))
    const result = heartbeat(id, body.status, body.claudeSessionId, body.credentialSeen, request.headers.get('authorization'))
    return toResponse(result)
  } catch (error) {
    console.error('[Heartbeat API] Error:', error)
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
