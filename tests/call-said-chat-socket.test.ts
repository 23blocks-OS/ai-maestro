/**
 * The phone app talks on the chat-only socket (/term?chatOnly=1). Its call turns are `call:said` frames; the chat-only
 * handler dropped them without a word, so after 8 s the app fell back to plain chat and a Jarvis agent's speaking side
 * never heard the call (2026-11-30). Both socket handlers must route `call:said` through handleCallSaid.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8')
const chatOnlyStart = server.indexOf('addChatClient(sessionState.chatClients, ws)')
const chatOnly = server.slice(chatOnlyStart, server.indexOf('Chat-only client disconnected', chatOnlyStart))
const frames = server.slice(server.indexOf('async function handleChatFrame('), server.indexOf('async function handleCallSaid('))

describe('call:said on every socket the phone may use', () => {
  it('the chat-only socket hands its frames to the one chat-frame handler, which routes call:said', () => {
    expect(chatOnlyStart).toBeGreaterThan(0)
    expect(chatOnly).toContain('await handleChatFrame(ws, sessionName, sessionState, parsed)')
    expect(frames).toMatch(/parsed\.type === 'call:said'\)\s*\{\s*await handleCallSaid\(ws, sessionName, sessionState, parsed\)/)
  })

  it('the terminal socket uses the same handler, and only one copy of the chat and call logic exists', () => {
    expect(server.match(/await handleChatFrame\(/g)?.length).toBe(2)
    expect(server.match(/await handleCallSaid\(/g)?.length).toBe(1)
    expect(server.match(/type: 'call:heard'/g)?.length).toBe(1)
    expect(server.match(/parsed\.type === 'chat:cycleMode'/g)?.length).toBe(1)
  })

  it('a call turn passes the person\'s rules and a paired phone before the speaking side', () => {
    const call = server.slice(server.indexOf('async function handleCallSaid('), server.indexOf('async function sendChatMessage('))
    expect(call.indexOf('chatPolicyRefusal(sessionName, text)')).toBeGreaterThan(-1)
    expect(call.indexOf('chatPolicyRefusal(sessionName, text)')).toBeLessThan(call.indexOf('sides.handleReady'))
    expect(call).toContain("device?.key?.status === 'active'")
    expect(call).toContain('`call:${agent.id}:${device.deviceId}`')
    expect(call).not.toContain(": 'phone'")
  })

  it('the chat-only socket logs a frame it does not know instead of dropping it silently', () => {
    expect(chatOnly).toContain("Dropping unknown frame")
  })

  it('a turn that names its call is checked against the call record before the speaking side, and refused out loud (F033)', () => {
    const call = server.slice(server.indexOf('async function handleCallSaid('), server.indexOf('async function sendChatMessage('))
    expect(call.indexOf('callTurnRefusal(callId')).toBeGreaterThan(-1)
    expect(call.indexOf('callTurnRefusal(callId')).toBeLessThan(call.indexOf('sides.handleReady'))
    expect(call).toContain("type: 'call:refused', callId, reason: refusedCall")
    expect(call).toContain('ws._legacyCallLogged')
    const deps = fs.readFileSync(path.join(__dirname, '..', 'lib', 'jarvis-deps.mjs'), 'utf8')
    expect(deps.match(/reply\.callId && \{ callId: reply\.callId \}/g)?.length).toBe(2)
  })
})
