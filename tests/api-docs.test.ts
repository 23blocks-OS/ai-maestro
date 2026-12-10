/** Every route is documented, as public or internal (docs/api). */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { listRoutes } from '@/services/headless-router'

const root = path.join(__dirname, '..')
const api = JSON.parse(fs.readFileSync(path.join(root, 'docs/api/openapi.json'), 'utf8'))
const ops = Object.entries(api.paths as Record<string, Record<string, any>>).flatMap(([p, item]) =>
  Object.entries(item).filter(([m]) => m !== 'parameters').map(([m, op]) => ({ key: `${m.toUpperCase()} ${p}`, p, item, op })))

// tests/route-parity.test.ts holds the two routers to the same routes, but for these two
const real = new Set(listRoutes().map((r) => `${r.method} ${r.path.replace(/\[([^\]]+)\]/g, '{$1}')}`))
real.add('POST /api/agents/{id}/files')
real.delete('GET /api/teams/{id}/tasks/{taskId}')

describe('the API documentation', () => {
  it('covers every route, and no route that does not exist', () => {
    const documented = new Set(ops.map((o) => o.key))
    expect([...real].filter((k) => !documented.has(k)), 'add these to docs/api/paths, with "x-internal": true unless outside programs may build on them').toEqual([])
    expect([...documented].filter((k) => !real.has(k)), 'these routes do not exist').toEqual([])
  })

  it('every operation has a summary, its path parameters and a response', () => {
    const bad = ops.filter(({ p, item, op }) => {
      const declared = [...(item.parameters ?? []), ...(op.parameters ?? [])].filter((x: any) => x.in === 'path').map((x: any) => x.name)
      const used = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1])
      return !op.summary || !Object.keys(op.responses ?? {}).length || used.some((n) => !declared.includes(n))
        || ('x-internal' in op && op['x-internal'] !== true)
    })
    expect(bad.map((o) => o.key)).toEqual([])
  })

  it('the built files are up to date', () => {
    execFileSync('node', [path.join(root, 'scripts/build-api-docs.mjs'), '--check'], { stdio: 'pipe' })
  })
})
