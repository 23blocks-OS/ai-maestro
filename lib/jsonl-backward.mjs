/**
 * Read a JSONL file from the end backwards, one line at a time, without loading the file.
 *
 * Transcripts reach hundreds of MB; a page of the newest messages needs only the last few chunks.
 * Plain JS so server.mjs and the TypeScript services can both use it.
 */

import fs from 'fs'

export const BACKWARD_CHUNK_BYTES = 64 * 1024

/**
 * Lines ending at or before byte `end` (default: end of file), newest first, each with the byte
 * offset where it starts (a cursor for "everything older than this line"). Bytes are split on '\n'
 * before decoding, so a UTF-8 character cut by a chunk boundary is joined before it is decoded.
 * Empty lines are yielded too; the caller skips them. Stopping early (break) closes the file.
 *
 * @param {string} filePath
 * @param {{ end?: number, chunkSize?: number }} [options]
 * @returns {AsyncGenerator<{ line: string, start: number }>}
 */
export async function* linesBackward(filePath, { end, chunkSize = BACKWARD_CHUNK_BYTES } = {}) {
  const fh = await fs.promises.open(filePath, 'r')
  try {
    const size = (await fh.stat()).size
    let pos = Math.max(0, Math.min(Number.isInteger(end) ? end : size, size))
    let parts = [] // pieces of the line being assembled, oldest first
    while (pos > 0) {
      const len = Math.min(chunkSize, pos)
      pos -= len
      const buf = Buffer.allocUnsafe(len)
      const { bytesRead } = await fh.read(buf, 0, len, pos)
      if (bytesRead !== len) throw new Error('File changed while reading')
      let lineEnd = len
      while (lineEnd > 0) {
        const nl = buf.lastIndexOf(0x0a, lineEnd - 1)
        if (nl === -1) break
        parts.unshift(buf.subarray(nl + 1, lineEnd))
        yield { line: Buffer.concat(parts).toString('utf8'), start: pos + nl + 1 }
        parts = []
        lineEnd = nl
      }
      if (lineEnd > 0) parts.unshift(buf.subarray(0, lineEnd))
    }
    if (parts.length) yield { line: Buffer.concat(parts).toString('utf8'), start: 0 }
  } finally {
    await fh.close()
  }
}
