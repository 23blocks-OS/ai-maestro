import { describe, it, expect, beforeAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

// B045: old record shapes are migrated once per schema version, on a real file in a throwaway home
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-schema-'))
vi.mock('os', async (orig) => {
  const real = (await orig()) as typeof os
  return { ...real, default: { ...real, homedir: () => home }, homedir: () => home }
})

const dir = path.join(home, '.aimaestro', 'agents')
const file = path.join(dir, 'registry.json')

const old = [
  // claudeArgs, the placeholder model, a remembered launch-option model and experiments, all from older versions
  { id: 'a1', name: 'docs-writer', claudeArgs: '--verbose', model: 'Claude', launchOptions: { model: 'sonnet', effort: 'high' }, experiments: { speakingSide: 'always' }, sessions: [], workingDirectory: '/w/a1' },
  // alias only, a --model in the extra arguments, no runtime
  { id: 'a2', alias: 'build-bot', programArgs: '--model opus --debug', sessions: [], workingDirectory: '/w/a2' },
  // another host's agent, already in the current shape
  { id: 'a3', name: 'tester', hostId: 'other-host', model: 'haiku', runtime: 'tmux', sessions: [], workingDirectory: '/w/a3' },
]

let reg: typeof import('@/lib/agent-registry')

beforeAll(async () => {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(old, null, 2))
  reg = await import('@/lib/agent-registry')
})

describe('registry schema migration', () => {
  it('migrates every old shape once, keeps a copy, and records the version', () => {
    const agents = reg.loadAgents()
    const [a1, a2, a3] = agents as any[]
    expect(a1).toMatchObject({ name: 'docs-writer', programArgs: '--verbose', model: 'sonnet', launchOptions: { effort: 'high' }, type: 'jarvis', runtime: 'tmux' })
    expect(a1.claudeArgs).toBeUndefined()
    expect(a1.experiments).toBeUndefined()
    expect(a1.launchOptions.model).toBeUndefined()
    expect(a2).toMatchObject({ name: 'build-bot', model: 'opus', programArgs: '--debug' })
    expect(a2.alias).toBeUndefined()
    expect(a3).toMatchObject({ name: 'tester', model: 'haiku', hostId: 'other-host' })

    expect(JSON.parse(fs.readFileSync(`${file}.pre-v${reg.REGISTRY_SCHEMA}`, 'utf-8'))).toEqual(old)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'registry.schema.json'), 'utf-8'))).toEqual({ version: reg.REGISTRY_SCHEMA })
    // Still a plain list: the hook and scripts read it directly
    expect(Array.isArray(JSON.parse(fs.readFileSync(file, 'utf-8')))).toBe(true)
  })

  it('does not run again on later reads', () => {
    // An old field written behind its back stays until the next save: reads no longer migrate
    const list = JSON.parse(fs.readFileSync(file, 'utf-8'))
    list[2].claudeArgs = '--x'
    fs.writeFileSync(file, JSON.stringify(list))
    const later = reg.loadAgents() as any[]
    expect(later[2].claudeArgs).toBe('--x')
  })

  it('stores every saved record in the current shape, whatever an older client sent', () => {
    const stored = reg.storedAgent({ id: 'x', name: 'n', model: 'claude', launchOptions: { model: 'opus' }, alias: 'n', lifecycle: 'running', session: { status: 'online' } } as any) as any
    expect(stored.model).toBe('opus')
    expect(stored.launchOptions).toBeUndefined()
    expect(stored.alias).toBeUndefined()
    expect(stored.lifecycle).toBeUndefined()
    expect(stored.session).toBeUndefined()
  })

  it('drops the placeholder model', () => {
    const stored = reg.storedAgent({ id: 'y', name: 'm', model: 'Claude', sessions: [] } as any)
    expect(stored.model).toBeUndefined()
  })
})
