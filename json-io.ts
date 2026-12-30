/**
 * Locked, atomic read-modify-write helpers for Claude settings-shaped JSON files.
 *
 * A settings update must be one operation: reading a file, changing a field, and writing the
 * result in separate calls lets concurrent agents silently overwrite each other's changes.
 * This module serializes writers in-process and uses a directory lock for other processes.
 */
import { readFile, mkdir, rmdir } from 'fs/promises'
import { AsyncLocalStorage } from 'async_hooks'
import { dirname, resolve } from 'path'
import { writeFileAtomicSync } from './atomic-write.mjs'

export type JsonRead =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: 'missing' | 'unreadable'; error?: string }

export interface JsonLockOptions {
  maxWaitMs?: number
  retries?: number
  createIfMissing?: boolean
}

export interface UpdateJsonResult {
  changed: boolean
  attempts: number
}

export class UnreadableJsonError extends Error {
  constructor(public readonly filePath: string, reason: string) {
    super(`${filePath} exists but is not a readable JSON object (${reason})`)
    this.name = 'UnreadableJsonError'
  }
}

export class ConcurrentModificationError extends Error {
  constructor(public readonly filePath: string, public readonly attempts: number) {
    super(`${filePath} changed concurrently too many times; refusing to overwrite it`)
    this.name = 'ConcurrentModificationError'
  }
}

const DEFAULT_MAX_WAIT_MS = 20_000
const POLL_MS = 25
const queues = new Map<string, Promise<void>>()
const heldLocks = new AsyncLocalStorage<Set<string>>()

export function _inProcessQueueSizeForTests(): number {
  return queues.size
}

function parseObject(filePath: string, raw: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    throw new UnreadableJsonError(filePath, error instanceof Error ? error.message : String(error))
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new UnreadableJsonError(filePath, 'the JSON root is not an object')
  }
  return value as Record<string, unknown>
}

export async function readJson(filePath: string): Promise<JsonRead> {
  try {
    return { ok: true, data: parseObject(filePath, await readFile(filePath, 'utf8')) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { ok: false, reason: 'missing' }
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: 'unreadable', error: message }
  }
}

export async function loadJsonSafe(filePath: string): Promise<Record<string, unknown>> {
  const result = await readJson(filePath)
  return result.ok ? result.data : {}
}

async function acquireLock(filePath: string, options: JsonLockOptions): Promise<() => Promise<void>> {
  const lockPath = `${filePath}.lock`
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS
  await mkdir(dirname(filePath), { recursive: true })
  const started = Date.now()

  while (true) {
    try {
      await mkdir(lockPath)
      // The directory is intentionally empty: rmdir on release cannot recursively
      // delete a lock acquired later by another process. Never reap by age alone;
      // a slow but live writer must not lose ownership of its critical section.
      return async () => { await rmdir(lockPath) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') throw error
      if (Date.now() - started >= maxWaitMs) {
        throw new Error(`timed out waiting for ${lockPath}`)
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, POLL_MS))
    }
  }
}

export async function withJsonLock<T>(
  filePath: string,
  fn: () => Promise<T>,
  options: JsonLockOptions = {},
): Promise<T> {
  const canonicalPath = resolve(filePath)
  const held = heldLocks.getStore()
  if (held?.has(canonicalPath)) return fn()

  const previous = queues.get(canonicalPath) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  queues.set(canonicalPath, current)

  try {
    await previous.catch(() => undefined)
    const unlock = await acquireLock(canonicalPath, options)
    try {
      const nextHeld = new Set(held ?? [])
      nextHeld.add(canonicalPath)
      return await heldLocks.run(nextHeld, fn)
    } finally {
      await unlock()
    }
  } finally {
    release()
    if (queues.get(canonicalPath) === current) queues.delete(canonicalPath)
  }
}

/**
 * Mutate one JSON object while holding the file lock. The mutator must mutate the supplied object
 * in place and return void. The final byte comparison detects writers that do not participate in
 * this lock (for example Claude Code itself) and retries from a fresh read instead of clobbering
 * their change.
 */
export async function updateJson(
  filePath: string,
  mutator: (data: Record<string, unknown>) => void | Promise<void>,
  options: JsonLockOptions = {},
): Promise<UpdateJsonResult> {
  const retries = Math.max(0, options.retries ?? 3)
  let attempts = 0

  return withJsonLock(filePath, async () => {
    while (attempts <= retries) {
      attempts++
      let before: string | null = null
      try {
        before = await readFile(filePath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
        if (!options.createIfMissing) throw new Error(`${filePath} does not exist`)
      }

      let base: Record<string, unknown>
      try {
        base = before === null ? {} : parseObject(filePath, before)
      } catch (error) {
        if (!(error instanceof UnreadableJsonError) || attempts > retries) throw error
        await new Promise(resolve => setTimeout(resolve, attempts * 50))
        continue
      }

      const data = structuredClone(base)
      const returned = await mutator(data)
      if (returned !== undefined) {
        throw new TypeError('updateJson mutators must mutate in place and return void')
      }
      const serialized = `${JSON.stringify(data, null, 2)}\n`
      if (before !== null && serialized === before) return { changed: false, attempts }

      let current: string | null = null
      try { current = await readFile(filePath, 'utf8') } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
      }
      if (current !== before) {
        if (attempts > retries) throw new ConcurrentModificationError(filePath, attempts)
        continue
      }

      writeFileAtomicSync(filePath, serialized)
      return { changed: true, attempts }
    }
    throw new ConcurrentModificationError(filePath, attempts)
  }, options)
}
