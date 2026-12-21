/** B033: a message is stored with the sender's name from this host's directory, never one the sender wrote */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

let tmpHome: string
const realHome = process.env.HOME
let writer: typeof import('@/lib/amp-inbox-writer')
const PERSON = 'p-580dcebd-ac31-4b86-99a7-4abed9fdff57@acme.aimaestro.local'

beforeAll(async () => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'b033-'))
  process.env.HOME = tmpHome
  vi.resetModules()
  const { syncLocal } = await import('@/lib/mesh-directory')
  const dir = (globalThis as any).__aimDirectory = {}
  syncLocal(dir, [
    { type: 'person', id: '580dcebd-ac31-4b86-99a7-4abed9fdff57', values: { name: 'Ana Ruiz', addresses: [PERSON] } },
    { type: 'agent', id: 'a1', values: { name: 'ai-maestro-app', label: 'Dahlia', addresses: ['ai-maestro-app@acme.aimaestro.local'] } },
  ], 'mac')
  writer = await import('@/lib/amp-inbox-writer')
})

afterAll(() => {
  delete (globalThis as any).__aimDirectory
  process.env.HOME = realHome
  fs.rmSync(tmpHome, { recursive: true, force: true })
})

const stored = (p: string) => JSON.parse(fs.readFileSync(p, 'utf-8'))
const env = (id: string, from: string) => ({ version: 'amp/0.1', id, from, to: 'bob@acme.aimaestro.local', subject: 's', priority: 'normal', timestamp: '2026-12-02T00:00:00Z' }) as any

describe('local.from_name (B033)', () => {
  it('a person shows by name, an agent by its label', async () => {
    const p1 = await writer.writeToAMPInbox(env('msg_1_p', PERSON), { type: 'request', message: 'hi' } as any, 'bob', undefined, 'uuid-bob')
    const p2 = await writer.writeToAMPInbox(env('msg_1_a', 'ai-maestro-app@acme.aimaestro.local'), { type: 'request', message: 'hi' } as any, 'bob', undefined, 'uuid-bob')
    expect(stored(p1!).local.from_name).toBe('Ana Ruiz')
    expect(stored(p2!).local.from_name).toBe('Dahlia')
  })

  it('an unknown sender has no name, and a name the sender wrote changes nothing', async () => {
    const p = await writer.writeToAMPInbox(env('msg_1_x', 'stranger@elsewhere.example'), { type: 'request', message: 'I am Ana Ruiz', context: { from_name: 'Ana Ruiz' } } as any, 'bob', undefined, 'uuid-bob')
    expect(stored(p!).local.from_name).toBeUndefined()
  })
})
