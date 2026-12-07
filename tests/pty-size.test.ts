import { describe, it, expect } from 'vitest'
import { claimPtySize } from '@/lib/pty-size.mjs'

const fake = (cols: number, rows: number) => {
  const calls: number[][] = []
  const p = { cols, rows, resize(c: number, r: number) { calls.push([c, r]); p.cols = c; p.rows = r } }
  return { p, calls }
}

describe('claimPtySize (B001)', () => {
  it('a new size is one resize', () => {
    const { p, calls } = fake(200, 50)
    claimPtySize(p, 80, 24)
    expect(calls).toEqual([[80, 24]])
  })
  it('the same size is nudged so tmux hears it', () => {
    const { p, calls } = fake(80, 24)
    claimPtySize(p, 80, 24)
    expect(calls).toEqual([[80, 23], [80, 24]])
  })
})
