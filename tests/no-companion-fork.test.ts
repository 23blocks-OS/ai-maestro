import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// /companion-ws used to start `claude --permission-mode bypassPermissions` in the agent's folder on every
// connection and send the person's words to that copy instead of the agent (2026-10-30)
describe('the companion socket talks to the agent itself', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.mjs'), 'utf8')

  it('server.mjs never launches a Claude with permissions bypassed', () => {
    expect(server).not.toMatch(/['"]bypassPermissions['"]/)
  })

  it('no call-session fork is created or written to', () => {
    expect(server).not.toMatch(/computeCallSessionName|sendToCallSession|callSessions\./)
  })

  // Agent voice has one pipeline (lib/speech.mjs and the speaking side); the old narration path is gone
  const companion = server.slice(server.indexOf('const companionWss'), server.indexOf('// ── Streaming chat'))

  it('speaks nothing: no voice subsystem, no speech messages', () => {
    expect(companion).not.toMatch(/voice:speak|getSubsystem|type: 'speech'/)
    expect(fs.existsSync(path.join(__dirname, '..', 'lib', 'cerebellum', 'voice-subsystem.ts'))).toBe(false)
  })

  it("still gives an old phone build's voice:transcript to the agent itself", () => {
    expect(companion).toMatch(/voice:transcript/)
    expect(companion).toMatch(/sendChatMessage\(agentId, text, \{ answering: true \}\)/)
  })
})
