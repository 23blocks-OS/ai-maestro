/** Attachments are passed on, not kept: a record and its file go a day after the 7-day link ends (AMP 05). */
import { it, expect, vi, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const { home } = vi.hoisted(() => {
  const home = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'att-sweep-'))
  process.env.HOME = home
  return { home }
})
import { attachmentsRoot, computeDigest, contentPath, generateAttachmentId, readRecord, storeContent, sweepAttachments, writeRecord } from '@/lib/amp-attachments'
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

const DAY = 86_400_000
const put = (text: string, days: number) => {
  const bytes = Buffer.from(text), digest = computeDigest(bytes), id = generateAttachmentId(), at = new Date(Date.now() - days * DAY)
  storeContent(digest, bytes)
  fs.utimesSync(contentPath(digest), at, at)
  writeRecord({ id, filename: 'a.txt', content_type: 'text/plain', size: bytes.length, digest, scan_status: 'basic_clean', uploaded_at: at.toISOString() } as Parameters<typeof writeRecord>[0])
  return { id, file: contentPath(digest) }
}

it('nothing stored yet: nothing to do', () => {
  expect(attachmentsRoot().startsWith(home)).toBe(true)
  expect(sweepAttachments()).toEqual({ records: 0, blobs: 0 })
})

it('deletes old files and records, keeps those whose link can still work, and a file a newer record shares', () => {
  const old = put('old', 8.1), fresh = put('fresh', 7.9), sharedNew = put('shared', 1), sharedOld = put('shared', 30)
  const torn = path.join(attachmentsRoot(), 'att_1_torn.json')
  fs.writeFileSync(torn, '{')
  expect(sweepAttachments()).toEqual({ records: 2, blobs: 1 })
  expect([readRecord(old.id), fs.existsSync(old.file)]).toEqual([null, false])
  expect([!!readRecord(fresh.id), fs.existsSync(fresh.file)]).toEqual([true, true])
  expect([readRecord(sharedOld.id), !!readRecord(sharedNew.id), fs.existsSync(sharedNew.file)]).toEqual([null, true, true])
  expect(fs.existsSync(torn)).toBe(true) // just written: left alone
  expect(sweepAttachments()).toEqual({ records: 0, blobs: 0 })
})
