import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { countFileLines } from '@/lib/index-delta'

describe('countFileLines', () => {
  it('counts non-empty lines across read chunks, without blocking', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-count-'))
    const f = path.join(dir, 'c.jsonl')
    const long = 'x'.repeat(200 * 1024) // one line longer than a read chunk
    fs.writeFileSync(f, `{"a":1}\n\n${long}\n{"b":2}\n  \n{"c":3}`)
    const pending = countFileLines(f)
    expect(pending).toBeInstanceOf(Promise)
    expect(await pending).toBe(4)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
