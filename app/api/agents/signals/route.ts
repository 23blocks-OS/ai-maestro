import { NextResponse } from 'next/server'
import { getAgentSignals } from '@/services/agent-signals-service'

export const dynamic = 'force-dynamic'

/** GET /api/agents/signals: the agent signals board's data (services/agent-signals-service.ts) */
export async function GET() {
  const result = await getAgentSignals()
  return NextResponse.json(result.data, { status: result.status, headers: { 'Cache-Control': 'no-store' } })
}
