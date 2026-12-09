/** POST /api/modules/package: install or update a module from a signed package. Thin wrapper: services/modules-service.ts */
import { toResponse } from '@/app/api/_helpers'
import { addModulePackage } from '@/services/modules-service'

export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const json = (request.headers.get('content-type') || '').includes('application/json')
  return toResponse(await addModulePackage(json ? await request.json().catch(() => ({})) : Buffer.from(await request.arrayBuffer())))
}
