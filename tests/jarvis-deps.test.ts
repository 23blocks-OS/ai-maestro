/**
 * The object AI Maestro hands the private Jarvis module is built in one place (lib/jarvis-deps.mjs). Its keys are the
 * contract with the module: a change here goes with a JARVIS_API bump in lib/jarvis-module.mjs.
 */
import { describe, it, expect } from 'vitest'
// @ts-expect-error plain .mjs module, no types
import { buildJarvisDeps } from '@/lib/jarvis-deps.mjs'

describe('buildJarvisDeps', () => {
  it('builds the keys the Jarvis module reads', () => {
    const deps = buildJarvisDeps({ getAgent: () => null, resolveJsonlPath: () => null, terminalSessions: new Map() })
    expect(Object.keys(deps).sort()).toEqual(['agentEnv', 'cerebellumOf', 'configFor', 'device', 'importPackage', 'log', 'prefetch', 'relayNote', 'say', 'transcriptPath', 'turnDone'])
    expect(Object.keys(deps.agentEnv).sort()).toEqual(['env', 'prepare', 'ready'])
    for (const k of ['look', 'show', 'health', 'listen']) expect(typeof deps.device[k]).toBe('function')
    expect(deps.cerebellumOf({ type: 'simple' })).toBeFalsy()
  })

  it('adds the device operations of the private parts when they are loaded', () => {
    const g = globalThis as { _privateParts?: unknown }
    g._privateParts = { deviceOps: () => ({ board: () => 'b' }) }
    try {
      const deps = buildJarvisDeps({ getAgent: () => null, resolveJsonlPath: () => null, terminalSessions: new Map() })
      expect(deps.device.board()).toBe('b')
    } finally {
      delete g._privateParts
    }
  })
})
