import { describe, it, expect, vi } from 'vitest'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import { protocolFrame, chatFrameFailure, addChatClient, sweepChatClients, endTerminal, readWhenReady } from '@/lib/term-socket.mjs'

const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf-8')

function socket() {
  return Object.assign(new EventEmitter(), {
    readyState: 1, pings: 0,
    ping() { this.pings++ }, terminate: vi.fn(), close: vi.fn(), pause: vi.fn(), resume: vi.fn(),
  })
}

describe('the chat heartbeat', () => {
  it('keeps a socket that answers, on a terminal as on a chat-only socket, and cuts one that does not', () => {
    const clients = new Set<any>()
    const healthy = socket(), dead = socket(), dropped = vi.fn()
    addChatClient(clients, healthy)
    addChatClient(clients, healthy) // subscribed twice: one listener
    addChatClient(clients, dead)
    expect(healthy.listenerCount('pong')).toBe(1)
    for (let i = 0; i < 4; i++) { sweepChatClients(clients, dropped); healthy.emit('pong') }
    expect(healthy.terminate).not.toHaveBeenCalled()
    expect(dead.terminate).toHaveBeenCalledTimes(1)
    expect([...clients]).toEqual([healthy])
  })

  it('every socket joins through addChatClient', () => {
    expect(server.match(/addChatClient\(sessionState\.chatClients, ws\)/g)).toHaveLength(2)
    expect(server).not.toContain('chatClients.add(')
  })
})

describe('a terminal that ends', () => {
  it('closes its terminal sockets and leaves the chat-only ones', () => {
    const term = socket(), both = socket(), chat = socket()
    const state = { clients: new Set<any>([term, both]), chatClients: new Set<any>([both, chat]), ptyProcess: {}, logStream: null }
    expect(endTerminal(state)).toBe(true)
    expect(term.close).toHaveBeenCalledWith(1000, 'Session cleaned up')
    expect(both.close).toHaveBeenCalledTimes(1)
    expect(chat.close).not.toHaveBeenCalled()
    expect([...state.chatClients]).toEqual([chat])
    expect(state.ptyProcess).toBeNull()
  })

  it('keeps nothing when no chat-only socket is open', () => {
    const both = socket(), gone = { ...socket(), readyState: 3 }
    const state = { clients: new Set<any>([both]), chatClients: new Set<any>([both, gone]), ptyProcess: {}, logStream: null }
    expect(endTerminal(state)).toBe(false)
    expect(both.close).not.toHaveBeenCalled()
    expect(state.ptyProcess).not.toBeNull()
  })

  it('a terminal socket that left while the history was read does not join', () => {
    const at = server.indexOf('sessionState.clients.add(ws)')
    expect(server.slice(at - 300, at)).toContain('if (ws.readyState !== 1) return')
  })
})

describe('frames', () => {
  it('a JSON object with a type is a frame, anything else is typed text', () => {
    expect(protocolFrame('{"type":"chat:send","message":"x"}')).toMatchObject({ message: 'x' })
    for (const typed of ['ls -la', 'null', '5', '"x"', '[1]', '{"a":1}', '{"type":1}', '{"type":']) expect(protocolFrame(typed), typed).toBeNull()
  })

  it('a failed frame gets an answer, and one the client can match to the message it sent', () => {
    expect(chatFrameFailure({ type: 'chat:send', message: 'hi' }, 'why')).toEqual([{ type: 'chat:sendFailed', message: 'hi', error: 'why' }, { type: 'chat:error', error: 'why' }])
    expect(chatFrameFailure({ type: 'chat:cycleMode' }, 'why')).toEqual([{ type: 'chat:error', error: 'why' }])
    expect(chatFrameFailure({ type: 'chat:subscribe' }, 'why')).toEqual([])
    expect(chatFrameFailure({ type: 'resize' }, 'why')).toEqual([])
  })

  it('a handler that throws answers the client, and its frame never reaches the terminal', () => {
    const wrapper = server.slice(server.indexOf('async function handleChatFrame('), server.indexOf('async function runChatFrame('))
    expect(wrapper).toContain('chatFrameFailure(parsed, err.message)')
    const input = server.slice(server.indexOf('const parsed = protocolFrame(message)'), server.indexOf('sessionState.ptyProcess.write(message)'))
    expect(input).not.toMatch(/\} catch/)
  })
})

describe('sockets that do async work first', () => {
  it('are not read until the handler is done, also when it fails', async () => {
    const ws = socket()
    await readWhenReady(async () => { expect(ws.pause).toHaveBeenCalled(); expect(ws.resume).not.toHaveBeenCalled() })(ws)
    expect(ws.resume).toHaveBeenCalledTimes(1)
    await expect(readWhenReady(async () => { throw new Error('x') })(ws)).rejects.toThrow('x')
    expect(ws.resume).toHaveBeenCalledTimes(2)
  })

  it('the terminal, the stream and the AMP socket use it; /status listens for the close before its fetch', () => {
    for (const s of ['ampWss', 'streamChatWss', ' wss']) expect(server).toContain(`${s}.on('connection', readWhenReady(async`)
    const status = server.slice(server.indexOf("statusWss.on('connection'"), server.indexOf('const meetingChatWss'))
    expect(status.indexOf("ws.on('close'")).toBeLessThan(status.indexOf('await fetch('))
  })
})

describe('/stream-chat', () => {
  it('keeps one session per agent, by its id', () => {
    const stream = server.slice(server.indexOf('streamChatWss.on('), server.indexOf('getOrCreateStreamSession(agentKey'))
    expect(stream.indexOf('if (agentId) agentKey = agentId')).toBeGreaterThan(0)
    expect(stream.indexOf('if (agentId) agentKey = agentId')).toBeLessThan(stream.indexOf('getStreamSession(agentKey)'))
  })
})
