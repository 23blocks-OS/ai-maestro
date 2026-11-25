import { describe, it, expect } from 'vitest'
import { agentType, cerebellumOf, migrateExperiments } from '@/lib/agent-brain.mjs'

describe('agent type and brain parts', () => {
  it('reads simple by default and parts only on jarvis', () => {
    expect(agentType({})).toBe('simple')
    expect(agentType({ type: 'bogus' })).toBe('simple')
    expect(agentType({ type: 'lola' })).toBe('lola')
    expect(cerebellumOf({ type: 'lola', brain: { cerebellum: 'always' } })).toBe(false)
    expect(cerebellumOf({ brain: { cerebellum: 'always' } })).toBe(false)
    expect(cerebellumOf({ type: 'jarvis' })).toBe(false)
    expect(cerebellumOf({ type: 'jarvis', brain: { cerebellum: 'when-used' } })).toBe('when-used')
    expect(cerebellumOf({ type: 'jarvis', brain: { cerebellum: 'bogus' } })).toBe(false)
  })

  it('turns the old speaking side switch into a jarvis agent', () => {
    const on: Record<string, unknown> = { experiments: { speakingSide: true } }
    const warm: Record<string, unknown> = { experiments: { speakingSide: 'always' } }
    const off: Record<string, unknown> = { experiments: { speakingSide: false } }
    expect(migrateExperiments(on) && migrateExperiments(warm) && migrateExperiments(off)).toBe(true)
    expect(on).toEqual({ type: 'jarvis', brain: { cerebellum: 'when-used' } })
    expect(warm).toEqual({ type: 'jarvis', brain: { cerebellum: 'always' } })
    expect(off).toEqual({})
    expect(migrateExperiments({ type: 'lola' })).toBe(false)
  })
})
