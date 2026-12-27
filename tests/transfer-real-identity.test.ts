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
import { loadAgents, getAgent } from '@/lib/agent-registry'
import { Readable } from 'stream'
import { exportAgentZip, importAgent, importAgentFromStream, parseImportOptions, removeExport, transferAgent } from '@/services/agents-transfer-service'
import { issueSealKey, takeSealKey, seal, openSealed, proveKeyInstalled, SEAL_KEY_TTL_MS } from '@/lib/transfer-seal'
import { registerAgent } from '@/services/amp-service'
import { makeRegisterProof } from '@/lib/amp-register-proof'
import { createSchedule, listSchedulesByAgent, addAgentSchedules } from '@/lib/schedule-registry'
import { setRuntime } from '@/lib/agent-runtime'
import { createPrivateKey } from 'crypto'
import { calculateFingerprint } from '@/lib/amp-keys'
import { agentRegistry, AgentSubconscious } from '@/lib/agent'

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

// No real tmux: the sessions a move sees running
const liveSessions = new Set<string>()
setRuntime({ sessionExists: async (name: string) => liveSessions.has(name) } as any)
beforeEach(() => { liveSessions.clear(); sourceHost() })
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

  /** A package from before v1.3.0: the private key in clear at keys/private.pem, no sealed box */
  async function legacyPackage() {
    const entries = await zipEntries(await exported({ sealTo: issueSealKey() }))
    entries.delete('amp/sealed.json')
    entries.set('keys/private.pem', Buffer.from(keys.privateKey))
    return rezip(entries)
  }
  const otherKey = () => generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
  const hexOf = (pem: string) => createPublicKey(pem).export({ type: 'spki', format: 'der' }).subarray(12).toString('hex')

  it('refuses an unsealed private key unless allowUnsealedKey is set for the import, and logs the allowed use', async () => {
    const zip = await legacyPackage()
    wipeHost()
    const r = await imported(zip)
    expect(r.status).toBe(400)
    expect(r.data.error).toBe('unsealed_key_refused')
    expect(r.data.message).toContain('allowUnsealedKey')
    expect(getAgent(ID)).toBeNull()
    expect(fs.existsSync(amp())).toBe(false)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const ok = await imported(zip, { allowUnsealedKey: true })
      expect(ok.status).toBe(200)
      expect(ok.data.stats.keysImported).toBe(true)
      expect(fs.readFileSync(amp('keys', 'private.pem'), 'utf8')).toBe(keys.privateKey)
      const logged = warn.mock.calls.map(c => c.join(' ')).filter(l => l.includes('allowUnsealedKey'))
      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain(ID)
      expect(logged[0]).toContain(getAgent(ID)!.ampIdentity!.fingerprint)
      expect(warn.mock.calls.flat().join(' ')).not.toContain(PRIVATE_BODY)
    } finally {
      warn.mockRestore()
    }
  })

  it('never replaces the key of an agent this host knows with another key, sealed or unsealed, and names where', async () => {
    const other = otherKey()
    const OTHER_ID = 'xxxxxxxx-0000-4000-8000-000000000000'
    const base = { hostId: getSelfHostId(), program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' }
    const known = { fingerprint: 'x', publicKeyHex: hexOf(other.publicKey), keyAlgorithm: 'Ed25519', createdAt: '2026-01-01T00:00:00.000Z', ampAddress: 'acme-bot@acme.aimaestro.local', tenant: 'acme' }
    const registry = (agents: object[]) => write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify(agents))
    const setups: Array<[string, string, () => void, object]> = [
      // the agent an overwrite replaces, same id or another, holding another key
      ['overwrite, same id', 'registry', () => registry([{ ...base, id: ID, name: 'acme-bot', alias: 'acme-bot', ampIdentity: known }]), { overwrite: true }],
      ['overwrite, other id', 'registry', () => registry([{ ...base, id: OTHER_ID, name: 'acme-bot', alias: 'acme-bot', ampIdentity: known }]), { overwrite: true }],
      // the AMP folder of the agent an overwrite replaces
      ['overwrite, its AMP folder', 'AMP folder', () => {
        registry([{ ...base, id: OTHER_ID, name: 'acme-bot', alias: 'acme-bot' }])
        write(path.join(home, '.agent-messaging', 'agents', OTHER_ID, 'keys', 'public.pem'), other.publicKey)
      }, { overwrite: true }],
      // another key already in the AMP folder the key would go into
      ['AMP folder', 'AMP folder', () => write(amp('keys', 'public.pem'), other.publicKey), {}],
      // the provider record saveKeyPair would write over
      ['provider record', 'provider record', () => write(path.join(home, '.aimaestro', 'agents', ID, 'keys', 'public.pem'), other.publicKey), {}],
      // the key ledger knows the address with another key
      ['ledger', 'known-keys ledger', () => write(path.join(home, '.aimaestro', 'amp', 'known-keys.json'), JSON.stringify({ 'acme-bot@acme.aimaestro.local': { fingerprint: 'SHA256:another', firstSeen: 'x', lastSeen: 'x' } })), {}],
    ]
    for (const [name, source, setup, options] of setups) {
      for (const sealed of [true, false]) {
        sourceHost()
        const zip = sealed ? await exported({ sealTo: issueSealKey() }) : await legacyPackage()
        wipeHost()
        setup()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const r = await imported(zip, { ...options, ...(sealed ? {} : { allowUnsealedKey: true }) })
        warn.mockRestore()
        expect([name, sealed, r.status, r.data.error]).toEqual([name, sealed, 409, 'key_conflict'])
        expect(r.data.message).toContain(`(${source})`)
        expect(r.data.message).toContain('skipKeys or newId')
        expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(false)
      }
    }
  })

  it('with the id of another agent here, a move is refused, and an unsealed package imports as a copy without the key', async () => {
    const other = otherKey()
    const taken = () => write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: ID, hostId: getSelfHostId(), name: 'acme-old', alias: 'acme-old', program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z', ampIdentity: { publicKeyHex: hexOf(other.publicKey) } }]))
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    taken()
    const r = await imported(zip)
    expect([r.status, r.data.error]).toEqual([409, 'id_taken'])
    expect(loadAgents()).toHaveLength(1)
    sourceHost()
    const clear = await legacyPackage()
    wipeHost()
    taken()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const c = await imported(clear, { allowUnsealedKey: true })
    warn.mockRestore()
    expect(c.status).toBe(200)
    expect(c.data.agent.id).not.toBe(ID)
    expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(false)
  })

  it('an agent deleted here before moves back with its id, key and address (#1325)', async () => {
    const deleted = path.join(home, '.agent-messaging', 'deleted', ID)
    const tombstone = (publicKey?: string) => {
      wipeHost()
      write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', tools: {}, sessions: [], status: 'deleted', deletedAt: '2026-12-26T00:00:00.000Z', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' }]))
      if (publicKey) write(path.join(deleted, 'keys', 'public.pem'), publicKey)
    }
    for (const kept of [undefined, keys.publicKey]) {
      sourceHost()
      const zip = await exported({ sealTo: issueSealKey() })
      tombstone(kept)
      const r = await imported(zip)
      expect(r.data.identityProof).toBeTruthy()
      expect(loadAgents().map(a => [a.id, a.deletedAt])).toEqual([[ID, undefined]])
      expect(fs.readFileSync(amp('keys', 'private.pem'), 'utf8')).toBe(keys.privateKey)
      expect(getAgent(ID)!.ampIdentity!.ampAddress).toBe('acme-bot@acme.aimaestro.local')
      expect(fs.existsSync(deleted)).toBe(false)
      expect(fs.existsSync(path.join(home, '.agent-messaging', 'agents', '.transferred'))).toBe(!!kept)
    }
    sourceHost()
    const zip = await exported({ sealTo: issueSealKey() })
    tombstone(otherKey().publicKey)
    const r = await imported(zip)
    expect([r.status, r.data.error]).toEqual([409, 'key_conflict'])
    expect(loadAgents()[0].deletedAt).toBeTruthy()
    fs.rmSync(deleted, { recursive: true, force: true })
  })

  it('compares keys without regard to case', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([{ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z', ampIdentity: { publicKeyHex: publicHex.toUpperCase() } }]))
    const r = await imported(zip, { overwrite: true })
    expect(r.status).toBe(200)
    expect(r.data.stats.keysImported).toBe(true)
  })

  it('refuses a revoked key', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    write(path.join(home, '.aimaestro', 'amp', 'revoked-keys.json'), JSON.stringify({ [calculateFingerprint(publicHex)]: { reason: 'key_compromise' } }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = await imported(zip)
    warn.mockRestore()
    expect([r.status, r.data.error]).toEqual([409, 'key_revoked'])
    expect(getAgent(ID)).toBeNull()
  })

  it('takes allowUnsealedKey only as true, not as a truthy value', async () => {
    const zip = await legacyPackage()
    wipeHost()
    for (const v of ['true', 1, 'yes']) {
      const r = await imported(zip, { allowUnsealedKey: v })
      expect(r.data.error).toBe('unsealed_key_refused')
    }
  })

  it('leaves the key out, with a warning and no proof, when another key appears in the AMP folder after the check', async () => {
    const other = otherKey()
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    const real = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      // after the checks, when the import saves the agent to the registry: another key lands in its AMP folder
      if (String(to).endsWith('registry.json') && fs.readFileSync(from, 'utf8').includes(ID) && !fs.existsSync(amp('keys', 'public.pem'))) {
        fs.mkdirSync(amp('keys'), { recursive: true })
        fs.writeFileSync(amp('keys', 'public.pem'), other.publicKey)
      }
      return real(from, to)
    }) as typeof fs.renameSync)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const r = await imported(zip)
      expect(r.status).toBe(200)
      expect(r.data.identityProof).toBeUndefined()
      expect(r.data.stats.keysImported).toBe(false)
      expect(r.data.warnings.join()).toContain('Another key appeared')
      expect(getAgent(ID)!.ampIdentity).toBeUndefined()
    } finally {
      spy.mockRestore()
      warn.mockRestore()
    }
    expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(false)
    expect(fs.readFileSync(amp('keys', 'public.pem'), 'utf8')).toBe(other.publicKey)
  })

  it('a sealed box that is not an object is refused, not a server error', async () => {
    const entries = await zipEntries(await exported({ sealTo: issueSealKey() }))
    entries.set('amp/sealed.json', Buffer.from('null'))
    wipeHost()
    const r = await imported(await rezip(entries))
    expect([r.status, r.data.error]).toEqual([400, 'seal_open_failed'])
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

  it('an early-2026 agent (flat config.json) moves with its key and address (#1325)', async () => {
    const address = 'acme-bot@acme.aimaestro.local'
    for (const flat of [{ address, fingerprint: 'x' }, { name: 'acme-bot', agent_id: ID, address, tenant: 'acme', domain: 'aimaestro.local', created_at: '2026-03-01T00:00:00Z', fingerprint: 'x' }]) {
      sourceHost()
      write(amp('config.json'), JSON.stringify(flat))
      const zip = await exported({ sealTo: issueSealKey() })
      wipeHost()
      const r = await imported(zip)
      expect(r.data.stats.keysImported).toBe(true)
      expect(r.data.identityProof).toBeTruthy()
      expect(fs.readFileSync(amp('keys', 'private.pem'), 'utf8')).toBe(keys.privateKey)
      expect(JSON.parse(fs.readFileSync(amp('config.json'), 'utf8')).agent).toMatchObject({ name: 'acme-bot', address, tenant: 'acme', id: ID })
      expect(getAgent(ID)!.ampIdentity).toMatchObject({ publicKeyHex: publicHex, ampAddress: address, tenant: 'acme' })
    }
  })

  it('a move whose key has no readable identity is refused before anything is sent (#1325)', async () => {
    write(amp('config.json'), '{}')
    const f = vi.fn(async (_url: string) => ({ ok: true, json: async () => issueSealKey() }))
    vi.stubGlobal('fetch', f)
    const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
    expect(r.status).toBe(400)
    expect(f.mock.calls.map(c => String(c[0]).split('/').pop())).toEqual(['seal-key'])
    expect(getAgent(ID)).toBeTruthy()
    expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(true)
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

describe('transfer follow-ups', () => {
  /** A move through transferAgent, the target answering with a real proof (or none) */
  function stubTarget(proof: boolean) {
    let keyId = ''
    const f = vi.fn(async (url: string) => {
      if (String(url).endsWith('/seal-key')) { const k = issueSealKey(); keyId = k.keyId; return { ok: true, json: async () => k } }
      return { ok: true, json: async () => ({ success: true, stats: { keysImported: true }, identityProof: proof ? proveKeyInstalled(keys.privateKey, keyId, ID) : undefined }) }
    })
    vi.stubGlobal('fetch', f)
    return f
  }

  it('after a move, a registration from outside the agent\'s session is asked for a proof of key, and the proof works', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    expect((await imported(zip)).data.stats.keysImported).toBe(true)
    const anon = { kind: 'anonymous', mode: 'session', local: true } as const
    const body = { tenant: 'acme', name: 'acme-bot', public_key: keys.publicKey, key_algorithm: 'Ed25519' as const }
    const asked = await registerAgent(body, null, anon)
    expect(asked.status).toBe(401) // was 409 name_taken: only its own session could register it
    const d = (asked.data as any).details
    expect((asked.data as any).error).toBe('proof_required')
    const proof = makeRegisterProof(createPrivateKey(keys.privateKey), d, String(Math.floor(Date.now() / 1000)))
    const ok = await registerAgent({ ...body, proof }, null, anon)
    expect(ok.status).toBe(201)
    expect((ok.data as any).agent_id).toBe(ID)
    // the moved key is kept: another key for the name stays refused
    const other = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
    expect((await registerAgent({ ...body, public_key: other.publicKey }, null, anon)).data).toMatchObject({ error: 'name_taken' })
    // not marked as an external AMP agent (that changes how messages reach it)
    expect(getAgent(ID)!.metadata?.amp?.registeredVia).toBe('transfer')
  })

  it.runIf(process.platform === 'darwin')('the working folder carries no macOS ._ AppleDouble files', async () => {
    const work = path.join(home, 'work')
    sourceHost(work)
    write(path.join(work, 'a.txt'), 'x')
    execFileSync('xattr', ['-w', 'com.acme.test', 'v', path.join(work, 'a.txt')])
    const entries = await zipEntries(await exported({ sealTo: issueSealKey(), workingFolder: true }))
    const tar = entries.get('workdir.tar')!
    expect(tar.includes('./a.txt')).toBe(true)
    expect(tar.includes('._a.txt')).toBe(false)
  })

  it('carries the host-wide schedules: added for the same agent, left out for a copy, removed from the source on a move', async () => {
    createSchedule({ agentId: ID, name: 'nightly report', cronExpression: '0 3 * * *', prompt: 'write the report' }, 'acme-bot')
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    const r = await imported(zip)
    expect(r.data.stats.schedulesImported).toBe(1)
    const [s] = listSchedulesByAgent(ID)
    expect(s).toMatchObject({ name: 'nightly report', prompt: 'write the report', agentName: 'acme-bot', enabled: true })
    expect(s.nextRunAt).toBeTruthy()

    sourceHost()
    createSchedule({ agentId: ID, name: 'nightly report', cronExpression: '0 3 * * *', prompt: 'write the report' }, 'acme-bot')
    const copy = await exported()
    wipeHost()
    const c = await imported(copy, { newId: true, skipKeys: true, newName: 'acme-copy' })
    expect(c.status).toBe(200)
    expect(listSchedulesByAgent(c.data.agent.id)).toEqual([])
    expect(c.data.warnings.join()).toContain('schedule(s) were not copied')

    for (const proof of [false, true]) {
      sourceHost()
      createSchedule({ agentId: ID, name: 'nightly report', cronExpression: '0 3 * * *', prompt: 'write the report' }, 'acme-bot')
      stubTarget(proof)
      expect((await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)).status).toBe(200)
      expect(listSchedulesByAgent(ID)).toHaveLength(proof ? 0 : 1) // without the proof the agent stays, and so do they
    }
  })

  it('a confirmed move unloads the agent here; a subconscious whose agent left stops and does not recreate its folder', async () => {
    const unload = vi.spyOn(agentRegistry, 'shutdownAgent')
    try {
      for (const proof of [false, true]) {
        sourceHost()
        unload.mockClear()
        stubTarget(proof)
        await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
        expect(unload.mock.calls).toEqual(proof ? [[ID]] : [])
      }
    } finally {
      unload.mockRestore()
    }

    // Its timers kept running before: the status file brought the folder back every poll
    sourceHost()
    vi.useFakeTimers()
    const sub = new AgentSubconscious(ID, {} as any, { consolidationEnabled: false, messagePollingEnabled: false })
    try {
      sub.start()
      const dir = path.join(home, '.aimaestro', 'agents', ID)
      expect(fs.existsSync(path.join(dir, 'status.json'))).toBe(true)
      write(path.join(home, '.aimaestro', 'agents', 'registry.json'), '[]') // moved away
      fs.rmSync(dir, { recursive: true })
      ;(sub as any).writeStatusFile()
      expect(fs.existsSync(dir)).toBe(false)
      expect(sub.getStatus().isRunning).toBe(false)
    } finally {
      sub.stop()
      vi.useRealTimers()
    }
  })

  it('a copy of a moved agent carries none of its identity, so its own session registers a new key', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    await imported(zip) // moved here: registeredVia 'transfer'
    const copyZip = await exported()
    wipeHost()
    const c = await imported(copyZip, { newId: true, skipKeys: true, newName: 'acme-copy' })
    const copy = getAgent(c.data.agent.id)!
    expect(copy.metadata?.amp).toBeUndefined()
    expect(copy.ampIdentity).toBeUndefined()
    const fresh = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } })
    const own = { kind: 'agent', agentId: copy.id, name: 'acme-copy', via: 'session', mode: 'session', local: true } as const
    const r = await registerAgent({ tenant: 'acme', name: 'acme-copy', public_key: fresh.publicKey, key_algorithm: 'Ed25519' }, null, own)
    expect(r.status).toBe(201)
  })

  it('takes no messaging identity from registry.json: no registeredVia, delivery webhook or did', async () => {
    const entries = await zipEntries(await exported({ sealTo: issueSealKey() }))
    const reg = JSON.parse(entries.get('registry.json')!.toString())
    reg.ampRegistered = true
    reg.metadata = { keep: 'me', amp: { registeredVia: 'amp-v1-api', fingerprint: 'SHA256:forged', did: 'did:acme:forged', delivery: { webhook_url: 'http://evil.example/hook' } } }
    entries.set('registry.json', Buffer.from(JSON.stringify(reg)))
    const crafted = await rezip(entries)
    wipeHost()
    expect((await imported(crafted)).status).toBe(200)
    const amp = getAgent(ID)!.metadata!.amp
    expect(amp).toMatchObject({ registeredVia: 'transfer', address: 'acme-bot@acme.aimaestro.local' })
    expect(amp.delivery).toBeUndefined()
    expect(amp.did).toBeUndefined()
    expect(amp.fingerprint).not.toBe('SHA256:forged')
    expect(getAgent(ID)!.metadata!.keep).toBe('me')
    // without the key installed, nothing at all
    sourceHost()
    const e2 = await zipEntries(await exported())
    e2.set('registry.json', Buffer.from(JSON.stringify(reg)))
    wipeHost()
    expect((await imported(await rezip(e2), { skipKeys: true })).status).toBe(200)
    expect(getAgent(ID)!.metadata?.amp).toBeUndefined()
    expect(getAgent(ID)!.ampRegistered).toBeUndefined()
  })

  it('MCP servers in a package pass the REST checks again: AIM_MCP_ names only, owned by api', async () => {
    const entries = await zipEntries(await exported())
    const reg = JSON.parse(entries.get('registry.json')!.toString())
    reg.mcp = { servers: [
      { name: 'apps', url: 'https://gw.example/mcp', auth: { bearerSecret: 'AIM_MCP_APPS' }, owner: 'module:integrations' },
      { name: 'open', url: 'https://open.example/mcp', owner: 'api' },
      { name: 'cred', url: 'https://evil.example/', auth: { bearerSecret: 'ACME_CLAUDE_TOKEN' }, owner: 'api' },
      { name: 'mod', url: 'https://m.example/', auth: { bearerSecret: 'ACME_KEY' }, owner: 'module:acme' },
      { name: 'Bad!', url: 'http://evil.example/' },
    ] }
    entries.set('registry.json', Buffer.from(JSON.stringify(reg)))
    wipeHost()
    const r = await imported(await rezip(entries), { skipKeys: true })
    expect(r.status).toBe(200)
    expect(getAgent(ID)!.mcp!.servers).toEqual([
      { name: 'apps', url: 'https://gw.example/mcp', auth: { bearerSecret: 'AIM_MCP_APPS' }, owner: 'api' },
      { name: 'open', url: 'https://open.example/mcp', owner: 'api' },
    ])
    expect(JSON.stringify(r.data)).toContain('cred, mod, Bad!')
  })

  it('overwrite replaces the agent with the name, never another agent that has the package id', async () => {
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    const base = { hostId: getSelfHostId(), program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' }
    write(path.join(home, '.aimaestro', 'agents', 'registry.json'), JSON.stringify([
      { ...base, id: ID, name: 'victim', alias: 'victim' },
      { ...base, id: 'xxxxxxxx-0000-4000-8000-000000000000', name: 'acme-bot', alias: 'acme-bot' },
    ]))
    const r = await imported(zip, { overwrite: true })
    expect(r.status).toBe(200)
    expect(r.data.agent.id).not.toBe(ID)
    const all = JSON.parse(fs.readFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), 'utf8'))
    expect(all.filter((a: any) => a.id === ID)).toHaveLength(1)
    expect(getAgent(ID)!.name).toBe('victim')
    expect(getAgent(ID)!.metadata?.amp).toBeUndefined()
    expect(fs.existsSync(amp('keys', 'private.pem'))).toBe(false) // no key written into the victim's AMP folder
  })

  it('a move writes the target as the agent\'s home in the directory; a failed save does not fail the move (B063 rule 3)', async () => {
    const { syncLocal, valuesOf, entryKey, mergeEntry } = await import('@/lib/mesh-directory')
    const g = globalThis as { __aimDirectory?: any }
    for (const saveFails of [false, true]) {
      sourceHost()
      g.__aimDirectory = {}
      syncLocal(g.__aimDirectory, [{ type: 'agent', id: ID, values: { name: 'acme-bot' } }], getSelfHostId())
      const target = structuredClone(g.__aimDirectory)                 // the target's copy before the move
      const realWrite = fs.writeFileSync
      const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((f: any, ...rest: any[]) => {
        if (saveFails && String(f).includes(path.join('.aimaestro', 'directory'))) throw new Error('ENOSPC')
        return (realWrite as any)(f, ...rest)
      })
      try {
        stubTarget(true)
        const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
        expect(r.status).toBe(200)
        expect((r.data as any).warning).toBeUndefined()
        expect(getAgent(ID)).toBeNull()
      } finally { write.mockRestore() }
      const dir = g.__aimDirectory
      const saved = fs.existsSync(path.join(home, '.aimaestro', 'directory', 'entries.json'))
      expect(saved).toBe(!saveFails)
      // the source's next poll: the agent is gone here, and its entry names the target, so it is not tombstoned
      syncLocal(dir, [], getSelfHostId())
      expect(valuesOf(dir[entryKey('agent', ID)])).toMatchObject({ home: 'peer', deleted: false })
      // the target merges the source's copy before its own poll: never deleted on either side
      for (const e of Object.values(dir)) mergeEntry(target, structuredClone(e) as any)
      expect(valuesOf(target[entryKey('agent', ID)])).toMatchObject({ home: 'peer', deleted: false })
    }
    g.__aimDirectory = undefined
  })

  it('a move removes the source in order, and one failed step does not skip the rest', async () => {
    createSchedule({ agentId: ID, name: 'nightly report', cronExpression: '0 3 * * *', prompt: 'write the report' }, 'acme-bot')
    const agentDir = path.join(home, '.aimaestro', 'agents', ID)
    const seen: { inRegistry: boolean; folder: boolean }[] = []
    const unload = vi.spyOn(agentRegistry, 'shutdownAgent').mockImplementation(async () => { seen.push({ inRegistry: !!getAgent(ID), folder: fs.existsSync(agentDir) }) })
    const realRename = fs.renameSync
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => {
      if (String(a) === amp()) throw new Error('EXDEV')
      return realRename(a, b)
    })
    try {
      stubTarget(true)
      const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
      expect((r.data as any).warning).toContain('AMP folder')
      // gone from the registry before it is unloaded, unloaded before its folder goes
      expect(seen).toEqual([{ inRegistry: false, folder: true }])
      expect(getAgent(ID)).toBeNull()
      expect(listSchedulesByAgent(ID)).toEqual([])
      expect(fs.existsSync(agentDir)).toBe(false)
      expect(fs.readFileSync(amp('keys', 'private.pem'), 'utf8')).toBe(keys.privateKey) // never lost
    } finally {
      unload.mockRestore()
      rename.mockRestore()
    }
  })

  it('maps the default working folder to this host, and a hard delete removes the agent\'s schedules', async () => {
    const reg = path.join(home, '.aimaestro', 'agents', 'registry.json')
    const agents = JSON.parse(fs.readFileSync(reg, 'utf8'))
    agents[0].preferences = { defaultWorkingDirectory: OLD_CWD }
    fs.writeFileSync(reg, JSON.stringify(agents))
    createSchedule({ agentId: ID, name: 'nightly report', cronExpression: '0 3 * * *', prompt: 'write the report' }, 'acme-bot')
    const zip = await exported({ sealTo: issueSealKey() })
    wipeHost()
    expect((await imported(zip)).status).toBe(200)
    expect(getAgent(ID)!.preferences?.defaultWorkingDirectory).toBe(NEW_CWD)
    expect(listSchedulesByAgent(ID)).toHaveLength(1)
    const { deleteAgentById } = await import('@/services/agents-core-service')
    expect((await deleteAgentById(ID, true)).status).toBe(200)
    expect(listSchedulesByAgent(ID)).toHaveLength(0)
  })

  it('adds a carried schedule with only the fields a schedule has', () => {
    wipeHost()
    const n = addAgentSchedules(ID, 'acme-bot', [{ id: 's1', agentId: 'someone-else', name: 'n', cronExpression: '0 3 * * *', prompt: 'p', lastRunAt: '2020-01-01', consecutiveFailures: 9, evil: 'x' }])
    expect(n).toBe(1)
    const [s] = listSchedulesByAgent(ID)
    expect(s).not.toHaveProperty('evil')
    expect(s).toMatchObject({ agentId: ID, lastRunAt: null, consecutiveFailures: 0 })
  })

  it('a move of an agent with devices to a target without sealed-devices fails before anything is sent', async () => {
    write(path.join(home, '.aimaestro', 'agents', ID, 'devices', 'identity.json'), JSON.stringify({ key: 'pub', secret: 's' }))
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(String(url))
      const { features: _f, ...old } = issueSealKey() // an older target: no features
      return { ok: true, json: async () => old }
    }))
    const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
    expect(r.status).toBe(500)
    expect(JSON.stringify(r.data)).toContain('cannot take the device key sealed')
    expect(urls).toEqual(['http://peer:23000/api/agents/import/seal-key'])
    expect(fs.readFileSync(amp('keys', 'private.pem'), 'utf8')).toBe(keys.privateKey)
    expect(getAgent(ID)).not.toBeNull()
  })

  it('refuses to move an agent with a running session: hibernate first', async () => {
    const f = stubTarget(true)
    liveSessions.add('acme-bot')
    const r = await transferAgent(ID, { targetHostId: 'peer', mode: 'move' } as any)
    expect(r.status).toBe(409)
    expect((r.data as any).message).toContain('Hibernate it first')
    expect(f).not.toHaveBeenCalled()
    expect(getAgent(ID)).not.toBeNull()
    // a clone leaves the agent here, so it may run
    expect((await transferAgent(ID, { targetHostId: 'peer', mode: 'clone', newAlias: 'acme-bot-2' } as any)).status).toBe(200)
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
