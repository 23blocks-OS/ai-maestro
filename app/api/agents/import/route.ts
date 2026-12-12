/**
 * Agent Import API
 *
 * POST /api/agents/import — Import an agent package: the ZIP as the request body (Content-Type: application/zip,
 * options as JSON in X-Import-Options), streamed to disk; or the older multipart form (file + options), up to
 * MULTIPART_IMPORT_CAP.
 *
 * Thin wrapper — business logic in services/agents-transfer-service.ts
 */

import { NextResponse } from 'next/server'
import { Readable } from 'stream'
import { importAgent, importAgentFromStream, MULTIPART_IMPORT_CAP, MULTIPART_TOO_BIG } from '@/services/agents-transfer-service'
import type { AgentImportOptions } from '@/types/portable'

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') || ''
    if (contentType.startsWith('application/zip')) {
      if (!request.body) return NextResponse.json({ error: 'No file provided' }, { status: 400 })
      const options: AgentImportOptions = JSON.parse(request.headers.get('x-import-options') || '{}')
      const result = await importAgentFromStream(Readable.fromWeb(request.body as import('stream/web').ReadableStream), options)
      return NextResponse.json(result.data, { status: result.status })
    }

    if (Number(request.headers.get('content-length') || 0) > MULTIPART_IMPORT_CAP) {
      return NextResponse.json({ error: 'too_large', message: MULTIPART_TOO_BIG }, { status: 413 })
    }
    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const optionsStr = formData.get('options') as string | null

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 })
    }

    const options: AgentImportOptions = optionsStr ? JSON.parse(optionsStr) : {}
    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)

    const result = await importAgent(buffer, options)
    return NextResponse.json(result.data, { status: result.status })
  } catch (error) {
    console.error('Failed to import agent:', error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
