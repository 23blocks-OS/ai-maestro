import { NextRequest } from 'next/server'
import { getConversationMessages } from '@/services/config-service'
import { toResponse } from '@/app/api/_helpers'

/**
 * GET /api/conversations/:file/messages?agentId=X&limit=<n, default 100, max 1000, 0 = all>&cursor=<nextCursor>
 * Get messages for a conversation from the RAG database (fast, cached).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ file: string }> }
) {
  const { file: encodedFile } = await params
  const agentId = request.nextUrl.searchParams.get('agentId') || ''

  const searchParams = request.nextUrl.searchParams
  const result = await getConversationMessages(encodedFile, agentId, {
    limit: searchParams.get('limit'),
    cursor: searchParams.get('cursor'),
  })
  return toResponse(result)
}
