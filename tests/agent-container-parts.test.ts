/**
 * F162: the agent server builds the module's host.agentParts in an agent's own machine (agent-container/lib/parts-host.mjs).
 * It is the same contract as lib/jarvis-deps.mjs: the keys must stay equal.
 */
import { describe, it, expect } from 'vitest'
import { buildJarvisDeps } from '@/lib/jarvis-deps.mjs'
import { buildPartsHost, cerebellumOf as machineCerebellumOf } from '../agent-container/lib/parts-host.mjs'
import { cerebellumOf } from '@/lib/agent-brain.mjs'

describe('the parts host in an agent machine', () => {
  const machine = buildPartsHost({ name: 'acme', call: async () => null, env: () => ({}), transcriptPath: () => null, configOf: () => null, dataDir: '/tmp/x' })
  const host = buildJarvisDeps({ getAgent: () => null, resolveJsonlPath: () => null, terminalSessions: new Map() })

  it('has the keys of lib/jarvis-deps.mjs', () => {
    expect(Object.keys(machine.agentParts).sort()).toEqual(Object.keys(host).sort())
    expect(Object.keys(machine.agentParts.agentEnv).sort()).toEqual(Object.keys(host.agentEnv).sort())
    expect(Object.keys(machine.agentParts.device).sort()).toEqual(Object.keys(host.device).sort())
  })

  it('reads the cerebellum setting as the host does', () => {
    for (const a of [null, { type: 'simple' }, { type: 'jarvis' }, { type: 'jarvis', brain: { cerebellum: 'always' } }, { type: 'jarvis', brain: { cerebellum: 'when-used' } }, { type: 'lola', brain: { cerebellum: 'always' } }]) {
      expect(machineCerebellumOf(a)).toBe(cerebellumOf(a))
    }
  })

  it('a host that cannot be reached: say answers not played, the others nobody waits for never reject', async () => {
    const warn: unknown[] = []
    const h = buildPartsHost({ name: 'acme', call: async () => { throw new Error('offline') }, env: () => ({}), transcriptPath: () => null, configOf: () => null, dataDir: '/tmp/x', log: { log() {}, warn: (...a: unknown[]) => warn.push(a), error() {} } as any })
    expect(await h.agentParts.say('a', 'k', 'hi')).toEqual({ played: false })
    expect(h.agentParts.log('a', {})).toBeUndefined()
    await expect(h.agentParts.device.look('a', 'k')).rejects.toThrow('offline')
    await new Promise((r) => setTimeout(r, 0))
    expect(warn.length).toBe(2)
  })
})
