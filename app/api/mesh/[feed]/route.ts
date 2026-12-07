/**
 * GET /api/mesh/[feed] — this host's answer for a page feed (projects, tasks, orgs, teams, taskSummary) plus the
 * copies of the peers on /mesh. Thin wrapper: services/mesh-feeds-service.ts
 */
import { meshFeedView } from '@/services/mesh-feeds-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, { params }: { params: Promise<{ feed: string }> }) {
  const { feed } = await params
  // ?local=1: this host's answer only (what another host's fallback asks for)
  return toResponse(await meshFeedView(feed, { local: new URL(req.url).searchParams.get('local') === '1' }))
}
