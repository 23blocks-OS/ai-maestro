/**
 * F083: the hook tells the agent its active ADP device, in one line, when a context starts and when it changes.
 * An agent that never had one is told nothing.
 */
import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const hook = createRequire(import.meta.url)('../scripts/claude-hooks/ai-maestro-hook.cjs')
const kitchen = { key: 'k1', name: 'Kitchen' }

describe('decideDeviceNotice', () => {
  it('says nothing to an agent with no active device', () => {
    expect(hook.decideDeviceNotice(null, null, true)).toEqual({ notice: null, told: null })
    expect(hook.decideDeviceNotice(null, null, false)).toEqual({ notice: null, told: null })
  })

  it('names the device at session start, even when it was told before', () => {
    const { notice, told } = hook.decideDeviceNotice(kitchen, 'k1', true)
    expect(notice).toContain('Kitchen')
    expect(told).toBe('k1')
  })

  it('stays quiet on later prompts while the device is the same', () => {
    expect(hook.decideDeviceNotice(kitchen, 'k1', false).notice).toBeNull()
  })

  it('tells a jump to another device, and leaving every device', () => {
    const desk = { key: 'k2', name: 'Desk' }
    expect(hook.decideDeviceNotice(desk, 'k1', false).told).toBe('k2')
    expect(hook.decideDeviceNotice(desk, 'k1', false).notice).toContain('Desk')
    expect(hook.decideDeviceNotice(null, 'k1', false)).toEqual({ notice: 'You have no active device now (ADP).', told: null })
  })
})

describe('readActiveDevice', () => {
  it('is null when the agent has no device folder', () => {
    expect(hook.readActiveDevice('no-such-agent', '/nonexistent')).toBeNull()
  })
})
