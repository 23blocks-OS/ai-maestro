/** GET /api/modules: this host's AI Maestro Modules, loaded or not, with the reason. Thin wrapper: services/modules-service.ts */
import { toResponse } from '@/app/api/_helpers'
import { addModule, listModules } from '@/services/modules-service'

export const dynamic = 'force-dynamic'

export async function GET() {
  return toResponse(listModules())
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}))
  return toResponse(await addModule(body))
}
