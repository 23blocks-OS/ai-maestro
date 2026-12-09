/** lib/agent-token.mjs: one token per container agent, in its own folder, never for an unsafe id */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { agentTokenFile, readAgentToken, createAgentToken } from '@/lib/agent-token.mjs'

describe('agent token', () => {
  it('creates a 0600 file in the agent folder and reads it back', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-agent-token-'))
    try {
      expect(readAgentToken('a1', home)).toBe('')
      const t = createAgentToken('a1', home)
      expect(t).toMatch(/^[0-9a-f]{64}$/)
      const file = path.join(home, '.aimaestro', 'agents', 'a1', 'agent-token')
      expect(agentTokenFile('a1', home)).toBe(file)
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      expect(readAgentToken('a1', home)).toBe(t)
      expect(createAgentToken('a1', home)).not.toBe(t)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  it('gives the file to the container uid only when the host runs as root', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-agent-token-'))
    try {
      createAgentToken('a2', home, { ownerUid: 4242 })
      const st = fs.statSync(path.join(home, '.aimaestro', 'agents', 'a2', 'agent-token'))
      expect(st.uid).toBe(process.getuid?.() === 0 ? 4242 : process.getuid?.())
      expect(st.mode & 0o777).toBe(0o600)
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
  it('refuses an id that is not a plain id', () => {
    for (const id of ['../x', 'a/b', '', '.', 'a b']) {
      expect(agentTokenFile(id)).toBeNull()
      expect(readAgentToken(id)).toBe('')
      expect(() => createAgentToken(id)).toThrow()
    }
  })
})
