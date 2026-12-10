/**
 * Canvas Publish API
 *
 * POST /api/agents/:id/canvas/publish  { file, overwrite? } — Copy a page to docs/canvas/ in the agent's working directory
 *
 * Thin wrapper — business logic in services/agents-canvas-service.ts
 */

import { NextRequest } from 'next/server'
import { publishCanvasPage } from '@/services/agents-canvas-service'
import { toResponse } from '@/app/api/_helpers'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const body = await request.json().catch(() => ({}))
  return toResponse(publishCanvasPage(id, body))
}
