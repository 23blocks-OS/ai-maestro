/**
 * AI Maestro Modules on this host (F134, docs/SPEC-MODULES.md): what is installed, loaded or not, and why.
 * Read only: modules load at server start (lib/modules.mjs).
 */
import { describeModules, addModuleFromRepo, checkModuleUpdate, updateModuleTo, removeModule, ModuleError } from '@/lib/modules.mjs'
import { addModuleFromPackage } from '@/lib/module-package.mjs'
import { serviceError, type ServiceResult } from '@/services/service-errors'

export function listModules(): ServiceResult<{ modules: ReturnType<typeof describeModules>; loadedAtStart: boolean }> {
  const records = (globalThis as { _modules?: unknown[] })._modules
  return { data: { modules: describeModules(records || []), loadedAtStart: !!records }, status: 200 }
}

async function attempt(fn: () => Promise<object> | object, status = 200): Promise<ServiceResult<object>> {
  try {
    return { data: await fn(), status }
  } catch (err) {
    const e = err as { status?: number; message?: string }
    if (!(err instanceof ModuleError)) return serviceError('operation_failed', e.message || 'failed', 500)
    return e.status === 404 ? serviceError('not_found', e.message || 'not found', 404) : serviceError('invalid_request', e.message || 'refused', e.status || 400)
  }
}

/** POST /api/modules { repo, ref? }: clone a module here, pinned to a commit; it loads at the next restart */
export const addModule = (body: { repo?: unknown; ref?: unknown }) => attempt(() => addModuleFromRepo({ repo: body?.repo, ref: body?.ref }), 201)

/** GET /api/modules/:name/update: is there a newer commit, and what changed; nothing is applied */
export const checkModule = (name: string) => attempt(() => checkModuleUpdate(name))

/** PATCH /api/modules/:name { commit }: move the module to that commit; it loads at the next restart */
export const updateModule = (name: string, body: { commit?: unknown }) => attempt(() => updateModuleTo(name, body?.commit))

/** DELETE /api/modules/:name: take the module off this host; it stops at the next restart */
export const deleteModule = (name: string) => attempt(() => removeModule(name))

/**
 * POST /api/modules/package: install or update a module from a signed package (docs/SPEC-MODULES.md section 11), given
 * as the request body (the .tgz) or as { url: "https://..." }. It loads at the next restart.
 */
export const addModulePackage = (input: { url?: unknown } | Buffer) =>
  attempt(() => Buffer.isBuffer(input) ? addModuleFromPackage({ data: input }) : addModuleFromPackage({ url: input?.url as string }), 201)
