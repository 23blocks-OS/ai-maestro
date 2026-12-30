import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ConcurrentModificationError,
  UnreadableJsonError,
  _inProcessQueueSizeForTests,
  updateJson,
} from '@/lib/json-io'
import { removeExtraKnownMarketplace, updateExtraKnownMarketplaces } from '@/lib/extra-known-marketplaces'
import { InvalidSettingsPathError, updateSettings } from '@/lib/settings-gate'

let tmp: string
let settings: string
const execFileAsync = promisify(execFile)

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-maestro-settings-'))
  const claude = path.join(tmp, '.claude')
  fs.mkdirSync(claude)
  settings = path.join(claude, 'settings.json')
  fs.writeFileSync(settings, JSON.stringify({ env: { KEEP: 'yes' }, extraKnownMarketplaces: {} }, null, 2) + '\n')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('locked JSON updates', () => {
  it('serializes concurrent marketplace updates without losing either entry', async () => {
    await Promise.all([
      updateExtraKnownMarketplaces(settings, { name: 'one', source: { source: 'github', repo: 'one/repo' } }),
      updateExtraKnownMarketplaces(settings, { name: 'two', source: { source: 'github', repo: 'two/repo' } }),
    ])

    const result = JSON.parse(fs.readFileSync(settings, 'utf8'))
    expect(result.env).toEqual({ KEEP: 'yes' })
    expect(result.extraKnownMarketplaces).toEqual({
      one: { source: 'github', repo: 'one/repo' },
      two: { source: 'github', repo: 'two/repo' },
    })
    expect(_inProcessQueueSizeForTests()).toBe(0)
  })

  it('serializes updates from independent Node processes', async () => {
    const modulePath = pathToFileURL(path.join(process.cwd(), 'lib', 'extra-known-marketplaces.ts')).href
    const run = (name: string, repo: string) => {
      const source = `import { updateExtraKnownMarketplaces } from ${JSON.stringify(modulePath)}
await updateExtraKnownMarketplaces(${JSON.stringify(settings)}, {
  name: ${JSON.stringify(name)},
  source: { source: 'github', repo: ${JSON.stringify(repo)} },
})`
      return execFileAsync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', source], {
        cwd: process.cwd(),
        windowsHide: true,
      })
    }

    await Promise.all([run('three', 'three/repo'), run('four', 'four/repo')])
    const result = JSON.parse(fs.readFileSync(settings, 'utf8'))
    expect(result.extraKnownMarketplaces).toMatchObject({
      three: { source: 'github', repo: 'three/repo' },
      four: { source: 'github', repo: 'four/repo' },
    })
  })
  it('times out instead of deleting a lock held by another writer', async () => {
    const lockPath = `${settings}.lock`
    fs.mkdirSync(lockPath)
    try {
      await expect(updateExtraKnownMarketplaces(settings, { name: 'blocked', source: {} }, { maxWaitMs: 30 }))
        .rejects.toThrow(/timed out waiting/)
      expect(fs.existsSync(lockPath)).toBe(true)
      expect(JSON.parse(fs.readFileSync(settings, 'utf8')).extraKnownMarketplaces).toEqual({})
    } finally {
      fs.rmdirSync(lockPath)
    }
  })

  it('supports delete without creating a missing marketplace map', async () => {
    fs.writeFileSync(settings, JSON.stringify({ env: { KEEP: 'yes' } }))
    await removeExtraKnownMarketplace(settings, 'missing')
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({ env: { KEEP: 'yes' } })
  })

  it('refuses to replace unreadable JSON', async () => {
    fs.writeFileSync(settings, '{"env":')
    await expect(updateSettings(settings, [{ op: 'set', keyPath: ['extraKnownMarketplaces', 'one'], value: {} }], { retries: 0 }))
      .rejects.toBeInstanceOf(UnreadableJsonError)
    expect(fs.readFileSync(settings, 'utf8')).toBe('{"env":')
  })

  it('rejects paths outside a .claude settings file', async () => {
    await expect(Promise.resolve().then(() => updateSettings(path.join(tmp, 'other.json'), [{ op: 'set', keyPath: ['x'], value: 1 }])))
      .rejects.toBeInstanceOf(InvalidSettingsPathError)
  })

  it('rejects prototype-polluting key paths', async () => {
    await expect(updateSettings(settings, [{ op: 'set', keyPath: ['__proto__', 'polluted'], value: true }]))
      .rejects.toThrow(/safe key path/)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('detects an external change before committing', async () => {
    fs.writeFileSync(settings, JSON.stringify({ before: true }))
    let externalWrite: (() => void) | undefined
    let mutatorStarted!: () => void
    const started = new Promise<void>(resolve => { mutatorStarted = resolve })
    const pending = updateJson(settings, async data => {
      data.local = true
      await new Promise<void>(resolve => { externalWrite = resolve; mutatorStarted() })
    }, { retries: 0 })
    await started
    fs.writeFileSync(settings, JSON.stringify({ external: true }))
    externalWrite?.()
    await expect(pending).rejects.toBeInstanceOf(ConcurrentModificationError)
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({ external: true })
  })
})
