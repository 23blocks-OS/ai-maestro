/**
 * AI Maestro Modules on this host (F134, docs/SPEC-MODULES.md): what is installed, loaded or not, and why.
 * Read only: modules load at server start (lib/modules.mjs).
 */
import { describeModules, addModuleFromRepo, ModuleError } from '@/lib/modules.mjs'
import { serviceError, type ServiceResult } from '@/services/service-errors'

export function listModules(): ServiceResult<{ modules: ReturnType<typeof describeModules>; loadedAtStart: boolean }> {
  const records = (globalThis as { _modules?: unknown[] })._modules
  return { data: { modules: describeModules(records || []), loadedAtStart: !!records }, status: 200 }
}

/** POST /api/modules { repo, ref? }: clone a module here; it loads at the next restart */
export async function addModule(body: { repo?: unknown; ref?: unknown }): Promise<ServiceResult<object>> {
  try {
    return { data: await addModuleFromRepo({ repo: body?.repo, ref: body?.ref }), status: 201 }
  } catch (err) {
    const e = err as { status?: number; message?: string }
    return err instanceof ModuleError ? serviceError('invalid_request', e.message || 'refused', e.status || 400) : serviceError('operation_failed', e.message || 'failed', 500)
  }
}
