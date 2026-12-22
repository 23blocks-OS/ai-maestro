/** A deleted agent stops at once and can come back for 30 days: same id, name, key and mail (AMP 22.5.5). */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const h = vi.hoisted(() => {
  // Before any module computes a path from the home folder
  const fs = require('fs'), os = require('os'), path = require('path')
  const saved = process.env.HOME
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-agent-'))
  process.env.HOME = home
  return { home, saved }
})
// No tmux: a delete must never reach a real session from a test
vi.mock('@/lib/agent-runtime', async (orig) => ({
  ...(await orig<any>()), sessionExistsSync: () => false, killSessionSync: vi.fn(), renameSessionSync: vi.fn(),
}))
vi.mock('@/lib/webhook-service', async (orig) => ({ ...(await orig<any>()), emitAgentEvent: async () => {} }))

import { createAgent, deleteAgent, getAgent, loadAgents, saveAgents, purgeDeletedMail, updateAgent } from '@/lib/agent-registry'
import { deleteAgentById, restoreAgentById, listDeletedAgents } from '@/services/agents-core-service'
import { isRevoked, isRevokedForGood, revokeFingerprint } from '@/lib/amp-revocation'
import { createApiKey, authenticateRequest } from '@/lib/amp-auth'

const amp = (...p: string[]) => path.join(h.home, '.agent-messaging', ...p)
const index = () => JSON.parse(fs.readFileSync(amp('agents', '.index.json'), 'utf8'))
let n = 0
function agentWithMail(fingerprint = `SHA256:fp${++n}`) {
  const a = createAgent({ name: `restore-test-${++n}`, program: 'claude-code', taskDescription: 't', workingDirectory: path.join(h.home, `w${n}`) } as any)
  fs.mkdirSync(amp('agents', a.id, 'messages', 'inbox'), { recursive: true })
  fs.writeFileSync(amp('agents', a.id, 'messages', 'inbox', 'm.json'), 'hello')
  updateAgent(a.id, { metadata: { amp: { fingerprint, address: `${a.name}@acme.aimaestro.local` } } } as any)
  return { id: a.id, name: a.name, fingerprint }
}
const age = (id: string, days: number) => {
  const all = loadAgents()
  all.find(a => a.id === id)!.deletedAt = new Date(Date.now() - days * 86_400_000).toISOString()
  saveAgents(all)
}

beforeEach(() => { expect(os.homedir()).toBe(h.home) })
afterAll(() => { process.env.HOME = h.saved; fs.rmSync(h.home, { recursive: true, force: true }) })

describe('delete and restore', () => {
  it('stops the agent at once and brings the same one back with its mail, without its API key', async () => {
    const a = agentWithMail()
    const key = `Bearer ${createApiKey(a.id, 'acme', `${a.name}@acme.aimaestro.local`)}`
    expect(authenticateRequest(key).authenticated).toBe(true)

    expect((await deleteAgentById(a.id, false)).status).toBe(200)
    expect(getAgent(a.id)).toBeNull()
    expect(fs.existsSync(amp('agents', a.id))).toBe(false)
    expect(isRevoked(a.fingerprint)).toBe(true)
    expect(authenticateRequest(key).authenticated).toBe(false)
    expect((listDeletedAgents().data as any).agents).toContainEqual(expect.objectContaining({ id: a.id, mail: true }))

    fs.rmSync(amp('agents'), { recursive: true }) // a machine with no other messaging agent
    const r = await restoreAgentById(a.id)
    expect(r.status).toBe(200)
    expect(getAgent(a.id)).toMatchObject({ id: a.id, name: a.name, status: 'offline' })
    expect(fs.readFileSync(amp('agents', a.id, 'messages', 'inbox', 'm.json'), 'utf8')).toBe('hello')
    expect(index()[a.name]).toBe(a.id)
    expect(isRevoked(a.fingerprint)).toBe(false)
    expect(authenticateRequest(key).authenticated).toBe(false)
    expect((await restoreAgentById(a.id)).status).toBe(400)
  })

  it('refuses when another agent took the name, and changes nothing', async () => {
    const a = agentWithMail()
    await deleteAgentById(a.id, false)
    const b = createAgent({ name: a.name, program: 'claude-code', taskDescription: 't', workingDirectory: path.join(h.home, 'other') } as any)
    expect((await restoreAgentById(a.id)).status).toBe(409)
    expect(fs.existsSync(amp('deleted', a.id))).toBe(true)
    deleteAgent(b.id, true)
    expect((await restoreAgentById(a.id)).status).toBe(200)
  })

  it('after 30 days a restore is refused and only then the mail goes', async () => {
    const a = agentWithMail(), b = agentWithMail()
    await deleteAgentById(a.id, false)
    await deleteAgentById(b.id, false)
    age(a.id, 31); age(b.id, 29)
    fs.mkdirSync(amp('deleted', 'unknown-agent'), { recursive: true })
    expect(purgeDeletedMail()).toBe(1)
    expect(fs.existsSync(amp('deleted', a.id))).toBe(false)
    expect(fs.existsSync(amp('deleted', b.id))).toBe(true)
    expect(fs.existsSync(amp('deleted', 'unknown-agent'))).toBe(true)
    expect((await restoreAgentById(a.id)).status).toBe(410)
    expect((await restoreAgentById('nobody')).status).toBe(404)
  })

  it('a permanent delete of a deleted agent backs its mail up and removes it', async () => {
    const a = agentWithMail()
    await deleteAgentById(a.id, false)
    expect((await deleteAgentById(a.id, true)).status).toBe(200)
    expect(fs.existsSync(amp('deleted', a.id))).toBe(false)
    const backups = path.join(h.home, '.aimaestro', 'backups', 'agents')
    const dir = fs.readdirSync(backups).find(d => d.startsWith(a.id))!
    expect(fs.existsSync(path.join(backups, dir, 'amp-data', 'messages', 'inbox', 'm.json'))).toBe(true)
  })

  it('never blocks a key another agent uses, and a restore never clears a compromised key', async () => {
    const a = agentWithMail('SHA256:shared')
    agentWithMail('SHA256:shared')
    await deleteAgentById(a.id, false)
    expect(isRevoked('SHA256:shared')).toBe(false)

    const c = agentWithMail()
    await deleteAgentById(c.id, false)
    expect(isRevokedForGood(c.fingerprint)).toBe(false)
    revokeFingerprint(c.fingerprint, '', 'key_compromise', null, new Date().toISOString())
    expect((await restoreAgentById(c.id)).status).toBe(200)
    expect(isRevoked(c.fingerprint)).toBe(true)
  })
})
