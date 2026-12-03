/** PATCH { commit } moves a module to a commit; DELETE takes it off this host. Thin wrapper: services/modules-service.ts */
import { toResponse } from '@/app/api/_helpers'
import { deleteModule, updateModule } from '@/services/modules-service'

export const dynamic = 'force-dynamic'

export async function PATCH(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  return toResponse(await updateModule(name, await request.json().catch(() => ({}))))
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  return toResponse(await deleteModule(name))
}
