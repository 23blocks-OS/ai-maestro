/**
 * Creating a remote agent: the registry (and so POST /api/agents) stores provider 'remote' with apiUrl and the two
 * vault entry NAMES, and refuses a bad URL or a token value in place of a name.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-remote-create-'))
vi.mock('os', async (orig) => {
  const real = (await orig()) as typeof os
  return { ...real, default: { ...real, homedir: () => home }, homedir: () => home }
})

let reg: typeof import('@/lib/agent-registry')
beforeAll(async () => {
  fs.mkdirSync(path.join(home, '.aimaestro', 'agents'), { recursive: true })
  reg = await import('@/lib/agent-registry')
})

const cloud = { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', tokenSecret: 'MAX_TOKEN', hostTokenSecret: 'MAX_HOST_TOKEN' }

describe('create a remote agent', () => {
  it('stores the remote deployment with names only, and no host folder check', () => {
    const a = reg.createAgent({ name: 'max-remote', program: 'claude', taskDescription: 't', workingDirectory: '/workspace', deployment: { type: 'cloud', cloud } } as any)
    expect(a.deployment).toMatchObject({
      type: 'cloud',
      cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:23000', websocketUrl: 'ws://10.0.0.5:23000/term', tokenSecret: 'MAX_TOKEN', hostTokenSecret: 'MAX_HOST_TOKEN' },
    })
    const stored = fs.readFileSync(path.join(home, '.aimaestro', 'agents', 'registry.json'), 'utf8')
    expect(stored).toContain('MAX_TOKEN')
  })

  it('refuses a non-http apiUrl and a token value in place of a vault name', () => {
    expect(() => reg.createAgent({ name: 'bad-url', program: 'claude', taskDescription: 't', deployment: { type: 'cloud', cloud: { ...cloud, apiUrl: 'ftp://x' } } } as any)).toThrow(/apiUrl/)
    expect(() => reg.createAgent({ name: 'bad-name', program: 'claude', taskDescription: 't', deployment: { type: 'cloud', cloud: { ...cloud, tokenSecret: 'sk-abc-123' } } } as any)).toThrow(/tokenSecret/)
    expect(reg.loadAgents().some(a => a.name === 'bad-url' || a.name === 'bad-name')).toBe(false)
  })

  it('leaves a creation without a remote deployment as before', () => {
    const a = reg.createAgent({ name: 'plain', program: 'claude', taskDescription: 't', workingDirectory: path.join(home, 'agents', 'plain') } as any)
    expect(a.deployment.type).toBe('local')
  })
})
