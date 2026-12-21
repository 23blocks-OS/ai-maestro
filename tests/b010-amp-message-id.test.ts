/**
 * B010 item 1: a federated envelope id became a file name in the recipient's
 * inbox. `../../x` wrote JSON anywhere under the user's home. Ids are now plain
 * tokens, refused by the service (400 invalid_field) and by the writer itself.
 */
import crypto from 'node:crypto'
import { generateKeyPair } from '@/lib/amp-keys'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

let tmp: string
let outer: string
let writer: typeof import('@/lib/amp-inbox-writer')
let svc: typeof import('@/services/amp-service')

const HOSTILE = ['...', '.x', '.hidden', 'abc-DEF_123', 'urn:uuid:0f8fad5b', 'msg_1_' + 'a'.repeat(65), 'msg_x_abc', 'msg_1_a.b', 'x'.repeat(129), '..', '../../x', '../../../../x', '/etc/evil', 'a\u0000b', 'x'.repeat(200), '%2e%2e', '..\\..\\x', 'a\\b', '․․', '．．/x', '', 'a/b']

const env = (id: any): any => ({
  version: 'amp/0.1', id, from: 'a@x.aimaestro.local', to: 'b@x.aimaestro.local',
  subject: 's', priority: 'normal', timestamp: new Date().toISOString(),
})

function walk(d: string): string[] {
  if (!fs.existsSync(d)) return []
  return fs.readdirSync(d, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])
}

beforeAll(async () => {
  outer = fs.mkdtempSync(path.join(os.tmpdir(), 'b010-amp-'))
  tmp = path.join(outer, 'home')
  fs.mkdirSync(tmp)
  vi.stubEnv('HOME', tmp)
  expect(os.homedir()).toBe(tmp)
  vi.resetModules()
  writer = await import('@/lib/amp-inbox-writer')
  svc = await import('@/services/amp-service')
})
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(outer, { recursive: true, force: true })
})

describe('isSafeMessageId', () => {
  it('accepts real AMP ids', () => {
    for (const id of ['msg_1759708800_a1b2c3', 'msg_1_test', 'msg-1769011234934-9b3cldm', 'msg_1_' + 'a'.repeat(64)]) expect(writer.isSafeMessageId(id)).toBe(true)
  })
  it('rejects hostile ids', () => {
    for (const id of HOSTILE) expect(writer.isSafeMessageId(id)).toBe(false)
    expect(writer.isSafeMessageId(undefined)).toBe(false)
    expect(writer.isSafeMessageId(42)).toBe(false)
  })
})

describe('writers refuse unsafe ids', () => {
  it('writeToAMPInbox and writeToAMPSent write nothing for hostile ids', async () => {
    for (const id of HOSTILE) {
      expect(await writer.writeToAMPInbox(env(id), { type: 'notification', message: 'm' } as any, 'b', undefined, 'uuid-b')).toBeNull()
      expect(await writer.writeToAMPSent(env(id), { type: 'notification', message: 'm' } as any, 'a', 'uuid-a')).toBeNull()
    }
    expect(walk(outer)).toEqual([])
  })
  it('still writes a normal id inside the inbox', async () => {
    const p = await writer.writeToAMPInbox(env('msg_1_ok'), { type: 'notification', message: 'm' } as any, 'b', undefined, 'uuid-b')
    expect(p).toBeTruthy()
    expect(p!.startsWith(path.join(tmp, '.agent-messaging', 'agents', 'uuid-b', 'messages', 'inbox'))).toBe(true)
  })
})

describe('deliverFederated', () => {
  it('answers 400 invalid_field for a hostile id and writes nothing', async () => {
    const before = walk(outer).length
    for (const id of HOSTILE) {
      // A provider that has authenticated: the hostile id must still be refused before anything is written.
      const body = { envelope: env(id), payload: { type: 'notification', message: 'm' } as any }
      const rawBody = JSON.stringify(body)
      const ts = String(Math.floor(Date.now() / 1000))
      const provider = await generateKeyPair()
      const r = await svc.deliverFederated('peer.example', body, {
        rawBody, timestamp: ts,
        signature: crypto.sign(null, Buffer.from(`${ts}.${rawBody}`), provider.privatePem).toString('base64'),
        fetchDoc: async () => ({ public_key: provider.publicPem }),
      })
      expect(r.status).toBe(400)
      expect((r.data as any).error).toBe('invalid_field')
    }
    expect(walk(outer).length).toBe(before)
    expect(fs.existsSync(path.join(outer, 'x.json'))).toBe(false)
    expect(fs.existsSync(path.join(tmp, 'x.json'))).toBe(false)
  })
  it('AMP 04: refuses an in_reply_to or thread_id that breaks the id rule', async () => {
    for (const field of ['in_reply_to', 'thread_id']) {
      const body = { envelope: { ...env('msg_1_ok'), [field]: 'x'.repeat(129) }, payload: { type: 'notification', message: 'm' } as any }
      const rawBody = JSON.stringify(body)
      const ts = String(Math.floor(Date.now() / 1000))
      const provider = await generateKeyPair()
      const r = await svc.deliverFederated('peer.example', body as any, {
        rawBody, timestamp: ts,
        signature: crypto.sign(null, Buffer.from(`${ts}.${rawBody}`), provider.privatePem).toString('base64'),
        fetchDoc: async () => ({ public_key: provider.publicPem }),
      })
      expect(r.status).toBe(400)
      expect((r.data as any).field).toBe(`envelope.${field}`)
    }
  })
})
