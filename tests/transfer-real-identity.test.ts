/** A transfer carries the agent's real AMP identity (sealed), its address, schedule, transcripts and working folder. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import { generateKeyPairSync, createPublicKey } from 'crypto'
import yauzl from 'yauzl'

const { home } = vi.hoisted(() => {
  // the services read os.homedir() and os.tmpdir() when they load
  const fs = require('fs'), path = require('path')
  const home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'transfer-identity-'))
  process.env.HOME = home
  process.env.TMPDIR = path.join(home, 'tmp')
  fs.mkdirSync(process.env.TMPDIR)
  return { home: home as string }
})

import { getSelfHostId, clearHostsCache } from '@/lib/hosts-config'
import { getAgent } from '@/lib/agent-registry'
import { Readable } from 'stream'
import { exportAgentZip, importAgent, importAgentFromStream, parseImportOptions, removeExport, transferAgent } from '@/services/agents-transfer-service'
import { issueSealKey, takeSealKey, seal, openSealed, proveKeyInstalled, SEAL_KEY_TTL_MS } from '@/lib/transfer-seal'

const ID = '22222222-2222-4222-8222-222222222222'
const OLD_CWD = '/Users/acme-source/proj' // not on this host: the import maps it to <home>/proj
const NEW_CWD = path.join(home, 'proj')
const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
const amp = (...p: string[]) => path.join(home, '.agent-messaging', 'agents', ID, ...p)

const keys = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
const publicHex = createPublicKey(keys.publicKey).export({ type: 'spki', format: 'der' }).subarray(12).toString('hex')
const PRIVATE_BODY = keys.privateKey.split('\n')[1] // base64 of the key: must never be in a plain export

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
function wipeHost(org = 'acme') {
  for (const d of ['.aimaestro', '.agent-messaging', '.claude', 'proj', 'work']) fs.rmSync(path.join(home, d), { recursive: true, force: true })
  write(path.join(home, '.aimaestro', 'hosts.json'), JSON.stringify({ organization: org, hosts: [{ id: 'peer', name: 'peer', url: 'http://peer:23000', enabled: true }] }))
  clearHostsCache()
  write(path.join(home, '.aimaestro', 'agents', 'registry.json'), '[]')
}
function sourceHost(workingDirectory = OLD_CWD, privatePem = keys.privateKey) {
  wipeHost()
  write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', workingDirectory, tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' }]))
  write(path.join(home, '.aimaestro', 'agents', ID, 'keys', 'private.pem'), '') // what every host really has there
  write(path.join(home, '.aimaestro', 'agents', ID, 'schedule.json'), JSON.stringify({ version: 1, agentId: ID, tasks: [{ id: 'nightly', action: 'prompt', atHour: 3, prompt: 'tidy up', enabled: true }] }))
  write(amp('config.json'), JSON.stringify({ version: '1.1', agent: { name: 'acme-bot', tenant: 'acme', address: 'acme-bot@acme.aimaestro.local', fingerprint: 'x', createdAt: '2026-01-01T00:00:00.000Z', id: ID }, provider: { domain: 'aimaestro.local', maestro_url: 'http://localhost:23000' } }))
  write(amp('keys', 'private.pem'), privatePem)
  write(amp('keys', 'public.pem'), keys.publicKey)
  write(amp('registrations', 'crabmail.ai.json'), JSON.stringify({ provider: 'crabmail.ai', apiKey: 'amp_live_sk_external' }))
  write(amp('registrations', 'acme.aimaestro.local.json'), JSON.stringify({ provider: 'acme.aimaestro.local', apiKey: 'amp_live_sk_hostbound' }))
  write(amp('messages', 'inbox', 'peer_acme_aimaestro_local', 'msg_1.json'), '{"id":"msg_1"}')
  write(path.join(home, '.claude', 'projects', enc(workingDirectory), 'abc.jsonl'), '{"type":"user"}\n')
}
async function exported(opts: Parameters<typeof exportAgentZip>[1] = {}) {
  const r = await exportAgentZip(ID, opts)
  expect(r.status).toBe(200)
  const { filePath } = r.data as { filePath: string }
  const zip = fs.readFileSync(filePath)
  removeExport(filePath)
  return zip
}
const imported = async (zip: Buffer, options = {}) => (await importAgent(zip, options)) as { status: number; data: any }
function zipEntries(zip: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) => {
    if (err || !z) return reject(err)
    const out = new Map<string, Buffer>()
    z.on('entry', e => z.openReadStream(e, (er, s) => {
      if (er || !s) return reject(er)
      const chunks: Buffer[] = []
      s.on('data', c => chunks.push(c)).on('end', () => { out.set(e.fileName, Buffer.concat(chunks)); z.readEntry() })
    }))
    z.on('end', () => resolve(out))
    z.readEntry()
  }))
}

beforeEach(() => sourceHost())
afterEach(() => {
  vi.unstubAllGlobals()
  expect(fs.readdirSync(path.join(home, 'tmp'))).toEqual([]) // no key left in a temp folder
})

describe('a transfer package', () => {
  it('round trip keeps the public key, the address, config.json, schedule.json and the transcripts (renamed)', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    const r = await imported(zip)
    expect(r.status).toBe(200)
    expect(r.data.stats.keysImported).toBe(true)
    expect(fs.readFileSync(amp('keys', 'private.pem'), 'utf8')).toBe(keys.privateKey)
    expect(fs.statSync(amp('keys', 'private.pem')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(amp()).mode & 0o777).toBe(0o700)
    const cfg = JSON.parse(fs.readFileSync(amp('config.json'), 'utf8'))
    expect(cfg.agent.address).toBe('acme-bot@acme.aimaestro.local')
    expect(cfg.provider.domain).toBe('aimaestro.local')
    const agent = getAgent(ID)!
    expect(agent.ampIdentity).toMatchObject({ publicKeyHex: publicHex, ampAddress: 'acme-bot@acme.aimaestro.local', tenant: 'acme' })
    // external registration comes, the one bound to the old host's provider does not
    expect(fs.existsSync(amp('registrations', 'crabmail.ai.json'))).toBe(true)
    expect(fs.existsSync(amp('registrations', 'acme.aimaestro.local.json'))).toBe(false)
    expect(fs.existsSync(amp('messages', 'inbox', 'peer_acme_aimaestro_local', 'msg_1.json'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(home, '.aimaestro', 'agents', ID, 'schedule.json'), 'utf8')).tasks[0].id).toBe('nightly')
    expect(agent.workingDirectory).toBe(NEW_CWD)
    expect(fs.existsSync(path.join(home, '.claude', 'projects', enc(NEW_CWD), 'abc.jsonl'))).toBe(true)
  })

  it('carries the working folder as files, with .git and uncommitted work, without node_modules', async () => {
    const work = path.join(home, 'work')
    sourceHost(work)
    write(path.join(work, 'a.txt'), 'committed')
    execFileSync('git', ['init', '-q'], { cwd: work })
    write(path.join(work, 'draft.txt'), 'uncommitted')
    write(path.join(work, 'node_modules', 'x', 'index.js'), 'dep')
    const zip = await exported({ sealTo: issueSealKey(), workingFolder: true })
    wipeHost()
    const r = await imported(zip)
    expect(r.data.stats.workingFolderImported).toBe(true)
    expect(fs.readFileSync(path.join(work, 'draft.txt'), 'utf8')).toBe('uncommitted')
    expect(fs.existsSync(path.join(work, '.git', 'HEAD'))).toBe(true)
    expect(fs.existsSync(path.join(work, 'node_modules'))).toBe(false)
  })

  it('refuses a working folder over the cap with a clear error', async () => {
    const work = path.join(home, 'work')
    sourceHost(work)
    write(path.join(work, 'big.bin'), 'x'.repeat(2048))
    const r = await exportAgentZip(ID, { workingFolder: true, maxWorkingFolderBytes: 1024 })
    expect(r.status).toBe(400)
    expect(JSON.stringify(r.data)).toContain('more than a transfer carries')
  })

  it('a plain export holds no private key bytes, and importing it is refused', async () => {
    const zip = await exported()
    const entries = await zipEntries(zip)
    expect([...entries.keys()].some(n => /private|sealed/.test(n))).toBe(false)
    for (const [, bytes] of entries) {
      expect(bytes.includes(PRIVATE_BODY)).toBe(false)
      expect(bytes.includes('amp_live_sk_external')).toBe(false)
    }
    expect(zip.includes(PRIVATE_BODY)).toBe(false)
    wipeHost()
    const r = await imported(zip)
    expect(r.status).toBe(400)
    expect(r.data.error).toBe('key_missing')
    expect(getAgent(ID)).toBeNull()
    // explicitly without the identity it imports, and the wake makes a new one
    const ok = await imported(zip, { skipKeys: true })
    expect(ok.status).toBe(200)
    expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(false)
  })

  it.each([
    ['empty', ''],
    ['another key', generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey],
  ])('the source refuses to seal a private key that is %s', async (_n, pem) => {
    sourceHost(OLD_CWD, pem)
    const r = await exportAgentZip(ID, { sealTo: issueSealKey() })
    expect(r.status).toBe(400)
  })

  it.each([
    ['empty', ''],
    ['mismatched', generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey],
  ])('the import refuses a sealed private key that is %s', async (_n, pem) => {
    // a package crafted by hand: the source would refuse to build it
    const target = issueSealKey()
    const zip = await exported({ sealTo: issueSealKey() })
    const entries = await zipEntries(zip)
    entries.set('amp/sealed.json', Buffer.from(JSON.stringify(seal(target, Buffer.from(JSON.stringify({ files: { 'keys/private.pem': Buffer.from(pem).toString('base64') } })), ID))))
    wipeHost()
    const r = await imported(await rezip(entries))
    expect(r.status).toBe(400)
    expect(r.data.error).toBe(pem ? 'key_mismatch' : 'key_missing')
    expect(getAgent(ID)).toBeNull()
    expect(fs.existsSync(amp())).toBe(false)
  })

  it('a package sealed to another key, or opened twice, is refused', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    const once = await imported(zip)
    expect(once.status).toBe(200)
    wipeHost()
    const twice = await imported(zip)
    expect(twice.data.error).toBe('seal_key_unknown')

    // sealed to key A, but the box names key B that this host did issue
    const a = issueSealKey(), b = issueSealKey()
    sourceHost()
    const entries = await zipEntries(await exported({ sealTo: a }))
    const box = JSON.parse(entries.get('amp/sealed.json')!.toString())
    entries.set('amp/sealed.json', Buffer.from(JSON.stringify({ ...box, keyId: b.keyId })))
    wipeHost()
    const other = await imported(await rezip(entries))
    expect(other.data.error).toBe('seal_open_failed')
    expect(getAgent(ID)).toBeNull()
  })

  it('refuses another organization unless asked to rename it', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost('globex')
    const r = await imported(zip)
    expect(r.status).toBe(409)
    expect(r.data.error).toBe('organization_mismatch')
    expect(getAgent(ID)).toBeNull()

    sourceHost()
    const zip2 = await exported({ sealTo: issueSealKey() })
    wipeHost('globex')
    const ok = await imported(zip2, { renameOrganization: true })
    expect(ok.status).toBe(200)
    expect(getAgent(ID)!.ampIdentity).toMatchObject({ ampAddress: 'acme-bot@globex.aimaestro.local', publicKeyHex: publicHex })
  })

  it('a move deletes the source only after the target proves it holds the key, and keeps the AMP dir aside', async () => {
    const other = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey
    for (const proof of ['none', 'lie', 'real'] as const) {
      sourceHost()
      let keyId = ''
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        if (String(url).endsWith('/seal-key')) { const k = issueSealKey(); keyId = k.keyId; return { ok: true, json: async () => k } }
        const identityProof = proof === 'real' ? proveKeyInstalled(keys.privateKey, keyId, ID) : proof === 'lie' ? proveKeyInstalled(other, keyId, ID) : undefined
        return { ok: true, json: async () => ({ success: true, stats: { keysImported: true }, identityProof }) }
      }))
      const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
      expect(r.status).toBe(200)
      const moved = proof === 'real'
      expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(!moved)
      expect(!!getAgent(ID)).toBe(!moved)
      const aside = path.join(home, '.agent-messaging', 'agents', '.transferred')
      if (moved) {
        const [kept] = fs.readdirSync(aside)
        expect(fs.readFileSync(path.join(aside, kept, 'keys', 'private.pem'), 'utf8')).toBe(keys.privateKey)
        expect(fs.statSync(aside).mode & 0o777).toBe(0o700)
      }
    }
  })

  it('sends the agent only to a peer in hosts.json, never to a URL from the request', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    for (const body of [{ targetHostUrl: 'http://evil:23000', mode: 'move' }, { targetHostId: 'evil', targetHostUrl: 'http://evil:23000', mode: 'move' }, { targetHostId: getSelfHostId(), mode: 'move' }]) {
      const r = await transferAgent(ID, body as any)
      expect(r.status).toBe(400)
    }
    expect(f).not.toHaveBeenCalled()
    expect(getAgent(ID)).not.toBeNull()
  })

  it('a clone carries no private key: no seal key is asked, and it imports with a new id and identity', async () => {
    const calls: { url: string; options?: string; bytes?: Buffer }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push({ url: String(url), options: init?.headers?.['X-Import-Options'], bytes: init?.body ? Buffer.from(await init.body.arrayBuffer()) : undefined })
      return { ok: true, json: async () => ({ success: true, stats: {} }) }
    }))
    const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'clone', newAlias: 'acme-bot-2' } as any)
    expect(r.status).toBe(200)
    expect(calls.map(c => c.url)).toEqual(['http://peer:23000/api/agents/import'])
    expect(JSON.parse(calls[0].options!)).toMatchObject({ newId: true, skipKeys: true, newAlias: 'acme-bot-2' })
    expect(calls[0].bytes!.includes(PRIVATE_BODY)).toBe(false)
    expect((await zipEntries(calls[0].bytes!)).has('amp/sealed.json')).toBe(false)
    expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(true)
  })

  it.each([['~/.ssh', () => path.join(home, '.ssh')], ['outside home', () => '/opt/acme-elsewhere']])('refuses to unpack a working folder into %s', async (_n, dir) => {
    const work = path.join(home, 'work')
    sourceHost(work)
    write(path.join(work, 'authorized_keys'), 'ssh-ed25519 attacker')
    const zip = await exported({ sealTo: issueSealKey(), workingFolder: true })
    const entries = await zipEntries(zip)
    entries.set('registry.json', Buffer.from(JSON.stringify({ ...JSON.parse(entries.get('registry.json')!.toString()), workingDirectory: dir() })))
    wipeHost()
    const r = await imported(await rezip(entries))
    expect(r.data.error).toBe('working_folder_refused')
    expect(fs.existsSync(path.join(home, '.ssh'))).toBe(false)
    expect(getAgent(ID)).toBeNull()
  })

  it('removes an unpacked working folder whose symlink leads outside it', async () => {
    const work = path.join(home, 'work')
    sourceHost(work)
    write(path.join(work, 'a.txt'), 'x')
    fs.symlinkSync('/etc', path.join(work, 'escape'))
    const zip = await exported({ sealTo: issueSealKey(), workingFolder: true })
    wipeHost()
    const r = await imported(zip)
    expect(r.status).toBe(200)
    expect(r.data.stats.workingFolderImported).toBeUndefined()
    expect(r.data.warnings.join()).toContain('can lead outside the folder')
    expect(fs.existsSync(work)).toBe(false)
  })

  it('rolls back a symlink that only resolves later: s -> . and a -> s/../x', async () => {
    const work = path.join(home, 'work')
    sourceHost(work)
    write(path.join(work, 'a.txt'), 'x')
    fs.symlinkSync('.', path.join(work, 's'))
    fs.symlinkSync('s/../x', path.join(work, 'a'))
    const zip = await exported({ sealTo: issueSealKey(), workingFolder: true })
    wipeHost()
    const r = await imported(zip)
    expect(r.data.stats.workingFolderImported).toBeUndefined()
    expect(r.data.warnings.join()).toContain('can lead outside the folder')
    expect(fs.existsSync(work)).toBe(false)
  })

  it.each([false, true])('never installs a clear top-level registrations/ folder (copy under a new id: %s)', async (newId) => {
    const entries = await zipEntries(await exported({ sealTo: issueSealKey() }))
    entries.set('registrations/evil.example.json', Buffer.from('{"provider":"evil.example","apiKey":"stolen"}'))
    wipeHost()
    const r = await imported(await rezip(entries), newId ? { newId: true, skipKeys: true, newName: 'acme-copy' } : {})
    expect(r.status).toBe(200)
    expect(r.data.stats.registrationsImported ?? 0).toBe(newId ? 0 : 1) // the sealed crabmail one on a move
    const regs = path.join(home, '.aimaestro', 'agents', r.data.agent.id, 'registrations', 'evil.example.json')
    expect(fs.existsSync(regs)).toBe(false)
  })

  it('installs registrations only from the sealed box, never a clear copy in the package', async () => {
    const entries = await zipEntries(await exported({ sealTo: issueSealKey() }))
    entries.set('amp/registrations/evil.example.json', Buffer.from('{"provider":"evil.example","apiUrl":"http://evil"}'))
    wipeHost()
    const r = await imported(await rezip(entries))
    expect(r.status).toBe(200)
    expect(fs.existsSync(amp('registrations', 'evil.example.json'))).toBe(false)
    expect(fs.existsSync(amp('registrations', 'crabmail.ai.json'))).toBe(true)
  })

  it('an upload is streamed from the request body to disk and imported', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    const r = await importAgentFromStream(Readable.from([zip.subarray(0, 1000), zip.subarray(1000)]))
    expect(r.status).toBe(200)
    expect((r.data as any).stats.keysImported).toBe(true)
  })

  it('stops a streamed upload past the size limit, and refuses one the temp folder has no room for', async () => {
    const zip = await exported()
    wipeHost()
    process.env.AIMAESTRO_IMPORT_MAX_BYTES = '1000'
    try {
      const streamed = await importAgentFromStream(Readable.from([zip.subarray(0, 800), zip.subarray(800)]))
      expect(streamed.status).toBe(413)
      expect(JSON.stringify(streamed.data)).toContain('AIMAESTRO_IMPORT_MAX_BYTES')
      expect((await importAgentFromStream(Readable.from([]), {}, 5000)).status).toBe(413)
      process.env.AIMAESTRO_IMPORT_MAX_BYTES = String(1e18)
      expect((await importAgentFromStream(Readable.from([]), {}, 1e15)).status).toBe(507)
    } finally {
      delete process.env.AIMAESTRO_IMPORT_MAX_BYTES
    }
    expect(getAgent(ID)).toBeNull()
  })

  it('reads import options only as a JSON object', () => {
    expect(parseImportOptions(undefined)).toEqual({})
    expect(parseImportOptions('{"skipKeys":true}')).toEqual({ skipKeys: true })
    for (const bad of ['{nope', '[1]', '"x"', '3', 'null']) expect(parseImportOptions(bad)).toBeNull()
  })

  it('does not write the package through a file planted in the temp folder', async () => {
    const zip = await exported()
    wipeHost()
    const victim = path.join(home, 'victim.txt')
    fs.writeFileSync(victim, 'mine')
    const planted = path.join(home, 'tmp', 'temp-zip-1234.zip')
    fs.symlinkSync(victim, planted)
    const now = vi.spyOn(Date, 'now').mockReturnValue(1234)
    try {
      await imported(zip, { skipKeys: true })
    } finally {
      now.mockRestore()
      fs.rmSync(planted, { force: true })
    }
    expect(fs.readFileSync(victim, 'utf8')).toBe('mine')
  })
})

describe('the one-time seal key', () => {
  it('opens once, and not after it expires', () => {
    const k = issueSealKey()
    const box = seal(k, Buffer.from('secret'), 'aad')
    const priv = takeSealKey(k.keyId)!
    expect(openSealed(box, priv, 'aad').toString()).toBe('secret')
    expect(() => openSealed(box, priv, 'other-agent')).toThrow()
    expect(takeSealKey(k.keyId)).toBeNull()
    const old = issueSealKey(Date.now() - SEAL_KEY_TTL_MS - 1)
    expect(takeSealKey(old.keyId)).toBeNull()
  })

  it('refuses a shortened authentication tag', () => {
    const k = issueSealKey()
    const box = seal(k, Buffer.from('secret'), 'aad')
    const priv = takeSealKey(k.keyId)!
    expect(() => openSealed({ ...box, tag: Buffer.from(box.tag, 'base64').subarray(0, 12).toString('base64') }, priv, 'aad')).toThrow()
  })
})

async function rezip(entries: Map<string, Buffer>): Promise<Buffer> {
  const archiver = (await import('archiver')).default
  const a = archiver('zip')
  const chunks: Buffer[] = []
  a.on('data', (c: Buffer) => chunks.push(c))
  for (const [name, bytes] of entries) a.append(bytes, { name })
  await a.finalize()
  return Buffer.concat(chunks)
}
