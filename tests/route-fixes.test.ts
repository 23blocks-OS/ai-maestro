/** Wrong answers of the REST routes, on the headless router and the Next routes (HOME is a temp dir). */
import { it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import fs from 'fs'
import path from 'path'
import { PassThrough } from 'stream'

const home = vi.hoisted(() => {
  const h = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'route-fixes-'))
  process.env.HOME = h
  return h as string
})
const { osMock, hostsMock, chat, route } = vi.hoisted(() => ({
  osMock: async (o: any) => { const r = await o(); const homedir = () => process.env.HOME; return { ...r, homedir, default: { ...r, homedir } } },
  hostsMock: async (o: any) => {
    const self = { id: 'h', name: 'h', url: 'http://localhost:1' }
    return { ...(await o()), getSelfHostId: () => 'h', getSelfHost: () => self, isSelf: (i: string) => i === 'h', getOrganization: () => 'acme', getHosts: () => [{ id: 'far', name: 'far', url: 'https://far.acme.example', token: 'tok' }], getPeerHosts: () => [] }
  },
  chat: vi.fn(async () => ({ data: { success: true }, status: 200 })),
  route: vi.fn(),
}))
vi.mock('os', osMock)
vi.mock('node:os', osMock)
vi.mock('@/lib/hosts-config', hostsMock)
vi.mock('@/lib/hosts-config-server.mjs', hostsMock)
vi.mock('@/services/agents-chat-service', async (o: any) => ({ ...(await o()), sendChatMessage: chat }))
vi.mock('@/services/amp-service', async (o: any) => ({ ...(await o()), routeMessage: route }))
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { NextRequest } from 'next/server'
import { createHeadlessRouter } from '@/services/headless-router'
import { sendAsPerson, getPersonMessage } from '@/services/person-messages-service'
import { createInScope, updateInScope } from '@/services/agent-tasks-service'
import { createAgent, getAgent, updateAgent } from '@/lib/agent-registry'
import { createPerson } from '@/lib/people-registry'
import { createTeam } from '@/lib/team-registry'
import { agentScope, loadTasks } from '@/lib/task-registry'
import { POST as nextFiles } from '@/app/api/agents/[id]/files/route'
import { DELETE as nextDeleteMeta } from '@/app/api/agents/[id]/metadata/route'
import { GET as nextSchedule, PATCH as nextPatchSchedule, DELETE as nextDeleteSchedule } from '@/app/api/agents/[id]/schedules/[scheduleId]/route'

async function headless(method: string, url: string, body?: unknown, raw?: Response) {
  const req: any = new PassThrough()
  Object.assign(req, { method, url, headers: { 'content-type': raw?.headers.get('content-type') ?? 'application/json' } })
  const res: any = { out: '', writeHead(c: number) { this.status = c; this.headersSent = true }, end(c?: any) { this.out += c ?? '' } }
  const done = createHeadlessRouter().handle(req, res)
  req.end(raw ? Buffer.from(await raw.arrayBuffer()) : body === undefined ? '' : JSON.stringify(body))
  await done
  return { status: res.status as number, body: JSON.parse(res.out) }
}
const form = (files: [string, string][]) => {
  const f = new FormData()
  for (const [name, text] of files) f.append('files', new File([text], name, { type: 'text/plain' }))
  return f
}
const params = <T,>(p: T) => ({ params: Promise.resolve(p) })

let alice: any, bob: any
beforeAll(async () => {
  expect((await import('os')).homedir()).toBe(home)
  alice = createAgent({ name: 'alice', program: 'claude', taskDescription: 'x', workingDirectory: path.join(home, 'a') } as any)
  bob = createAgent({ name: 'bob', program: 'claude', taskDescription: 'x', workingDirectory: path.join(home, 'b') } as any)
})
beforeEach(() => { chat.mockClear(); fetchMock.mockReset().mockRejectedValue(new Error('no network in tests')) })
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(home, { recursive: true, force: true }) })

// ── Files ────────────────────────────────────────────────────────────────

const uploads = {
  headless: (id: string, f: FormData) => headless('POST', `/api/agents/${id}/files`, undefined, new Response(f)),
  next: async (id: string, f: FormData) => {
    const r = await nextFiles(new NextRequest('http://localhost/x', { method: 'POST', body: f }), params({ id }))
    return { status: r.status, body: await r.json() }
  },
}
it.each(Object.entries(uploads))('POST files saves every file and tells the agent (%s)', async (_n, upload) => {
  const r = await upload(alice.id, form([['a b.txt', 'one\r\n--two'], ['c.txt', 'trés']]))
  expect(r.status).toBe(200)
  expect(r.body.announced).toBe(true)
  expect(r.body.files.map((f: any) => fs.readFileSync(f.path, 'utf8'))).toEqual(['one\r\n--two', 'trés'])
  expect(chat).toHaveBeenCalledOnce()
})
it.each(Object.entries(uploads))('POST files refuses what it cannot take (%s)', async (_n, upload) => {
  expect((await upload(alice.id, form([]))).status).not.toBe(200)
  const none = new FormData(); none.append('files', 'text, not a file')
  expect((await upload(alice.id, none)).status).toBe(400)
  expect((await upload(alice.id, form(Array.from({ length: 11 }, (_, i) => [`${i}.txt`, 'x'])))).status).toBe(400)
  expect((await upload(alice.id, form([['big.txt', 'x'.repeat(25 * 1024 * 1024 + 1)]]))).status).toBe(400)
  expect((await upload('nobody', form([['a.txt', 'x']]))).status).toBe(404)
  expect(chat).not.toHaveBeenCalled()
})
it('a file for an agent on another host goes there, with that host\'s access token', async () => {
  const far = createAgent({ name: 'farther', program: 'claude', taskDescription: 'x', workingDirectory: path.join(home, 'f') } as any)
  updateAgent(far.id, { hostId: 'far', hostUrl: 'https://far.acme.example' } as any)
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }))
  expect((await uploads.headless(far.id, form([['a.txt', 'x']]))).status).toBe(200)
  const [url, init] = fetchMock.mock.calls[0]
  expect(url).toBe(`https://far.acme.example/api/agents/${far.id}/files`)
  expect(init.headers).toEqual({ Authorization: 'Bearer tok' })
  expect(await init.body.get('files').text()).toBe('x')
})

// ── A person's message held for approval ─────────────────────────────────

it('a person\'s held message is answered 202 and stored as held; a sent one is not', async () => {
  const person = createPerson({ displayName: 'Ana' } as any) as any
  const body = { to: 'bob@acme.aimaestro.local', subject: 's', payload: { type: 'request', message: 'm' }, key_id: 'k', signature: 'x' }
  const quarantine = { quarantine_id: 'qtn_1_abcdef', reason: 'policy' }
  route.mockResolvedValueOnce({ status: 202, data: { id: 'msg_held', status: 'quarantined', message: 'a rule', quarantine } })
  const held = await sendAsPerson(person.id, body)
  expect(held.status).toBe(202)
  // The apps read `message`, as for a sent one
  expect((held.data as any).message).toMatchObject({ id: 'msg_held', box: 'sent', payload: { message: 'm' }, quarantine })
  expect((getPersonMessage(person.id, 'msg_held').data as any).message.quarantine).toEqual(quarantine)

  route.mockResolvedValueOnce({ status: 200, data: { id: 'msg_sent', status: 'delivered' } })
  const sent = await sendAsPerson(person.id, body)
  expect(sent.status).toBe(200)
  expect((sent.data as any).message).not.toHaveProperty('quarantine')
})

// ── Unknown agent, no addresses ──────────────────────────────────────────

it('one message of an unknown agent is a 404', async () => {
  for (const [method, body] of [['GET'], ['PATCH', { action: 'read' }], ['PATCH', { action: 'archive' }], ['DELETE']] as [string, unknown?][]) {
    const r = await headless(method, '/api/agents/nobody/messages/msg_1', body)
    expect([method, r.status, r.body.error]).toEqual([method, 404, 'not_found'])
  }
})

it('an address of an agent that has none is a 404', async () => {
  for (const kind of ['amp', 'email']) {
    for (const [method, body] of [['GET'], ['PATCH', { displayName: 'x' }], ['DELETE']] as [string, unknown?][]) {
      // AMP addresses are read-only (B061 rule 6): a change answers 410
      const want = kind === 'amp' && method !== 'GET' ? 410 : 404
      expect([kind, method, (await headless(method, `/api/agents/${alice.id}/${kind}/addresses/x@acme.example`, body)).status]).toEqual([kind, method, want])
    }
  }
})

// ── Metadata ─────────────────────────────────────────────────────────────

it('DELETE metadata clears everything but the AMP record', async () => {
  const next = () => nextDeleteMeta(new NextRequest('http://localhost/x', { method: 'DELETE' }), params({ id: alice.id }))
  for (const del of [next, () => headless('DELETE', `/api/agents/${alice.id}/metadata`)]) {
    updateAgent(alice.id, { metadata: { amp: { address: 'alice@acme.example' }, note: 'x', more: { a: 1 } } } as any)
    expect((await del()).status).toBe(200)
    expect(getAgent(alice.id)!.metadata).toEqual({ amp: { address: 'alice@acme.example' } })
  }
  updateAgent(bob.id, { metadata: { note: 'x' } } as any)
  expect((await headless('DELETE', `/api/agents/${bob.id}/metadata`)).status).toBe(200)
  expect(getAgent(bob.id)!.metadata).toEqual({})
  expect((await headless('DELETE', '/api/agents/nobody/metadata')).status).toBe(404)
})

// ── Schedules ────────────────────────────────────────────────────────────

it('a schedule answers only under its own agent', async () => {
  const made = await headless('POST', `/api/agents/${alice.id}/schedules`, { name: 'n', cronExpression: '0 9 * * *', prompt: 'p' })
  expect(made.status).toBe(201)
  const sid = made.body.schedule.id
  const req = (method: string) => new Request('http://localhost/x', { method, ...(method === 'PATCH' ? { body: '{"name":"z"}' } : {}) })
  const p = (id: string) => params({ id, scheduleId: sid })
  for (const [own, code] of [[bob.id, 404], [alice.id, 200]] as [string, number][]) {
    const url = `/api/agents/${own}/schedules/${sid}`
    expect((await headless('GET', url)).status).toBe(code)
    expect((await headless('GET', `${url}?executions=true`)).status).toBe(code)
    expect((await headless('PATCH', url, { name: 'n2' })).status).toBe(code)
    expect((await nextSchedule(req('GET'), p(own))).status).toBe(code)
    expect((await nextPatchSchedule(req('PATCH'), p(own))).status).toBe(code)
    if (code === 404) {
      expect((await headless('DELETE', url)).status).toBe(404)
      expect((await nextDeleteSchedule(req('DELETE'), p(own))).status).toBe(404)
    }
  }
  expect((await headless('DELETE', `/api/agents/${alice.id}/schedules/${sid}`)).status).toBe(200)
})

// ── Teams and cards ──────────────────────────────────────────────────────

it('a team takes only a list of agent ids', async () => {
  const team = createTeam({ name: 't', agentIds: ['a'] })
  for (const agentIds of ['a', [1], null, { 0: 'a' }]) {
    expect((await headless('PUT', `/api/teams/${team.id}`, { agentIds })).status).toBe(400)
    if (agentIds) expect((await headless('POST', '/api/teams', { name: 'x', agentIds })).status).toBe(400)
  }
  expect((await headless('PUT', `/api/teams/${team.id}`, { name: 'u' })).body.team).toMatchObject({ name: 'u', agentIds: ['a'] })
  expect((await headless('PUT', `/api/teams/${team.id}`, { agentIds: ['b', 'c'] })).body.team.agentIds).toEqual(['b', 'c'])
})

it('a new team card takes status, urgent, important and org', async () => {
  const team = createTeam({ name: 't2', agentIds: [] })
  const url = `/api/teams/${team.id}/tasks`
  const full = await headless('POST', url, { subject: 's', status: 'waiting', waitingOn: 'operator', urgent: true, important: false, org: 'Acme' })
  expect(full.status).toBe(201)
  const want = { status: 'waiting', waitingOn: 'operator', urgent: true, important: false, org: 'acme' }
  expect(full.body.task).toMatchObject(want)
  expect(loadTasks(team.id)).toEqual([expect.objectContaining(want)])
  const plain = await headless('POST', url, { subject: 's' })
  expect(plain.body.task).toMatchObject({ status: 'pending' })
  expect(plain.body.task).not.toHaveProperty('urgent')
  for (const bad of [{ status: 'nope' }, { status: 'waiting' }, { urgent: 'yes' }, { org: 'a b' }]) {
    expect([bad, (await headless('POST', url, { subject: 's', ...bad })).status]).toEqual([bad, 400])
  }
  expect(loadTasks(team.id)).toHaveLength(2)
  expect((await headless('PUT', `${url}/${plain.body.task.id}`, { org: 'labs' })).body.task.org).toBe('labs')
  expect((await headless('PUT', `${url}/${plain.body.task.id}`, { subject: 7 })).status).toBe(400)
})

it('a card update refuses a subject that is not text', () => {
  const scope = agentScope(alice.id)
  const { task } = createInScope(scope, { subject: 's' }).data as any
  for (const subject of [7, null, {}, '  '] as any[]) expect(updateInScope(scope, task.id, { subject }).status).toBe(400)
  expect((updateInScope(scope, task.id, { subject: 'new' }).data as any).task.subject).toBe('new')
  expect(updateInScope(scope, task.id, { status: 'review' }).status).toBe(200)
})
