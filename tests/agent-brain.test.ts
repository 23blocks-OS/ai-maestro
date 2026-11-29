import { describe, it, expect } from 'vitest'
import { AGENT_TYPES, AGENT_TYPE_INFO, agentType, cerebellumOf, containerTypeProblem, migrateExperiments, typeFields, typeProblem } from '@/lib/agent-brain.mjs'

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

  it('checks a requested type the same way on every create path', () => {
    expect(typeProblem(undefined, undefined)).toBeNull()
    expect(typeProblem('lola', undefined)).toBeNull()
    expect(typeProblem('jarvis', { cerebellum: 'always' })).toBeNull()
    expect(typeProblem('acme-voice', undefined)).toMatch(/simple, lola, jarvis/)
    expect(typeProblem('lola', { cerebellum: 'always' })).toMatch(/brain needs a Jarvis type/)
    expect(typeProblem('jarvis', { cerebellum: 'sometimes' })).toMatch(/'when-used' or 'always'/)
    expect(containerTypeProblem('lola')).toBeNull()
    expect(containerTypeProblem('jarvis')).toMatch(/terminal session/)
    expect(containerTypeProblem('acme-voice')).toMatch(/type must be one of/)
  })

  it('stores only what a type needs, and an unknown imported type as simple', () => {
    expect(typeFields(undefined, undefined)).toEqual({})
    expect(typeFields('simple', { cerebellum: 'always' })).toEqual({})
    expect(typeFields('acme-voice', undefined)).toEqual({})
    expect(typeFields('lola', { cerebellum: 'always' })).toEqual({ type: 'lola' })
    expect(typeFields('jarvis', undefined)).toEqual({ type: 'jarvis', brain: { cerebellum: 'when-used' } })
    expect(typeFields('jarvis', { cerebellum: 'always', extra: 1 })).toEqual({ type: 'jarvis', brain: { cerebellum: 'always' } })
  })

  it('has a label for every type', () => {
    for (const t of AGENT_TYPES) expect((AGENT_TYPE_INFO as Record<string, { label: string }>)[t]?.label).toBeTruthy()
  })
})
