import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { linesForwardSync } from '@/lib/jsonl-backward.mjs'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jsonl-forward-'))
const file = path.join(dir, 't.jsonl')
afterEach(() => fs.rmSync(file, { force: true }))

describe('linesForwardSync', () => {
  it.each([
    ['ends with a newline', '{"a":"ñ😀"}\n\n{"b":2}\n'],
    ['last line without a newline', '{"a":1}\n{"b":"é"}'],
  ])('gives the lines of split, whatever the chunk size: %s', (_name, text) => {
    fs.writeFileSync(file, text)
    const expected = text.split('\n').filter(Boolean)
    for (const chunkSize of [1, 2, 3, 7, 1024]) {
      expect([...linesForwardSync(file, { chunkSize })].filter(Boolean)).toEqual(expected)
    }
  })
})

describe('server.mjs', () => {
  // A transcript over 512 MB does not fit in one string: the chat showed "Cannot create a string longer than…"
  it('never reads a conversation file whole', () => {
    expect(fs.readFileSync('server.mjs', 'utf-8')).not.toMatch(/readFileSync\(file\.path/)
  })
})
