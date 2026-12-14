import { NextRequest } from 'next/server'
import { listMessages, sendMessage } from '@/services/agents-messaging-service'
import { toResponse } from '@/app/api/_helpers'
import { callerFromHeaders } from '@/lib/caller-identity'

/**
 * GET /api/agents/[id]/messages
 * List messages for an agent (inbox, sent, or stats), newest first; limit (default 50, max 200, 0 = all) + cursor
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const { searchParams } = new URL(request.url)

  const result = await listMessages(id, {
    box: searchParams.get('box') || undefined,
    status: searchParams.get('status') as any,
    priority: searchParams.get('priority') as any,
    from: searchParams.get('from') || undefined,
    to: searchParams.get('to') || undefined,
    limit: searchParams.get('limit'),
    cursor: searchParams.get('cursor'),
  }, callerFromHeaders(request.headers))

  return toResponse(result)
}

/**
 * POST /api/agents/[id]/messages
 * Send a message from this agent to another agent
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const body = await request.json()

  const result = await sendMessage(id, body, callerFromHeaders(request.headers))
  return toResponse(result)
}
