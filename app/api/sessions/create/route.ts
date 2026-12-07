import { NextResponse } from 'next/server'
import { createSession } from '@/services/sessions-service'
import { toResponse } from '@/app/api/_helpers'

export async function POST(request: Request) {
  try {
    const body = await request.json()

    const result = await createSession({
      name: body.name,
      workingDirectory: body.workingDirectory,
      agentId: body.agentId,
      hostId: body.hostId,
      label: body.label,
      avatar: body.avatar,
      programArgs: body.programArgs,
      program: body.program,
      permissionMode: body.permissionMode,
      launchOptions: body.launchOptions,
      credential: body.credential,
      agentType: body.agentType,
      brain: body.brain,
    })

    return toResponse(result)
  } catch (error) {
    console.error('Failed to create session:', error)
    return NextResponse.json({ error: 'Failed to create session' }, { status: 500 })
  }
}
