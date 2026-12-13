/** A move carries the agent's whole folder (task board, speaking/, memory-recalls), not a fixed list, and keeps the source aside. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'

const { home } = vi.hoisted(() => {
  // the services read os.homedir() when they load
  const home = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'agent-folder-travels-'))
  process.env.HOME = home
  return { home: home as string }
})

import { getSelfHostId } from '@/lib/hosts-config'
import { exportAgentZip, importAgent, removeExport, moveAgentFolderAside } from '@/services/agents-transfer-service'

const agents = path.join(home, '.aimaestro', 'agents')
const ID = '22222222-2222-4222-8222-222222222222'
const dir = (id: string, ...p: string[]) => path.join(agents, id, ...p)
const agent = () => ({ id: ID, hostId: getSelfHostId(), name: 'acme-bot', alias: 'acme-bot', program: 'claude', tools: {}, sessions: [], status: 'offline', deployment: { type: 'local' }, createdAt: '2026-01-01T00:00:00.000Z', lastActive: '2026-01-01T00:00:00.000Z' })

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
function host(withAgent: boolean) {
  fs.rmSync(agents, { recursive: true, force: true })
  write(path.join(agents, 'registry.json'), JSON.stringify(withAgent ? [agent()] : []))
}
const TASKS = JSON.stringify([{ id: 't1', subject: 'ship it', assigneeAgentId: ID }])
const CARRIED: Record<string, string> = {
  'tasks.json': TASKS,
  'tasks-team-1.json': '[]',
  'speaking/log.jsonl': '{"said":"hello"}\n',
  'memory-recalls.jsonl': '{"q":"x"}\n',
  'memory-recalls.offset': '12',
  'brain/cortex-inbox.jsonl': '{}\n',
}
const LEFT = ['keys/private.pem', 'registrations/acme.json', 'agent-token', 'claude-credentials.json', 'status.json', 'agent.db-wal', 'tasks.json.lock']

async function exported(): Promise<Buffer> {
  const r = await exportAgentZip(ID)
  expect(r.status).toBe(200)
  const { filePath } = r.data as { filePath: string }
  const zip = fs.readFileSync(filePath)
  removeExport(filePath)
  return zip
}
const imported = async (zip: Buffer, options = {}) => (await importAgent(zip, options)).data as { success: boolean; agent: { id: string } }

describe('the agent folder travels', () => {
  beforeEach(() => {
    host(true)
    for (const [rel, text] of Object.entries(CARRIED)) write(dir(ID, rel), text)
    for (const rel of LEFT) write(dir(ID, rel), 'secret or host state')
    write(path.join(home, 'outside.txt'), 'outside')
    fs.symlinkSync(path.join(home, 'outside.txt'), dir(ID, 'link.txt'))
  })

  it('export then import carries the task board, speaking/ and memory-recalls, not secrets, host state or symlinks', async () => {
    const zip = await exported()
    host(false)
    const r = await imported(zip)
    expect(r.success).toBe(true)
    expect(r.agent.id).toBe(ID)
    for (const [rel, text] of Object.entries(CARRIED)) expect(fs.readFileSync(dir(ID, rel), 'utf8')).toBe(text)
    for (const rel of [...LEFT, 'link.txt']) expect(fs.existsSync(dir(ID, rel))).toBe(false)
  })

  it('a copy under a new id keeps its own task board assigned to itself', async () => {
    const zip = await exported()
    const r = await imported(zip, { newId: true, overwrite: true })
    expect(r.agent.id).not.toBe(ID)
    expect(JSON.parse(fs.readFileSync(dir(r.agent.id, 'tasks.json'), 'utf8'))[0].assigneeAgentId).toBe(r.agent.id)
  })

  it('after a move the source folder goes to .transferred, not deleted', () => {
    const aside = moveAgentFolderAside(ID)!
    expect(fs.existsSync(dir(ID))).toBe(false)
    expect(path.dirname(aside)).toBe(path.join(agents, '.transferred'))
    expect(fs.statSync(path.dirname(aside)).mode & 0o777).toBe(0o700)
    expect(fs.readFileSync(path.join(aside, 'tasks.json'), 'utf8')).toBe(TASKS)
    expect(fs.readFileSync(path.join(aside, 'keys', 'private.pem'), 'utf8')).toBe('secret or host state')
  })
})
