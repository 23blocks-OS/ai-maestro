/**
 * AI Maestro Modules (lib/modules.mjs, docs/SPEC-MODULES.md): the loader reads manifests before any code, orders by
 * requirement, refuses clashes, isolates a failing module, and combines what loaded modules provide.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { checkManifest, discoverModules, orderModules, loadModules, combineParts, agentTypeParts, describeModules, addModuleFromRepo, checkModuleUpdate, updateModuleTo, removeModule, verifierDeclared } from '@/lib/modules.mjs'

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aim-modules-'))
const manifest = (name: string, extra: Record<string, unknown> = {}) => ({ module: 1, name, version: '1.0.0', entry: 'index.mjs', requires: { hostApi: 1 }, ...extra })
function add(dir: string, name: string, m: unknown, code = 'export async function createParts(host) { return { hello: host.name } }') {
  fs.mkdirSync(path.join(dir, name), { recursive: true })
  if (m !== null) fs.writeFileSync(path.join(dir, name, 'aimaestro-module.json'), typeof m === 'string' ? m : JSON.stringify(m))
  fs.writeFileSync(path.join(dir, name, 'index.mjs'), code)
}
const host = async (r: any) => ({ name: r.name })

describe('the manifest', () => {
  it('accepts a good one and names every problem of a bad one', () => {
    expect(checkManifest(manifest('acme-notes'), 'acme-notes')).toEqual([])
    const bad = checkManifest({ module: 2, name: 'Bad Name', entry: '../x.mjs', provides: { widgets: [] } }, 'x')
    expect(bad.join(' | ')).toMatch(/"module" must be 1.*"name".*"version".*"entry".*hostApi.*widgets/)
    expect(checkManifest(manifest('a1', { name: 'other' }), 'a1')[0]).toMatch(/folder is a1/)
    expect(checkManifest(manifest('acme', { license: 'MIT' }))).toEqual([])
    expect(checkManifest(manifest('acme', { license: '<script>' })).join()).toMatch(/license/)
    // A Settings panel is one of the module's own pages
    expect(checkManifest(manifest('acme', { provides: { routes: ['/api/acme/'], settings: '/api/acme/settings' } }))).toEqual([])
    for (const settings of ['/api/other/settings', '/api/acme/../agents', 'https://example.com/x', 7]) {
      expect(checkManifest(manifest('acme', { provides: { routes: ['/api/acme/'], settings } })).join()).toMatch(/provides.settings/)
    }
  })
})

describe('discover and order', () => {
  it('lists modules with the reason one cannot load, without running code', () => {
    const dir = mk()
    add(dir, 'good', manifest('good'))
    add(dir, 'broken-json', '{ nope')
    add(dir, 'future', manifest('future', { requires: { hostApi: 9 } }))
    add(dir, 'not-a-module', null)
    const found = discoverModules(dir)
    expect(found.map((r: any) => [r.name, r.error ? r.error.split(' ').slice(0, 3).join(' ') : null])).toEqual([
      ['broken-json', 'aimaestro-module.json does not'], ['future', 'needs host API'], ['good', null]])
  })

  it('creates what a module requires first, puts agent-type parts last, and fails what is missing, clashing or cyclic', () => {
    const r = (name: string, extra: Record<string, unknown> = {}) => ({ name, manifest: manifest(name, extra) })
    const parts = r('jarvis-like', { provides: { agentTypeParts: ['jarvis'] } })
    const brain = r('brain', { provides: { services: true } })
    const meet = r('meet', { requires: { hostApi: 1, modules: { brain: 1 } }, provides: { routes: ['/meet'] } })
    const clash = r('clash', { provides: { routes: ['/meet'] } })
    const orphan = r('orphan', { requires: { hostApi: 1, modules: { nothere: 1 } } })
    const a = r('cyc-a', { requires: { hostApi: 1, modules: { 'cyc-b': 1 } } })
    const b = r('cyc-b', { requires: { hostApi: 1, modules: { 'cyc-a': 1 } } })
    const order = orderModules([parts, meet, brain, clash, orphan, a, b]).map((x: any) => x.name)
    expect(order.indexOf('brain')).toBeLessThan(order.indexOf('meet'))
    expect(order[order.length - 1]).toBe('jarvis-like')
    expect(clash).toMatchObject({ error: 'routes "/meet" is already provided by meet' })
    expect((orphan as any).error).toMatch(/requires the module nothere/)
    expect([(a as any).error, (b as any).error].some(e => /a cycle/.test(e || ''))).toBe(true)
  })
})

describe('loading', () => {
  it('gives each module its host, keeps a failing one from stopping the rest, and passes services along', async () => {
    const dir = mk()
    add(dir, 'brain', manifest('brain', { provides: { services: true } }), 'export async function createParts() { return { services: { search: (q) => [`hit:${q}`] } } }')
    add(dir, 'meet', manifest('meet', { optional: { modules: { brain: 1 } }, provides: { routes: ['/meet'] } }),
      'export async function createParts(host) { return { handleRequest: async (req, res, p) => { res.got = host.brain.search(p); return true } } }')
    add(dir, 'throws', manifest('throws'), 'export async function createParts() { throw new Error("no keys") }')
    add(dir, 'slow', manifest('slow'), 'export async function createParts() { await new Promise(r => setTimeout(r, 500)) }')
    const records = await loadModules({ dir, createMs: 100, hostFor: async (r: any, loaded: Map<string, any>) => ({ name: r.name, brain: loaded.get('brain')?.services }) })
    expect(Object.fromEntries(records.map((r: any) => [r.name, r.error || 'ok']))).toEqual({ brain: 'ok', meet: 'ok', throws: 'no keys', slow: 'createParts took longer than 0.1 s' })
    const res: any = {}
    expect(await combineParts(records).handleRequest({}, res, '/meet/room')).toBe(true)
    expect(res.got).toEqual(['hit:/meet/room'])
    expect(await combineParts(records).handleRequest({}, {}, '/other')).toBe(false)
    expect(describeModules(records).find((m: any) => m.name === 'throws')).toMatchObject({ loaded: false, error: 'no keys' })
  })

  it('routes speech by declared device key, merges device operations, and finds agent-type parts', async () => {
    const dir = mk()
    add(dir, 'rooms', manifest('rooms', { provides: { deviceKeys: ['room:'], lifecycle: true } }),
      'export async function createParts() { return { say: (a, k, t) => ({ played: true, k }), deviceOps: () => ({ boardOp: () => 1 }), start: async (ctx) => { globalThis.__roomsStarted = ctx.x } } }')
    add(dir, 'sides', manifest('sides', { provides: { agentTypeParts: ['jarvis'] } }), 'export async function createParts() { return { handle: () => true } }')
    const records = await loadModules({ dir, hostFor: host })
    const parts = combineParts(records)
    expect(parts.say('a1', 'room:r1', 'hi')).toEqual({ played: true, k: 'room:r1' })
    expect(parts.say('a1', 'call:x', 'hi')).toBeUndefined()
    expect(Object.keys(parts.deviceOps())).toEqual(['boardOp'])
    await parts.start({ x: 7 })
    expect((globalThis as any).__roomsStarted).toBe(7)
    expect(agentTypeParts(records, 'jarvis')?.handle()).toBe(true)
  })
})

describe('the verifier point (access token gate)', () => {
  it('is a flag, one module per host, and combineParts asks that module', async () => {
    expect(checkManifest(manifest('gate', { provides: { verifier: 'yes' } }), 'gate')).toEqual(['"provides.verifier" is true or absent'])
    expect(checkManifest(manifest('gate', { provides: { verifier: true } }), 'gate')).toEqual([])
    const dir = mk()
    expect(checkManifest(manifest('gate', { provides: { signInRoutes: ['/signin'] } }), 'gate')).toEqual(['"provides.signInRoutes" needs "provides.verifier": true'])
    expect(checkManifest(manifest('gate', { provides: { verifier: true, routes: ['/signin'], signInRoutes: ['/elsewhere'] } }), 'gate')).toEqual(['"provides.signInRoutes" must be paths under the module\'s "routes"'])
    expect(checkManifest(manifest('gate', { provides: { verifier: true, routes: ['/signin', '/api/gate'], signInRoutes: ['/signin', '/signin/callback'] } }), 'gate')).toEqual([])
    add(dir, 'gate-a', manifest('gate-a', { provides: { verifier: true, routes: ['/signin', '/oauth/callback', '/api/gate'], signInRoutes: ['/signin', '/oauth/callback'] } }),
      'export async function createParts() { return { verify: async (cred, req) => cred === "member-1" ? { ok: true, subject: "m1", role: "owner" } : { ok: false, why: "unknown" } } }')
    add(dir, 'gate-b', manifest('gate-b', { provides: { verifier: true } }), 'export async function createParts() { return { verify: async () => ({ ok: true }) } }')
    add(dir, 'plain', manifest('plain'))
    const records = await loadModules({ dir, hostFor: host })
    expect(records.find((r: any) => r.name === 'gate-b').error).toBe('verifier "*" is already provided by gate-a')
    const parts = combineParts(records)
    expect(parts.hasVerifier).toBe(true)
    expect(parts.verifierName).toBe('gate-a')
    expect(parts.verifierOpenPaths).toEqual(['/signin', '/oauth/callback'])
    expect(await parts.verify('member-1', {})).toEqual({ ok: true, subject: 'm1', role: 'owner' })
    expect(await parts.verify('nope', {})).toEqual({ ok: false, why: 'unknown' })
    const none = combineParts(records.filter((r: any) => r.name === 'plain'))
    expect(none.hasVerifier).toBe(false)
    expect(none.verifierOpenPaths).toEqual([])
    expect(await none.verify('member-1', {})).toBeNull()
  })

  it('verifierDeclared reads the manifests on disk before any code runs, and skips a broken one', () => {
    const dir = mk()
    add(dir, 'gate-ok', manifest('gate-ok', { provides: { verifier: true } }), 'export async function createParts() { throw new Error("idp down") }')
    add(dir, 'gate-bad', '{ not json', 'export async function createParts() { return {} }')
    // declared, but failing its other checks: still counts, so the host stays closed until a verifier loads (it never will)
    add(dir, 'gate-routes', manifest('gate-routes', { provides: { verifier: true, routes: ['/signin'], signInRoutes: ['/elsewhere'] } }))
    add(dir, 'gate-api', manifest('gate-api', { requires: { hostApi: 99 }, provides: { verifier: true } }))
    add(dir, 'gate-entry', manifest('gate-entry', { entry: 'missing.mjs', provides: { verifier: true } }))
    add(dir, 'plain', manifest('plain'))
    expect(verifierDeclared(dir)).toEqual(['gate-api', 'gate-entry', 'gate-ok', 'gate-routes'])
    expect(discoverModules(dir).filter((r: any) => r.error).map((r: any) => r.name).sort()).toEqual(['gate-api', 'gate-bad', 'gate-entry', 'gate-routes'])
    expect(verifierDeclared(mk())).toEqual([])
  })
})

describe('add, update and remove', () => {
  const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim()
  function commit(repo: string, m: unknown, msg: string) {
    fs.writeFileSync(path.join(repo, 'aimaestro-module.json'), JSON.stringify(m))
    fs.writeFileSync(path.join(repo, 'index.mjs'), 'export async function createParts() { return {} }')
    g(repo, 'add', '-A'); g(repo, 'commit', '-qm', msg)
    return g(repo, 'rev-parse', 'HEAD')
  }

  it('pins an added module, checks the manifest before it moves, and removes it', async () => {
    const repo = mk(); g(repo, 'init', '-q', '-b', 'main')
    const first = commit(repo, manifest('acme'), 'first')
    const dir = mk()
    const added = await addModuleFromRepo({ repo: `file://${repo}` }, { dir, allowFileUrl: true })
    expect(added.commit).toBe(first)
    expect(() => g(path.join(dir, 'acme'), 'symbolic-ref', '-q', 'HEAD')).toThrow() // detached: the update script leaves it alone

    const second = commit(repo, { ...manifest('acme'), version: '1.1.0' }, 'second')
    const check = await checkModuleUpdate('acme', { dir })
    expect(check).toMatchObject({ commit: first, latest: second, updateAvailable: true, follows: null })
    expect(check.changes[0]).toMatch(/second/)

    const renamed = commit(repo, manifest('other'), 'renamed')
    await expect(updateModuleTo('acme', renamed, { dir })).rejects.toThrow(/"name" is other/)
    expect(g(path.join(dir, 'acme'), 'rev-parse', 'HEAD')).toBe(first)
    expect(await updateModuleTo('acme', second, { dir })).toMatchObject({ version: '1.1.0', commit: second })
    expect(g(path.join(dir, 'acme'), 'rev-parse', 'HEAD')).toBe(second)

    await expect(updateModuleTo('../x', second, { dir })).rejects.toThrow(/no such module/)
    expect(removeModule('acme', { dir })).toMatchObject({ removed: true })
    expect(fs.existsSync(path.join(dir, 'acme'))).toBe(false)
  })

  it('fast-forwards a module that follows a branch, so it stays on it', async () => {
    const repo = mk(); g(repo, 'init', '-q', '-b', 'main')
    commit(repo, manifest('ours'), 'first')
    const dir = mk()
    g(dir, 'clone', '-q', `file://${repo}`, 'ours')
    const next = commit(repo, { ...manifest('ours'), version: '2.0.0' }, 'next')
    expect(await checkModuleUpdate('ours', { dir })).toMatchObject({ updateAvailable: true, follows: 'main' })
    await updateModuleTo('ours', next, { dir })
    expect(g(path.join(dir, 'ours'), 'symbolic-ref', '--short', 'HEAD')).toBe('main')
  })
})
