import { toResponse } from '@/app/api/_helpers'
import { checkAgentTypeUpdate } from '@/services/agent-types-service'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  const result = await checkAgentTypeUpdate(name)
  return toResponse(result)
}
