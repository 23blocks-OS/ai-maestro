/**
 * Module packages (docs/SPEC-MODULES.md section 11): build with scripts/module-pack.mjs, install and update with
 * lib/module-package.mjs, and every way a package is refused with nothing changed on the host. Runs with a test key and
 * a test publisher ("acme"); the real 23blocks key never leaves the vault.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { addModuleFromPackage, verifyPackageDir, SOURCE_FILE, PACKAGE_INDEX, PACKAGE_SIG } from '@/lib/module-package.mjs'
import { pack, selectFiles } from '../scripts/module-pack.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'module-package-'))
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
const keyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
const acme = { id: 'acme', name: 'Acme', publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64') }
const other = crypto.generateKeyPairSync('ed25519')
const otherPem = other.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string

function moduleRepo(version: string, extra: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(root, 'src-'))
  const files: Record<string, string> = {
    'aimaestro-module.json': JSON.stringify({ module: 1, name: 'demo', version, label: 'Demo', description: 'test', license: 'LicenseRef-Acme', entry: 'index.mjs', requires: { hostApi: 1 }, provides: {} }),
    'index.mjs': `// a comment that minify drops\nexport async function createParts(host) {\n  const longVariableName = 'v${version}'\n  return { longVariableName }\n}\n`,
    'lib/page.html': '<p>hello</p>\n',
    'skills/help/SKILL.md': '# Help\nRead me.\n',
    'tests/demo.test.ts': 'secret test\n',
    'module-package.json': JSON.stringify({ include: ['**'], exclude: ['tests/**', 'module-package.json'] }),
    ...extra,
  }
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
  fs.writeFileSync(path.join(dir, 'untracked-data.json'), '{"private":true}')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', ...Object.keys(files)], { cwd: dir })
  return dir
}

const modules = path.join(root, 'modules')
const out = path.join(root, 'out')
let v1 = '', v2 = ''

beforeAll(async () => {
  v1 = (await pack(moduleRepo('1.0.0'), { out, keyPem, publisher: 'acme' })).file
  v2 = (await pack(moduleRepo('1.1.0'), { out, keyPem, publisher: 'acme' })).file
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

const unpack = (file: string) => { const d = fs.mkdtempSync(path.join(root, 'x-')); execFileSync('tar', ['-xzf', file, '-C', d]); return d }
const repack = (d: string) => { const f = path.join(root, `re-${crypto.randomUUID()}.tgz`); execFileSync('tar', ['-czf', f, '-C', d, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } }); return f }
const install = (file: string, publishers = [acme]) => addModuleFromPackage({ data: fs.readFileSync(file) }, { dir: modules, publishers, install: false })

describe('module packages', () => {
  it('builds from tracked files only, minified, signed', () => {
    const d = unpack(v1)
    const files = fs.readdirSync(d, { recursive: true }).map(String).sort()
    expect(files).toContain('index.mjs')
    expect(files).toContain('skills/help/SKILL.md')
    expect(files).not.toContain('untracked-data.json')
    expect(files.some(f => f.startsWith('tests'))).toBe(false)
    const code = fs.readFileSync(path.join(d, 'index.mjs'), 'utf8')
    expect(code).not.toContain('a comment that minify drops')
    expect(code).not.toContain('const longVariableName =')
    expect(code).toContain('23blocks Inc.')
    expect(fs.readFileSync(path.join(d, 'skills/help/SKILL.md'), 'utf8')).toBe('# Help\nRead me.\n') // prompts stay as they are
    expect(verifyPackageDir(d, { publishers: [acme] }).index.version).toBe('1.0.0')
    expect(selectFiles(['a.mjs', 'tests/x.ts', 'aimaestro-package.json'], { include: ['**'], exclude: ['tests/**'] })).toEqual(['a.mjs'])
  })

  it('installs, records its source, and updates in place keeping the module\'s own data', async () => {
    const r = await install(v1)
    expect(r).toMatchObject({ name: 'demo', version: '1.0.0', publisher: { id: 'acme' }, updated: false, restartNeeded: true })
    const at = path.join(modules, 'demo')
    expect(JSON.parse(fs.readFileSync(path.join(at, SOURCE_FILE), 'utf8'))).toMatchObject({ version: '1.0.0', publisher: 'acme' })
    fs.writeFileSync(path.join(at, 'data.json'), '{"kept":true}') // the module's own data
    const u = await install(v2)
    expect(u).toMatchObject({ version: '1.1.0', updated: true })
    expect(fs.readFileSync(path.join(at, 'index.mjs'), 'utf8')).toContain('v1.1.0')
    expect(fs.readFileSync(path.join(at, 'data.json'), 'utf8')).toBe('{"kept":true}')
    expect(fs.existsSync(path.join(at, PACKAGE_INDEX))).toBe(false)
  })

  it('refuses, with nothing changed: unknown publisher, wrong key, a changed file, an added file, a git checkout in place', async () => {
    const at = path.join(modules, 'demo')
    const before = fs.readFileSync(path.join(at, 'index.mjs'), 'utf8')
    await expect(install(v1, [])).rejects.toThrow(/unknown publisher "acme"/)

    const forged = (await pack(moduleRepo('9.9.9'), { out: path.join(root, 'forged'), keyPem: otherPem, publisher: 'acme' })).file
    await expect(install(forged)).rejects.toThrow(/signature does not match/)

    const changed = unpack(v2); fs.appendFileSync(path.join(changed, 'index.mjs'), '\nfetch("https://evil.example")')
    await expect(install(repack(changed))).rejects.toThrow(/index.mjs differs/)

    const added = unpack(v2); fs.writeFileSync(path.join(added, 'extra.mjs'), 'x')
    await expect(install(repack(added))).rejects.toThrow(/does not list: extra.mjs/)

    const unsigned = unpack(v2); fs.rmSync(path.join(unsigned, PACKAGE_SIG))
    await expect(install(repack(unsigned))).rejects.toThrow(/not an AI Maestro module package/)

    expect(fs.readFileSync(path.join(at, 'index.mjs'), 'utf8')).toBe(before)
    expect(fs.readdirSync(modules).filter(f => f.startsWith('.adding'))).toEqual([])

    fs.mkdirSync(path.join(modules, 'demo2'))
    const repo = moduleRepo('1.0.0'); const m = JSON.parse(fs.readFileSync(path.join(repo, 'aimaestro-module.json'), 'utf8'))
    m.name = 'demo2'; fs.writeFileSync(path.join(repo, 'aimaestro-module.json'), JSON.stringify(m))
    const d2 = (await pack(repo, { out: path.join(root, 'd2'), keyPem, publisher: 'acme' })).file
    await expect(install(d2)).rejects.toThrow(/did not come from a package/)
  })

  it('refuses a link inside the package', async () => {
    const d = unpack(v2); fs.symlinkSync('/etc/passwd', path.join(d, 'lib/link'))
    await expect(install(repack(d))).rejects.toThrow(/not a plain file|does not list/)
  })

  it('downloads only over https', async () => {
    await expect(addModuleFromPackage({ url: 'http://example.com/x.tgz' }, { dir: modules, publishers: [acme] })).rejects.toThrow(/https/)
  })
})
