/** GET: is there a newer commit of this module, and what changed. Thin wrapper: services/modules-service.ts */
import { toResponse } from '@/app/api/_helpers'
import { checkModule } from '@/services/modules-service'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params
  return toResponse(await checkModule(name))
}
