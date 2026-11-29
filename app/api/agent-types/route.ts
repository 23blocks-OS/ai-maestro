import { toResponse } from '@/app/api/_helpers'
import { addAgentType, listAgentTypes } from '@/services/agent-types-service'

export const dynamic = 'force-dynamic'

export async function GET() {
  const result = listAgentTypes()
  return toResponse(result)
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}))
  const result = await addAgentType(body)
  return toResponse(result)
}
