import { NextResponse } from 'next/server'
import { listAgentTypes } from '@/services/agent-types-service'

export const dynamic = 'force-dynamic'

export async function GET() {
  const result = listAgentTypes()
  return NextResponse.json(result.data, { status: result.status })
}
