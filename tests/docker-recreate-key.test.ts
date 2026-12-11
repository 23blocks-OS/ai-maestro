/** B061: a recreated Docker agent keeps its key pair, so its address, key and DID stay the same */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const register = vi.hoisted(() => vi.fn(async (b: any) => ({ status: 201, data: { address: `${b.name}@acme.aimaestro.local`, agent_id: b.agent_id, api_key: 'k', tenant: 'acme', provider: { name: 'aimaestro.local', endpoint: 'http://x', route_url: 'http://x/route' } } })))
vi.mock('@/services/amp-service', () => ({ registerAgent: register }))
vi.mock('@/lib/hosts-config', () => ({ getOrganization: () => 'acme', getHosts: () => [], isSelfHost: () => true }))

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'recreate-key-'))
let docker: typeof import('@/services/agents-docker-service')
let keys: typeof import('@/lib/amp-keys')
beforeAll(async () => {
  vi.stubEnv('HOME', home)
  expect(os.homedir()).toBe(home) // never the real keys
  keys = await import('@/lib/amp-keys')
  docker = await import('@/services/agents-docker-service')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(home, { recursive: true, force: true }) })

const sentKey = () => (register.mock.calls.at(-1) as any[])[0].public_key
const keptPrivate = (id: string) => fs.readFileSync(path.join(home, '.agent-messaging', 'agents', id, 'keys', 'private.pem'), 'utf8')

describe('bootstrapAmpIdentity', () => {
  it("a recreate registers and writes the previous agent's key pair", async () => {
    const old = await keys.generateKeyPair()
    keys.saveKeyPair('old-id', old)
    await docker.bootstrapAmpIdentity('new-id', 'bob', home, 'old-id')
    expect(sentKey()).toBe(old.publicPem)
    expect(keptPrivate('new-id')).toBe(old.privatePem)
    expect(keys.loadKeyPair('new-id')?.fingerprint).toBe(old.fingerprint)
  })

  it('a new agent, or a predecessor whose keys are gone, gets a new key pair', async () => {
    await docker.bootstrapAmpIdentity('fresh-id', 'carol', home)
    const first = sentKey()
    await docker.bootstrapAmpIdentity('next-id', 'dan', home, 'no-such-id')
    expect(sentKey()).not.toBe(first)
    expect(keys.loadKeyPair('next-id')?.publicPem).toBe(sentKey())
  })
  it('the messaging copy of a key the agent rotated itself is kept for the recreate', async () => {
    const rotated = await keys.generateKeyPair()
    keys.saveKeyPair('rot-id', { ...rotated, privatePem: '' }) // after a rotation the server keeps only the public key
    const dir = path.join(home, '.agent-messaging', 'agents', 'rot-id', 'keys')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'private.pem'), rotated.privatePem)
    fs.writeFileSync(path.join(dir, 'public.pem'), rotated.publicPem)
    docker.keepMessagingKeyPair('rot-id', home)
    await docker.bootstrapAmpIdentity('rot-new', 'erin', home, 'rot-id')
    expect(sentKey()).toBe(rotated.publicPem)
  })
})
