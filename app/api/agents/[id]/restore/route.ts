import { restoreAgentById } from '@/services/agents-core-service'
import { toResponse } from '@/app/api/_helpers'

/** POST /api/agents/[id]/restore: bring a deleted agent back with its mail, within 30 days */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return toResponse(await restoreAgentById((await params).id))
}
