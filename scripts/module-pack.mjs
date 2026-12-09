#!/usr/bin/env node
/**
 * Build a signed module package (docs/SPEC-MODULES.md section 11).
 *
 *   aim-secret exec --use AIMAESTRO_MODULE_SIGNING_KEY -- node scripts/module-pack.mjs <module folder> [--out <folder>]
 *
 * Takes the files git tracks in the module folder, filtered by its module-package.json ({ include, exclude }: globs),
 * minifies the JavaScript and run-time TypeScript file by file (esbuild; paths and imports stay), writes aimaestro-package.json with every
 * file's sha256, signs it with the publisher's Ed25519 key (AIMAESTRO_MODULE_SIGNING_KEY, PKCS#8 PEM;
 * AIMAESTRO_MODULE_PUBLISHER, default 23blocks) and writes <name>-<version>.aimaestro-module.tgz.
 * The key is read from the environment only; it is never written anywhere.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { PACKAGE_INDEX, PACKAGE_SIG, PACKAGE_FORMAT, sha256, verifyPackageDir, BUILTIN_PUBLISHERS } from '../lib/module-package.mjs'
import { MANIFEST, checkManifest } from '../lib/modules.mjs'

const JS = /\.(mjs|cjs|js)$/
// TypeScript a module loads at run time (Node 24 strips types): minified to plain JS, same name, so imports still resolve
const TS = /(?<!\.d)\.(ts|mts|cts)$/
const BANNER = '/* Copyright (c) 23blocks Inc. and the module\'s authors. See LICENSE in this package. */'

export function selectFiles(tracked, { include = ['**'], exclude = [] } = {}) {
  const match = (f, globs) => globs.some(g => path.posix.matchesGlob(f, g))
  return tracked.filter(f => match(f, include) && !match(f, exclude) && f !== PACKAGE_INDEX && f !== PACKAGE_SIG)
}

export async function pack(moduleDir, { out = process.cwd(), keyPem = process.env.AIMAESTRO_MODULE_SIGNING_KEY, publisher = process.env.AIMAESTRO_MODULE_PUBLISHER || '23blocks', minify = true } = {}) {
  if (!keyPem) throw new Error('AIMAESTRO_MODULE_SIGNING_KEY is not set (run through aim-secret exec --use AIMAESTRO_MODULE_SIGNING_KEY)')
  const key = crypto.createPrivateKey(keyPem)
  const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, MANIFEST), 'utf8'))
  const bad = checkManifest(manifest)
  if (bad.length) throw new Error(`${MANIFEST}: ${bad.join('; ')}`)
  let config = {}
  try { config = JSON.parse(fs.readFileSync(path.join(moduleDir, 'module-package.json'), 'utf8')) } catch { /* everything git tracks */ }
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: moduleDir, encoding: 'utf8' }).split('\0').filter(Boolean)
  const files = selectFiles(tracked, config)
  if (!files.includes(MANIFEST)) throw new Error(`${MANIFEST} must be in the package (check module-package.json)`)

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'module-pack-'))
  try {
    const { transform } = minify ? await import('esbuild') : { transform: null }
    const index = { package: PACKAGE_FORMAT, name: manifest.name, version: manifest.version, publisher, created: new Date().toISOString(), files: {} }
    for (const f of files) {
      const src = path.join(moduleDir, f)
      if (!fs.lstatSync(src).isFile()) continue // a tracked symlink or submodule does not go in
      let data = fs.readFileSync(src)
      if (transform && (JS.test(f) || TS.test(f))) {
        const r = await transform(data.toString('utf8'), { loader: TS.test(f) ? 'ts' : 'js', minify: true, legalComments: 'none', banner: BANNER, sourcefile: f })
        data = Buffer.from(r.code)
      }
      fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true })
      fs.writeFileSync(path.join(stage, f), data, { mode: fs.statSync(src).mode & 0o777 })
      index.files[f] = sha256(data)
    }
    const indexBytes = Buffer.from(JSON.stringify(index, null, 2) + '\n')
    fs.writeFileSync(path.join(stage, PACKAGE_INDEX), indexBytes)
    fs.writeFileSync(path.join(stage, PACKAGE_SIG), crypto.sign(null, indexBytes, key).toString('base64') + '\n')

    // check what we built the way a host will, with the matching public key
    const pub = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
    verifyPackageDir(stage, { publishers: [{ id: publisher, name: publisher, publicKey: pub }] })
    const known = BUILTIN_PUBLISHERS.find(p => p.id === publisher)
    if (known && known.publicKey !== pub) throw new Error(`this key is not publisher "${publisher}"'s key built into AI Maestro`)

    fs.mkdirSync(out, { recursive: true })
    const file = path.join(path.resolve(out), `${manifest.name}-${manifest.version}.aimaestro-module.tgz`)
    // COPYFILE_DISABLE: macOS tar would add ._ metadata files, which the index does not list
    execFileSync('tar', ['-czf', file, '-C', stage, PACKAGE_INDEX, PACKAGE_SIG, ...Object.keys(index.files)], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
    return { file, name: manifest.name, version: manifest.version, files: Object.keys(index.files).length, bytes: fs.statSync(file).size }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const dir = args.find(a => !a.startsWith('--'))
  const outAt = args.indexOf('--out')
  if (!dir) { console.error('usage: node scripts/module-pack.mjs <module folder> [--out <folder>]'); process.exit(2) }
  pack(path.resolve(dir), { out: outAt >= 0 ? args[outAt + 1] : process.cwd() })
    .then(r => console.log(`${r.file}\n${r.name} ${r.version}: ${r.files} files, ${(r.bytes / 1024).toFixed(0)} KB, signed`))
    .catch(err => { console.error(`module-pack: ${err.message}`); process.exit(1) })
}
