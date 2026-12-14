/**
 * Agent Chat API
 *
 * GET  /api/agents/:id/chat?limit=<n, default 100, max 1000, 0 = all>&since=<iso> — Get conversation messages
 * POST /api/agents/:id/chat — Send message to agent's tmux session
 *
 * Thin wrapper — business logic in services/agents-chat-service.ts
 */

import { NextRequest, NextResponse } from 'next/server'
import { getConversationMessages, sendChatMessage } from '@/services/agents-chat-service'
import { toResponse } from '@/app/api/_helpers'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params
    const searchParams = request.nextUrl.searchParams
    const since = searchParams.get('since')
    const limit = searchParams.get('limit')

    const result = await getConversationMessages(agentId, { since, limit })
    return toResponse(result)
  } catch (error) {
    console.error('[Chat API] GET Error:', error)
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: agentId } = await params
    const body = await request.json()

    const result = await sendChatMessage(agentId, body.message)
    return toResponse(result)
  } catch (error) {
    console.error('[Chat API] POST Error:', error)
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
