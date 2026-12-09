/**
 * Module packages (docs/SPEC-MODULES.md section 11): one signed .tgz per module version, for people who must not get
 * the module's repo. The archive holds the module's files, `aimaestro-package.json` (name, version, publisher, the
 * sha256 of every other file) and `aimaestro-package.sig` (the publisher's Ed25519 signature over the index's bytes).
 *
 * Install order is the safety: the index and the signature are unpacked and checked first, and only a package from a
 * known publisher is unpacked in full; then every file is hashed against the index (no missing, no extra, no links),
 * and the manifest is checked as for a repo. Nothing on the host changes until all of that passed.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { MANIFEST, HOST_APIS, checkManifest, modulesDir, installPackages, ModuleError } from './modules.mjs'

export const PACKAGE_INDEX = 'aimaestro-package.json'
export const PACKAGE_SIG = 'aimaestro-package.sig'
/** Written into the module folder at install: what the package put there, so an update replaces exactly that */
export const SOURCE_FILE = '.aimaestro-package-source.json'
export const PACKAGE_FORMAT = 1
const MAX_BYTES = 300 * 1024 * 1024
const NAME_RE = /^[a-z][a-z0-9-]{1,39}$/

/** Publishers AI Maestro trusts out of the box: id, name, raw Ed25519 public key (base64) */
export const BUILTIN_PUBLISHERS = [
  { id: '23blocks', name: '23blocks Inc.', publicKey: 'vPnwIzKbR3cdDId3ZildoLVjQBfl1Qvbwv/7LG7l5fg=' },
]

/** Built-in publishers plus the ones this host's owner added in ~/.aimaestro/module-publishers.json */
export function trustedPublishers(file = path.join(os.homedir(), '.aimaestro', 'module-publishers.json')) {
  let extra = []
  try { extra = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { /* none */ }
  const ok = (p) => p && typeof p.id === 'string' && NAME_RE.test(p.id) && typeof p.publicKey === 'string'
  return [...BUILTIN_PUBLISHERS, ...(Array.isArray(extra) ? extra.filter(ok) : [])]
}

/** A raw 32-byte Ed25519 public key (base64) as a KeyObject */
export function publicKeyFromRaw(b64) {
  const raw = Buffer.from(b64, 'base64')
  if (raw.length !== 32) throw new Error('an Ed25519 public key is 32 bytes')
  return crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' })
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** Every entry under dir as a relative POSIX path; throws on anything that is not a plain file or folder */
export function listFiles(dir, rel = '') {
  const out = []
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...listFiles(dir, r))
    else if (e.isFile()) out.push(r)
    else throw new ModuleError(`the package holds ${r}, which is not a plain file`)
  }
  return out
}

/**
 * Check an unpacked package: the signature over the index by a trusted publisher, then every file's hash, and that the
 * archive holds exactly the files the index lists. Returns the index and the publisher.
 * @param {string} dir
 * @param {{ publishers?: { id: string, name: string, publicKey: string }[], filesToo?: boolean }} [opts]
 */
export function verifyPackageDir(dir, { publishers = trustedPublishers(), filesToo = true } = {}) {
  let bytes, index, sig
  try {
    bytes = fs.readFileSync(path.join(dir, PACKAGE_INDEX))
    index = JSON.parse(bytes.toString('utf8'))
    sig = Buffer.from(fs.readFileSync(path.join(dir, PACKAGE_SIG), 'utf8').trim(), 'base64')
  } catch { throw new ModuleError(`not an AI Maestro module package: ${PACKAGE_INDEX} or ${PACKAGE_SIG} is missing or unreadable`) }
  if (index?.package !== PACKAGE_FORMAT) throw new ModuleError(`package format ${index?.package} is not one this AI Maestro reads (${PACKAGE_FORMAT})`)
  const pub = publishers.find(p => p.id === index.publisher)
  if (!pub) throw new ModuleError(`unknown publisher "${index.publisher}": add its key to ~/.aimaestro/module-publishers.json only if you trust it`, 403)
  let good = false
  try { good = crypto.verify(null, bytes, publicKeyFromRaw(pub.publicKey), sig) } catch { good = false }
  if (!good) throw new ModuleError(`the signature does not match publisher "${pub.id}": the package was changed or not signed by them`, 403)
  if (!NAME_RE.test(index.name || '') || typeof index.version !== 'string' || !index.files || typeof index.files !== 'object') throw new ModuleError(`${PACKAGE_INDEX} is incomplete`)
  if (filesToo) {
    const listed = Object.keys(index.files).sort()
    const found = listFiles(dir).filter(f => f !== PACKAGE_INDEX && f !== PACKAGE_SIG).sort()
    const extra = found.filter(f => !(f in index.files))
    const missing = listed.filter(f => !found.includes(f))
    if (extra.length) throw new ModuleError(`the package holds files its index does not list: ${extra.slice(0, 5).join(', ')}`, 403)
    if (missing.length) throw new ModuleError(`the package lacks files its index lists: ${missing.slice(0, 5).join(', ')}`, 403)
    for (const f of listed) if (sha256(fs.readFileSync(path.join(dir, f))) !== index.files[f]) throw new ModuleError(`${f} differs from what the publisher signed`, 403)
  }
  return { index, publisher: { id: pub.id, name: pub.name } }
}

const run = promisify(execFile)
// bsdtar (macOS) and GNU tar both refuse absolute and `..` member paths by default; links are refused after unpacking
const untar = (archive, into, members = []) =>
  run('tar', ['-xzf', archive, '-C', into, '--no-same-owner', ...members], { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 })

async function readSource({ url, data }) {
  if (data) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    if (buf.length > MAX_BYTES) throw new ModuleError('the package is larger than 300 MB', 413)
    return buf
  }
  if (typeof url !== 'string' || !/^https:\/\/\S+$/.test(url.trim())) throw new ModuleError('give the package file, or an https:// link to it')
  const res = await fetch(url.trim(), { signal: AbortSignal.timeout(300_000), redirect: 'follow' }).catch(err => { throw new ModuleError(`could not download it: ${err.message}`, 502) })
  if (!res.ok) throw new ModuleError(`could not download it: HTTP ${res.status}`, 502)
  if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) throw new ModuleError('the package is larger than 300 MB', 413)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) throw new ModuleError('the package is larger than 300 MB', 413)
  return buf
}

/**
 * Install a module from a package (the file's bytes, or an https link), or update one that came from a package of the
 * same publisher. It loads at the next restart.
 * @param {{ url?: string, data?: Buffer | Uint8Array }} src
 * @param {{ dir?: string, publishers?: any[], install?: boolean }} [opts]
 */
export async function addModuleFromPackage(src = {}, { dir = modulesDir(), publishers = trustedPublishers(), install = true } = {}) {
  const buf = await readSource(src)
  fs.mkdirSync(dir, { recursive: true })
  const work = fs.mkdtempSync(path.join(dir, '.adding-pkg-'))
  try {
    const archive = path.join(work, 'package.tgz')
    fs.writeFileSync(archive, buf)
    const head = path.join(work, 'head'); fs.mkdirSync(head)
    // the index and the signature first: only a known publisher's package is unpacked in full
    // GNU tar names members exactly: an archive made from "." holds ./aimaestro-package.json
    await untar(archive, head, [PACKAGE_INDEX, PACKAGE_SIG])
      .catch(() => untar(archive, head, [`./${PACKAGE_INDEX}`, `./${PACKAGE_SIG}`]))
      .catch(() => { throw new ModuleError('not an AI Maestro module package (no signed index at its root)') })
    verifyPackageDir(head, { publishers, filesToo: false })
    const body = path.join(work, 'body'); fs.mkdirSync(body)
    await untar(archive, body).catch(err => { throw new ModuleError(`the package does not unpack: ${String(err.stderr || err.message).slice(0, 200)}`) })
    const { index, publisher } = verifyPackageDir(body, { publishers })

    let manifest
    try { manifest = JSON.parse(fs.readFileSync(path.join(body, MANIFEST), 'utf8')) } catch { throw new ModuleError(`the package has no readable ${MANIFEST}`) }
    const bad = checkManifest(manifest)
    if (bad.length) throw new ModuleError(`${MANIFEST}: ${bad.join('; ')}`)
    if (manifest.name !== index.name || manifest.version !== index.version) throw new ModuleError(`the manifest (${manifest.name} ${manifest.version}) does not match the package index (${index.name} ${index.version})`)
    if (!HOST_APIS.includes(manifest.requires.hostApi)) throw new ModuleError(`it needs host API ${manifest.requires.hostApi}; this AI Maestro serves ${HOST_APIS.join(', ')}`)

    const files = Object.keys(index.files)
    const target = path.join(dir, manifest.name)
    let updated = false
    if (fs.existsSync(target)) {
      let prev = null
      try { prev = JSON.parse(fs.readFileSync(path.join(target, SOURCE_FILE), 'utf8')) } catch { /* not from a package */ }
      if (!prev) throw new ModuleError(`${manifest.name} is already on this host and did not come from a package (${target}); remove it first`, 409)
      if (prev.publisher !== publisher.id) throw new ModuleError(`${manifest.name} on this host came from publisher "${prev.publisher}", this package from "${publisher.id}"`, 409)
      // replace what the old package installed; the module's own data in the folder stays
      for (const f of prev.files || []) {
        const at = path.join(target, f)
        if (path.relative(target, at).startsWith('..')) continue
        fs.rmSync(at, { force: true })
      }
      updated = true
    }
    for (const f of [MANIFEST, ...files.filter(f => f !== MANIFEST)]) {
      const to = path.join(target, f)
      fs.mkdirSync(path.dirname(to), { recursive: true })
      fs.copyFileSync(path.join(body, f), to)
    }
    if (install) await installPackages(target)
    const source = { package: PACKAGE_FORMAT, name: index.name, version: index.version, publisher: publisher.id, sha256: sha256(buf), files, installedAt: new Date().toISOString() }
    fs.writeFileSync(path.join(target, SOURCE_FILE), JSON.stringify(source, null, 2))
    return { name: index.name, version: index.version, publisher, dir: target, updated, restartNeeded: true }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/** The package an installed module came from, or null (a git checkout or a folder put there by hand) */
export function packageSource(moduleDir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(moduleDir, SOURCE_FILE), 'utf8'))
    return { version: s.version, publisher: s.publisher, sha256: s.sha256, installedAt: s.installedAt }
  } catch { return null }
}
