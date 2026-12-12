import { NextRequest, NextResponse } from 'next/server'
import { getAgentMcp, setAgentMcp, deleteAgentMcp } from '@/services/agent-mcp-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

/**
 * An agent's own MCP servers (docs/design/per-agent-mcp-config.md). Thin wrapper over services/agent-mcp-service.ts.
 * GET: the list (vault names, never values). PUT { servers }: replace the `api` owner's entries. DELETE: remove them.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(getAgentMcp(id))
}

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'invalid_request', message: 'the body must be JSON' }, { status: 400 }) }
  return toResponse(setAgentMcp(id, body, 'api'))
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(deleteAgentMcp(id, 'api'))
}
