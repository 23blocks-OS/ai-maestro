/**
 * Unread counts from the per-file cache match a full inbox listing, follow a message marked read, and come for every
 * agent of the host in one call (the sidebar asks once per host instead of once per agent).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

let home: string
let homeSpy: ReturnType<typeof vi.spyOn>
const A = '11111111-2222-4333-8444-555555555555'
const B = '66666666-7777-4888-9999-000000000000'

const inbox = (agent: string) => path.join(home, '.agent-messaging', 'agents', agent, 'messages', 'inbox', 'alice_local')
function write(agent: string, id: string, status?: string) {
  fs.mkdirSync(inbox(agent), { recursive: true })
  const body: any = { envelope: { id, from: 'alice@local', to: 'bob@local', subject: 'Deploy question', timestamp: new Date().toISOString() }, payload: { type: 'notification', message: 'hi' } }
  if (status) body.metadata = { status }
  fs.writeFileSync(path.join(inbox(agent), `${id}.json`), JSON.stringify(body))
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'unread-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
  fs.mkdirSync(path.join(home, '.aimaestro', 'agents'), { recursive: true })
  fs.writeFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'),
    JSON.stringify([{ id: A, name: 'alpha', owner: 'test' }, { id: B, name: 'beta', owner: 'test' }]))
  vi.resetModules()
})
afterEach(() => { homeSpy.mockRestore(); fs.rmSync(home, { recursive: true, force: true }) })

describe('unread counts', () => {
  it('match the listing, and follow a message marked read', async () => {
    write(A, 'msg_1_a'); write(A, 'msg_2_b', 'unread'); write(A, 'msg_3_c', 'read')
    const q = await import('@/lib/messageQueue')
    const listed = (await q.listInboxMessages(A, { status: 'unread' })).length
    expect(await q.getUnreadCount(A)).toBe(listed)
    expect(listed).toBe(2)
    expect(await q.markMessageAsRead(A, 'msg_1_a')).toBe(true)
    expect(await q.getUnreadCount(A)).toBe(1) // the cache saw the file change
  })

  it('come for every agent of the host in one call, and an agent may not ask for them', async () => {
    write(A, 'msg_1_a'); write(B, 'msg_4_d'); write(B, 'msg_5_e'); write(B, 'msg_6_f', 'read')
    const { getMessages } = await import('@/services/messages-service')
    const r = await getMessages({ action: 'unread-counts' })
    expect(r.data).toEqual({ counts: { [A]: 1, [B]: 2 } })
    const refused = await getMessages({ action: 'unread-counts' }, { kind: 'agent', agentId: A } as any)
    expect(refused.status).toBeGreaterThanOrEqual(400)
  })
})
