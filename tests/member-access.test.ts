/** What a person the verifier module let in may do (docs/design/agent-creation-and-member-access.md) */
import { describe, it, expect } from 'vitest'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { memberRefusal, memberSocketRefusal, memberMayType, closeKeys } from '@/lib/member-access.mjs'
import { accessKind, recordAccess } from '@/lib/access-log.mjs'

const isRemote = (a: string) => a === 'far'
const may = (method: string, url: string) => memberRefusal({ method, url }, isRemote) === null

describe('memberRefusal', () => {
  it.each([
    ['POST', '/api/agents'], ['POST', '/api/sessions/create'], ['POST', '/api/agents/docker/create'], ['POST', '/api/agents/cloud/create'],
    ['POST', '/api/agents/import'], ['POST', '/api/agents/register'], ['POST', '/api/help/agent'], ['POST', '/api/sessions/restore'],
    ['POST', '/api/sessions/far/command'], ['PATCH', '/api/agents/far/session'], ['POST', '/api/agents/far/playback'], ['PATCH', '/api/agents/far'],
    ['DELETE', '/api/agents/far'], ['PUT', '/api/agents/far/mcp'], ['POST', '/api/agents/far/skills/install'], ['POST', '/api/agents/far/transfer'],
    ['POST', '/api/agents/near/chat'], ['POST', '/api/agents/near/wake'], ['POST', '/api/agents/near/schedules'], ['POST', '/api/agents/near/task-instruction'],
    ['POST', '/api/meetings/m1/broadcast'], ['POST', '/api/schedules/s1/trigger'], ['POST', '/api/hosts'], ['POST', '/api/modules'],
    ['POST', '/api/tools/install'], ['POST', '/api/plugin-builder/build'], ['POST', '/api/conversations/parse'], ['POST', '/api/anything-new'],
    ['GET', '/api/hosts/connect-info'], ['GET', '/api/agents/far/credential'], ['GET', '/api/agents/far/export'], ['GET', '/api/browse?path=/'],
    ['GET', '/api/conversations/x/messages'], ['GET', '/api/peer/other/api/agents'], ['GET', '/api/peer/other/api/hosts/connect-info'], ['POST', '/api/peer/other/api/sessions/create'],
    ['GET', '/api/agents/near/chat'], ['GET', '/api/agents/near/memory/recall'], ['GET', '/api/tools/readiness'], ['GET', '/api/hosts/health'], ['GET', '/api/email'], ['GET', '/api/anything-new'], ['GET', '/api/debug/pty'],
    ['POST', '/api/v1/quarantine/q1/approve'], ['GET', '/api/meetings/inject-queue'], ['GET', '/api/Meetings/Inject-Queue'],
    // other spellings of a closed path
    ['GET', '/api/hosts/connect-info/'], ['GET', '/api//hosts/connect-info'], ['GET', '/API/hosts/Connect-Info'], ['GET', '/api/hosts/%63onnect-info'],
    ['GET', '/x/../api/hosts/connect-info'], ['GET', '/api/hosts%2fconnect-info'], ['GET', '/%2561pi/browse'], ['GET', '/api/%zz'], ['PATCH', '/api/agents/near%2Ftasks'],
    ['POST', '/api/agents/far/chat/../../../sessions/create'], ['POST', '/api/projects/../agents'], ['POST', '/api/projects/..%2f..%2fagents'],
  ])('refuses %s %s', (method, url) => expect(may(method, url)).toBe(false))

  it.each([
    ['GET', '/'], ['GET', '/api/agents'], ['GET', '/api/agents/near'], ['GET', '/api/tasks'], ['GET', '/api/agents/far/chat'], ['GET', '/api/agents/near/board'], ['GET', '/api/hosts'], ['GET', '/api/organization'], ['GET', '/api/sessions/activity'], ['GET', '/_next/static/x.js'], ['POST', '/module/gate'],
    ['POST', '/api/agents/near/tasks'], ['PATCH', '/api/agents/near/tasks/t1'], ['POST', '/api/projects'], ['POST', '/api/agents/near/messages'],
    ['POST', '/api/agents/far/chat'], ['POST', '/api/agents/far/wake'], ['DELETE', '/api/agents/far/schedules/s1'], ['POST', '/api/agents/far/secret-requests/r1'],
    ['POST', '/api/v1/quarantine/q1/reject'], ['GET', '/api/meetings/m1'],
  ])('allows %s %s', (method, url) => expect(may(method, url)).toBe(true))
})

describe('sockets', () => {
  const ws = (p: string, q = {}) => memberSocketRefusal(p, q, isRemote) === null
  it('opens a terminal only for an agent on its own machine', () => {
    expect(ws('/status')).toBe(true)
    expect(ws('/term', { name: 'far' })).toBe(true)
    expect(ws('/term', { name: 'near' })).toBe(false)
    expect(ws('/term', { name: ['far', 'near'] })).toBe(false)
    expect(ws('/term', { name: 'far', host: 'other' })).toBe(false)
    expect(ws('/term', { name: 'far', socket: '/tmp/x' })).toBe(false)
    expect(ws('/stream-chat', { name: 'far' })).toBe(false)
    expect(ws('/mesh')).toBe(false)
    expect(ws('/companion-ws', { agent: 'near' })).toBe(false)
  })
  it('drops keys, keeps chat and size', () => {
    for (const t of ['ls\r', '\x03', '{"type":"input","data":"ls"}', '{"type":"set-logging"}', '7', 'null', '{']) expect(memberMayType(t), t).toBe(false)
    for (const t of ['{"type":"ping"}', '{"type":"resize","cols":80,"rows":24}', '{"type":"chat:send","message":"hi"}']) expect(memberMayType(t), t).toBe(true)
    const sock = new EventEmitter(), got: string[] = []
    closeKeys(sock)
    sock.on('message', (d) => got.push(String(d)))
    sock.emit('message', Buffer.from('rm -rf /\r'))
    sock.emit('message', Buffer.from('{"type":"ping"}'))
    expect(got).toEqual(['{"type":"ping"}'])
  })
})

describe('access log', () => {
  it('knows creations, commands and ways in', () => {
    expect(accessKind('POST', '/api/agents')).toBe('create')
    expect(accessKind('GET', '/api/agents')).toBeNull()
    expect(accessKind('POST', '/api/sessions/create')).toBe('create')
    expect(accessKind('POST', '/api/sessions/x/command?a=1')).toBe('command')
    expect(accessKind('POST', '/api/peer/other/api/sessions/create')).toBe('create')
    expect(accessKind('PATCH', '/api/agents/x/session')).toBe('command')
    expect(accessKind('GET', '/api/hosts/connect-info')).toBe('way-in')
  })
  it('writes the caller and the address, never the query or the token; the computer\'s own commands go apart', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-log-'))
    const before = process.env.AIMAESTRO_HOME
    process.env.AIMAESTRO_HOME = home
    try {
      const req = { method: 'POST', url: '/api/sessions/x/command?token=sekret', headers: { authorization: 'Bearer sekret', 'x-forwarded-for': '203.0.113.9' }, socket: { remoteAddress: '10.0.0.4' } }
      recordAccess(req, { kind: 'command', why: 'verifier', subject: 'member-7', role: 'member', status: 403, refused: 'no' })
      recordAccess(req, { kind: 'command', why: 'loopback', status: 200 })
      const file = path.join(home, 'logs', 'access.jsonl')
      const text = fs.readFileSync(file, 'utf8')
      expect(text.trim().split('\n')).toHaveLength(1)
      expect(JSON.parse(text)).toMatchObject({ kind: 'command', path: '/api/sessions/x/command', why: 'verifier', subject: 'member-7', address: '10.0.0.4', forwardedFor: '203.0.113.9', status: 403 })
      expect(text).not.toContain('sekret')
      if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(fs.existsSync(path.join(home, 'logs', 'access-local.jsonl'))).toBe(true)
    } finally {
      if (before === undefined) delete process.env.AIMAESTRO_HOME; else process.env.AIMAESTRO_HOME = before
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
