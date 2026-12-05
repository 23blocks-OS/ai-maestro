/**
 * The object AI Maestro hands the private Jarvis module is built in one place (lib/jarvis-deps.mjs). Its keys are the
 * contract with the module (host.agentParts): a change here goes with a HOST_API bump in lib/module-host.mjs.
 */
import { describe, it, expect } from 'vitest'
// @ts-expect-error plain .mjs module, no types
import { buildJarvisDeps } from '@/lib/jarvis-deps.mjs'

describe('buildJarvisDeps', () => {
  it('builds the keys the Jarvis module reads', () => {
    const deps = buildJarvisDeps({ getAgent: () => null, resolveJsonlPath: () => null, terminalSessions: new Map() })
    expect(Object.keys(deps).sort()).toEqual(['agentEnv', 'cerebellumOf', 'configFor', 'device', 'importPackage', 'log', 'partStatus', 'prefetch', 'relayNote', 'say', 'transcriptPath', 'turnDone'])
    expect(Object.keys(deps.agentEnv).sort()).toEqual(['env', 'prepare', 'ready'])
    for (const k of ['look', 'show', 'health', 'listen', 'express', 'showImage']) expect(typeof deps.device[k]).toBe('function')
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

  it('a call reply carries the callId of the turn it answers (F033), and none without one', () => {
    const sent: any[] = []
    const ws = { readyState: 1, send: (m: string) => sent.push(JSON.parse(m)), _callReply: { id: 'r1', seq: 0, callId: 'call-12345678' } }
    const g = globalThis as { _callSockets?: Map<string, unknown> }
    g._callSockets = new Map([['call:a-1:device-ana-1', ws]])
    try {
      const deps = buildJarvisDeps({ getAgent: () => null, resolveJsonlPath: () => null, terminalSessions: new Map() })
      deps.turnDone('a-1', 'call:a-1:device-ana-1')
      delete (ws._callReply as { callId?: string }).callId
      deps.turnDone('a-1', 'call:a-1:device-ana-1')
      deps.turnDone('a-2', 'call:a-1:device-ana-1')
      expect(sent).toEqual([{ type: 'call:done', replyId: 'r1', callId: 'call-12345678' }, { type: 'call:done', replyId: 'r1' }])
    } finally {
      delete g._callSockets
    }
  })
})
