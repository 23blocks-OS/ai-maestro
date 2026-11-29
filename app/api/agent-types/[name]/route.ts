import { toResponse } from '@/app/api/_helpers'
import { changeAgentType, deleteAgentType } from '@/services/agent-types-service'

export const dynamic = 'force-dynamic'

export async function PATCH(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const body = await request.json().catch(() => ({}))
  const result = await changeAgentType(name, body)
  return toResponse(result)
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const result = deleteAgentType(name)
  return toResponse(result)
}
