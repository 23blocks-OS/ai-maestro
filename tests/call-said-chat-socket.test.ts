/**
 * The phone app talks on the chat-only socket (/term?chatOnly=1). Its call turns are `call:said` frames; the chat-only
 * handler dropped them without a word, so after 8 s the app fell back to plain chat and a Jarvis agent's speaking side
 * never heard the call (2026-11-30). Both socket handlers must route `call:said` through handleCallSaid.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8')
const chatOnlyStart = server.indexOf('sessionState.chatClients.add(ws)')
const chatOnly = server.slice(chatOnlyStart, server.indexOf('Chat-only client disconnected', chatOnlyStart))

describe('call:said on every socket the phone may use', () => {
  it('the chat-only socket hands call:said to handleCallSaid', () => {
    expect(chatOnlyStart).toBeGreaterThan(0)
    expect(chatOnly).toMatch(/parsed\.type === 'call:said'\)\s*\{\s*await handleCallSaid\(ws, sessionName, sessionState, parsed\)/)
  })

  it('the terminal socket does too, and only one copy of the call logic exists', () => {
    expect(server.match(/await handleCallSaid\(/g)?.length).toBe(2)
    expect(server.match(/type: 'call:heard'/g)?.length).toBe(1)
  })

  it('the chat-only socket logs a frame it does not know instead of dropping it silently', () => {
    expect(chatOnly).toContain("Dropping unknown frame")
  })
})
