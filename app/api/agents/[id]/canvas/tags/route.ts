/**
 * Canvas Page Tags API (AAP page tags)
 *
 * PUT /api/agents/:id/canvas/tags  { file, tags } — Set a page's tags, rewriting only its tags in the file
 *
 * Thin wrapper — business logic in services/agents-canvas-service.ts
 */

import { NextRequest, NextResponse } from 'next/server'
import { setCanvasTags } from '@/services/agents-canvas-service'
import { toResponse } from '@/app/api/_helpers'

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const body = await request.json().catch(() => ({}))
    return toResponse(setCanvasTags(id, body))
  } catch (error) {
    console.error('[Canvas Tags API] Error:', error)
    return NextResponse.json(
      { error: 'internal_error', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
