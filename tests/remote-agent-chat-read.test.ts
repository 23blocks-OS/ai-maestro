/**
 * F160: the chat of a remote agent reads its machine. History from its transcript, the card from its hook state and
 * its pane, one poll while a chat is open, and no send while it is stopped (F158). A fake client: nothing leaves.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { remoteChatHistory, remoteChatHistoryPage, remoteChatSearch, sendRemoteChat, sendRemoteKey, startRemoteChatPoll, newestTranscript, NO_MENU_MESSAGE, CACHE_MAX, type RemoteChatTarget } from '@/lib/remote-agent-chat'
import { agentActivity, remoteStates } from '@/services/shared-state'
import type { RemoteAgentClient } from '@/lib/remote-agent-client'
import type { Agent } from '@/types/agent'

const ID = '00000000-0000-4000-8000-0000000000f1'
const agent = (over: Record<string, unknown> = {}) => ({
  id: ID, name: 'remote-bob', program: 'claude-code', workingDirectory: '/work/app',
  deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:9000', status: 'running', ...over } },
}) as unknown as Agent

const DIR = '.claude/projects/-work-app'
const user = (uuid: string, text: string) => JSON.stringify({ type: 'user', uuid, timestamp: '2026-12-11T10:00:00Z', message: { role: 'user', content: text } })
const said = (uuid: string, text: string) => JSON.stringify({ type: 'assistant', uuid, timestamp: '2026-12-11T10:00:01Z', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const MENU = ['Bash command', '  rm -rf build', 'Do you want to proceed?', '❯ 1. Yes', '  2. No, tell Claude what to do differently', '  esc to cancel'].join('\n')

const LOGIN = ["  Browser didn't open? Use the URL below to", '  sign in (c to copy)', '', 'https://claude.ai/oauth/authorize?z-EXAMPLE', 'abc', '', '  Paste code here if prompted', '  >', '', '  esc to cancel'].join('\n')

/** A fake agent server: a transcript that can grow, a hook state, a pane, and the features it names */
function fakeClient(opts: { features?: string[]; text?: string; hook?: Record<string, unknown>; pane?: string } = {}) {
  const s = { text: opts.text ?? `${user('u1', 'hello')}\n${said('a1', 'hi there')}\n`, hook: opts.hook ?? {}, pane: opts.pane ?? '', mtime: '2026-12-11T10:00:01Z' }
  const calls: string[] = []
  const client = {
    status: vi.fn(async () => { calls.push('status'); return { session: true, running: true, features: opts.features ?? ['chat-state', 'transcript-from'] } }),
    listTranscripts: vi.fn(async () => {
      calls.push('list')
      return [
        { path: `${DIR}/old.jsonl`, size: 3, mtime: '2026-12-01T00:00:00Z' },
        { path: `${DIR}/s1.jsonl`, size: Buffer.byteLength(s.text), mtime: s.mtime },
        { path: `${DIR}/s1/subagents/agent-x.jsonl`, size: 9, mtime: '2026-12-12T00:00:00Z' },
        { path: '.claude/projects/-other/z.jsonl', size: 9, mtime: '2026-12-12T00:00:00Z' },
      ]
    }),
    readTranscript: vi.fn(async () => { calls.push('read'); return s.text }),
    readTranscriptFrom: vi.fn(async (_p: string, from: number) => {
      calls.push(`from:${from}`)
      const all = Buffer.from(s.text)
      return { bytes: all.subarray(Math.min(from, all.length)), size: all.length }
    }),
    chatState: vi.fn(async () => { calls.push('chat-state'); return s.hook }),
    capture: vi.fn(async () => { calls.push('capture'); return s.pane }),
    input: vi.fn(async () => ({ ok: true })),
  }
  return { s, calls, client: client as unknown as RemoteAgentClient & typeof client }
}

afterEach(() => { agentActivity.delete(ID); remoteStates.delete(ID); vi.useRealTimers() })

describe('remote chat history (F160)', () => {
  it('reads the newest conversation of the agent\'s folder, never a subagent or another folder', async () => {
    const { client } = fakeClient()
    const h = await remoteChatHistory(agent(), client)
    expect(h.conversationFile).toBe(`${DIR}/s1.jsonl`)
    expect(client.readTranscript).toHaveBeenCalledWith(`${DIR}/s1.jsonl`)
    expect(h.messages.map((m: { type: string }) => m.type)).toEqual(['user', 'assistant'])
    expect(h.hasMore).toBe(false)
    expect(newestTranscript({ ...agent(), workingDirectory: undefined } as Agent, await client.listTranscripts())?.path).toBe('.claude/projects/-other/z.jsonl')
  })

  it('the card: the hook state the agent server accepted, with the pane menu when the hook has no options', async () => {
    const asks = { status: 'permission_request', observed: true, options: [], updatedAt: new Date().toISOString() }
    const { client } = fakeClient({ hook: asks, pane: MENU })
    const h = await remoteChatHistory(agent(), client)
    expect(h.hookState).toMatchObject({ status: 'permission_request' })
    expect((h.hookState as { options: { key: string }[] }).options.map(o => o.key)).toEqual(['1', '2'])
  })

  it('opening the chat reads the pane even with an idle hook; an old agent server (no features) gets the pane card and whole reads', async () => {
    const idle = fakeClient({ hook: { status: 'idle', updatedAt: new Date().toISOString() }, pane: MENU })
    expect((await remoteChatHistory(agent(), idle.client)).hookState).toMatchObject({ status: 'permission_request' })

    const old = fakeClient({ features: [], pane: MENU })
    const h = await remoteChatHistory(agent(), old.client)
    expect(old.client.chatState).not.toHaveBeenCalled()
    expect((h.hookState as { options: unknown[] }).options).toHaveLength(2)
    expect(h.messages).toHaveLength(2)
  })

  it('another program keeps the pane card and has no history yet', async () => {
    const { client } = fakeClient({ pane: MENU })
    const h = await remoteChatHistory({ ...agent(), program: 'codex' } as Agent, client)
    expect(h.messages).toEqual([])
    expect(client.listTranscripts).not.toHaveBeenCalled()
  })

  it('pages and search use the copy read for the history', async () => {
    const text = Array.from({ length: 60 }, (_, i) => `${user(`u${i}`, `question ${i}`)}\n${said(`a${i}`, `answer ${i}`)}`).join('\n') + '\n'
    const { client } = fakeClient({ text })
    const h = await remoteChatHistory(agent(), client)
    expect(h.hasMore).toBe(true)
    const page = await remoteChatHistoryPage(agent(), h.historyStart, h.conversationFile, undefined, client)
    expect(page.messages.length).toBeGreaterThan(0)
    expect(page.conversationFile).toBe(`${DIR}/s1.jsonl`)
    expect((await remoteChatSearch(agent(), 'answer 3', client)).total).toBeGreaterThan(0)
    expect(client.readTranscript).toHaveBeenCalledTimes(1)
    // Another conversation than the client has: an empty page, so it stops asking
    expect((await remoteChatHistoryPage(agent(), 5, `${DIR}/old.jsonl`, undefined, client)).messages).toEqual([])
  })
})

describe('sending to a stopped remote agent (F158)', () => {
  it('chat:send and a card answer refuse at once, asking to wake it, and call nothing', async () => {
    const { client } = fakeClient()
    const stopped = agent({ status: 'stopped' })
    const r = await sendRemoteChat(stopped, 'hello', client, true)
    expect(r).toEqual({ ok: false, error: 'remote-bob is stopped. Wake it, then send your message again.' })
    expect(await sendRemoteKey(stopped, '1', client)).toMatchObject({ ok: false })
    expect(client.status).not.toHaveBeenCalled()
    expect(client.input).not.toHaveBeenCalled()
    // The history of a stopped agent answers at once too, without asking its machine
    expect(await remoteChatHistory(stopped, client)).toEqual({ messages: [], hookState: null })
    expect(client.status).not.toHaveBeenCalled()
  })
})

describe('answering a card on a remote agent (F160)', () => {
  it('presses the key only while the pane shows a menu; a card that is over gets an error, not a typed key', async () => {
    const { s, client } = fakeClient({ pane: 'all done\n❯ ' })
    expect(await sendRemoteKey(agent(), '1', client)).toEqual({ ok: false, error: NO_MENU_MESSAGE })
    expect(client.input).not.toHaveBeenCalled()
    s.pane = MENU
    expect(await sendRemoteKey(agent(), '1', client)).toEqual({ ok: true })
    expect(client.input).toHaveBeenCalledWith('1', { literal: true, enter: false })
  })

  it('Esc (the fallback "No") goes as a key name, not typed text, and only while a dialog is up', async () => {
    const { s, client } = fakeClient({ pane: MENU })
    expect(await sendRemoteKey(agent(), 'Escape', client)).toEqual({ ok: true })
    expect(client.input).toHaveBeenCalledWith('Escape', { literal: false, enter: false })
    client.input.mockClear()
    s.pane = 'working\n❯ \n  ⏵⏵ auto mode on · esc to interrupt'
    expect(await sendRemoteKey(agent(), 'Escape', client)).toEqual({ ok: false, error: NO_MENU_MESSAGE })
    expect(client.input).not.toHaveBeenCalled()
  })
})

describe('the remote chat cache and the poll\'s back-off (F160)', () => {
  const socket = () => ({ readyState: 1, send: () => {} })

  it('the copy is dropped once it passes 50 MB, and search reads the transcript again', async () => {
    agentActivity.set(ID, Date.now())
    const { s, client } = fakeClient()
    await remoteChatHistory(agent(), client)
    await remoteChatSearch(agent(), 'hi', client)
    expect(client.readTranscript).toHaveBeenCalledTimes(1)
    const target: RemoteChatTarget = { chatClients: new Set([socket()]) }
    const poll = startRemoteChatPoll(target, ID, { client, getAgent: () => agent(), intervalMs: 3_600_000, log: () => {} })
    s.text += ' '.repeat(CACHE_MAX) + '\n' // a blank line longer than the cap: nothing to show, but the copy is too big
    await poll.tick()
    await remoteChatSearch(agent(), 'hi', client)
    expect(client.readTranscript).toHaveBeenCalledTimes(2)
    poll.stop()
  })

  it('a tick that ends after stop() does not put the copy back', async () => {
    agentActivity.set(ID, Date.now())
    const { client } = fakeClient()
    const target: RemoteChatTarget = { chatClients: new Set([socket()]) }
    // No history read yet: the first tick reads the whole conversation, and stop() comes while it reads
    let release!: () => void
    const read = client.readTranscript.getMockImplementation()!
    client.readTranscript.mockImplementationOnce(async () => { await new Promise<void>(r => { release = r }); return read() })
    const poll = startRemoteChatPoll(target, ID, { client, getAgent: () => agent(), intervalMs: 3_600_000, log: () => {} })
    const running = poll.tick()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    poll.stop()
    release()
    await running
    await remoteChatSearch(agent(), 'hi', client)
    expect(client.readTranscript).toHaveBeenCalledTimes(2) // read again: no copy was left behind
  })

  it('backs off after 3 failures in a row (1 tick in 2, then 4, up to 15), and comes back on success', async () => {
    agentActivity.set(ID, Date.now())
    const { client } = fakeClient()
    client.status.mockRejectedValue(new Error('no answer'))
    const target: RemoteChatTarget = { chatClients: new Set([socket()]) }
    const poll = startRemoteChatPoll(target, ID, { client, getAgent: () => agent(), intervalMs: 3_600_000, log: () => {} })
    const asked: number[] = []
    for (let i = 1; i <= 40; i++) {
      const before = client.status.mock.calls.length
      await poll.tick()
      if (client.status.mock.calls.length > before) asked.push(i)
    }
    // Failures 1-3 at once, then waits of 1, 3, 7 and 14 ticks (the cap: one tick in 15, about 30 s)
    expect(asked).toEqual([1, 2, 3, 5, 9, 17, 32])
    client.status.mockResolvedValue({ session: true, running: true, features: ['chat-state', 'transcript-from'] })
    for (let i = 0; i < 15; i++) await poll.tick()
    const n = client.status.mock.calls.length
    for (let i = 0; i < 5; i++) await poll.tick()
    expect(client.status.mock.calls.length).toBe(n + 1) // every tick again (status every 5th)
    poll.stop()
  })
})

describe('the remote chat poll (F160)', () => {
  const socket = () => { const sent: { type: string; data: unknown }[] = []; return { sent, ws: { readyState: 1, send: (d: string) => sent.push(JSON.parse(d)) } } }

  it('sends new lines from the byte offset, a changed card once, and nothing while the agent is offline or stopped', async () => {
    const { s, client, calls } = fakeClient()
    let current = agent()
    await remoteChatHistory(current, client) // the chat:history before the poll starts
    const { sent, ws } = socket()
    const target: RemoteChatTarget = { chatClients: new Set([ws]) }
    const poll = startRemoteChatPoll(target, ID, { client, getAgent: () => current, intervalMs: 3_600_000, log: () => {} })
    expect(startRemoteChatPoll(target, ID, { client })).toBe(poll)

    // Offline (no heartbeat yet): nothing is asked
    calls.length = 0
    await poll.tick()
    expect(calls).toEqual([])
    expect(sent).toEqual([])

    agentActivity.set(ID, Date.now())
    const size = Buffer.byteLength(s.text)
    s.text += `${said('a2', 'more')}\n{"type":"assistant","half`
    await poll.tick()
    expect(client.readTranscriptFrom).toHaveBeenCalledWith(`${DIR}/s1.jsonl`, size)
    expect(sent.filter(f => f.type === 'chat:messages').flatMap(f => (f.data as { uuid: string }[]).map(m => m.uuid))).toEqual(['a2'])
    expect(sent.filter(f => f.type === 'chat:hookState')).toHaveLength(1)

    // The half line is read again from its start, whole
    s.text += '":1}\n'
    sent.length = 0
    await poll.tick()
    expect(client.readTranscriptFrom).toHaveBeenLastCalledWith(`${DIR}/s1.jsonl`, size + Buffer.byteLength(`${said('a2', 'more')}\n`))
    s.hook = { status: 'permission_request', options: [{ key: '1', label: 'Yes' }], updatedAt: new Date().toISOString() }
    await poll.tick()
    const cards = () => sent.filter(f => f.type === 'chat:hookState').map(f => (f.data as { status?: string } | null)?.status ?? null)
    expect(cards().at(-1)).toBe('permission_request')
    const n = cards().length
    await poll.tick()
    expect(cards()).toHaveLength(n) // unchanged: not sent again

    current = agent({ status: 'stopped' })
    calls.length = 0
    await poll.tick()
    expect(calls).toEqual([])
    poll.stop()
  })

  it('shows the /login screen, which has no hook event, within 5 ticks, and drops it on the tick after it closes', async () => {
    const { s, client } = fakeClient({ hook: { status: 'idle', updatedAt: new Date().toISOString() } })
    await remoteChatHistory(agent(), client)
    const { sent, ws } = socket()
    const poll = startRemoteChatPoll({ chatClients: new Set([ws]) }, ID, { client, getAgent: () => agent(), intervalMs: 3_600_000, log: () => {} })
    agentActivity.set(ID, Date.now())
    const last = () => (sent.filter(f => f.type === 'chat:hookState').at(-1)?.data as { status?: string } | undefined)?.status
    await poll.tick()
    client.capture.mockClear()
    for (let i = 0; i < 4; i++) await poll.tick()
    expect(client.capture).not.toHaveBeenCalled() // an idle agent's pane is read on one tick in five

    s.pane = LOGIN
    await poll.tick()
    expect(last()).toBe('login_required')
    await poll.tick()
    expect(last()).toBe('login_required')
    s.pane = '❯ '
    await poll.tick()
    expect(last()).toBe('idle')
    poll.stop()
  })

  it('stops with the last socket: by stop(), and by itself when no socket is left; the timer is gone', async () => {
    vi.useFakeTimers()
    agentActivity.set(ID, Date.now())
    const { client } = fakeClient()
    const { ws } = socket()
    const target: RemoteChatTarget = { chatClients: new Set([ws]) }
    startRemoteChatPoll(target, ID, { client, getAgent: () => agent(), log: () => {} })
    await vi.advanceTimersByTimeAsync(2100)
    const asked = client.status.mock.calls.length
    expect(asked).toBeGreaterThan(0)
    target._remoteChat!.stop()
    expect(target._remoteChat).toBeUndefined()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(client.status).toHaveBeenCalledTimes(asked)

    startRemoteChatPoll(target, ID, { client, getAgent: () => agent(), log: () => {} })
    target.chatClients!.clear()
    await vi.advanceTimersByTimeAsync(2100)
    expect(target._remoteChat).toBeUndefined()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(client.status).toHaveBeenCalledTimes(asked)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a new conversation replaces the history once the old one is quiet', async () => {
    agentActivity.set(ID, Date.now())
    const { client } = fakeClient()
    await remoteChatHistory(agent(), client)
    const { sent, ws } = socket()
    const target: RemoteChatTarget = { chatClients: new Set([ws]) }
    const list = client.listTranscripts.getMockImplementation()!
    client.listTranscripts.mockImplementation(async () => [...(await list()), { path: `${DIR}/s2.jsonl`, size: 5, mtime: new Date().toISOString() }])
    const poll = startRemoteChatPoll(target, ID, { client, getAgent: () => agent(), intervalMs: 3_600_000, log: () => {} })
    await poll.tick()
    const history = sent.find(f => f.type === 'chat:history')
    expect((history?.data as { conversationFile: string }).conversationFile).toBe(`${DIR}/s2.jsonl`)
    poll.stop()
  })
})

describe('server.mjs sends a remote agent\'s chat frames to its machine (F160)', async () => {
  const fs = await import('fs')
  const path = await import('path')
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8')
  const fn = (name: string) => server.slice(server.indexOf(`function ${name}(`), server.indexOf('\n}\n', server.indexOf(`function ${name}(`)))

  it('history, pages, search, the watcher and a card answer take the remote branch', () => {
    expect(fn('getChatHistory')).toMatch(/isRemoteDeployment\(agent\)\) return \(await import\('\.\/lib\/remote-agent-chat\.ts'\)\)\.remoteChatHistory\(agent\)/)
    expect(fn('getChatHistoryPage')).toContain('remoteChatHistoryPage(agent, before, conversationFile, through)')
    expect(fn('sendChatSearch')).toContain('remoteChatSearch(agent, parsed.query)')
    expect(fn('startJsonlWatcher')).toContain('startRemoteChatPoll(sessionState, agent.id)')
    expect(fn('sendPermissionResponse')).toContain('sendRemoteKey(agent, pressKey, undefined, cardId)')
  })

  it('the poll stops with the last chat socket and at cleanup', () => {
    expect(fn('handleClientDisconnect')).toContain('if (chatCount === 0) sessionState._remoteChat?.stop()')
    expect(fn('cleanupSession')).toContain('sessionState._remoteChat?.stop()')
  })
})
