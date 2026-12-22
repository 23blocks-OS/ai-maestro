import { listDeletedAgents } from '@/services/agents-core-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/** GET /api/agents/deleted: this host's deleted agents that can still be restored */
export async function GET() {
  return toResponse(listDeletedAgents())
}
