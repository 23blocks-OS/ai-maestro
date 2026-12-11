/**
 * POST /api/agents/{id}/files — hand files to an agent (#270).
 *
 * Accepts multipart/form-data so a browser can post a pasted screenshot or a
 * dropped PDF directly.
 */
import { NextRequest } from 'next/server'
import { receiveUpload } from '@/services/agents-upload-service'
import { toResponse } from '@/app/api/_helpers'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return toResponse(await receiveUpload(id, request))
}
