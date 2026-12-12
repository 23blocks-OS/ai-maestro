// scripts/check-tmux-latest.mjs: tmux version order and the agent-container pin
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import { compareTmux, readPin } from '../scripts/check-tmux-latest.mjs'

describe('compareTmux', () => {
  it('orders numbers as numbers, then the letter suffix', () => {
    expect(compareTmux('3.8a', '3.8')).toBe(1)
    expect(compareTmux('3.8', '3.8a')).toBe(-1)
    expect(compareTmux('3.10', '3.9')).toBe(1)
    expect(compareTmux('3.3a', '3.8a')).toBe(-1)
    expect(compareTmux('3.8b', '3.8a')).toBe(1)
    expect(compareTmux('3.8a', '3.8a')).toBe(0)
    expect(compareTmux('tmux next-3.9', '3.8a')).toBe(1)
  })
})

describe('readPin', () => {
  it('reads ARG TMUX_VERSION from a Dockerfile', () => {
    expect(readPin('FROM x AS tmux\nARG TMUX_VERSION=3.8a\nARG TMUX_SHA256=abc\n')).toBe('3.8a')
    expect(readPin('FROM x\nRUN apt-get install tmux\n')).toBeNull()
  })
  it('agent-container/Dockerfile pins tmux with a checksum', () => {
    const text = fs.readFileSync('agent-container/Dockerfile', 'utf8')
    expect(readPin(text)).toMatch(/^\d+\.\d+[a-z]?$/)
    expect(text).toMatch(/^ARG TMUX_SHA256=[0-9a-f]{64}$/m)
  })
})
