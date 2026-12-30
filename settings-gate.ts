/** A narrow, validated mutation gate for Claude settings files. */
import { basename, dirname, resolve } from 'path'
import { updateJson, type JsonLockOptions, type UpdateJsonResult } from './json-io'

export type { JsonLockOptions } from './json-io'

export type SettingsOp =
  | { op: 'set'; keyPath: string[]; value: unknown }
  | { op: 'delete'; keyPath: string[] }

export class InvalidSettingsPathError extends Error {
  constructor(public readonly rawPath: string, reason: string) {
    super(`refusing to edit ${rawPath}: ${reason}`)
    this.name = 'InvalidSettingsPathError'
  }
}

const ALLOWED_FILES = new Set(['settings.json', 'settings.local.json'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function resolveSettingsPath(rawPath: string): string {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new InvalidSettingsPathError(String(rawPath), 'a non-empty path is required')
  }
  const filePath = resolve(rawPath)
  if (!ALLOWED_FILES.has(basename(filePath))) {
    throw new InvalidSettingsPathError(rawPath, 'only settings.json and settings.local.json are allowed')
  }
  if (basename(dirname(filePath)) !== '.claude') {
    throw new InvalidSettingsPathError(rawPath, 'the file must be directly inside a .claude directory')
  }
  return filePath
}

function validateKeyPath(keyPath: string[]): void {
  if (!Array.isArray(keyPath) || keyPath.length === 0 || keyPath.some(key => !key || FORBIDDEN_KEYS.has(key))) {
    throw new TypeError('settings operations require a non-empty safe key path')
  }
}

function walkToParent(root: Record<string, unknown>, keyPath: string[], create: boolean): Record<string, unknown> | null {
  let cursor: Record<string, unknown> = root
  for (const key of keyPath.slice(0, -1)) {
    const current = cursor[key]
    if (current === undefined) {
      if (!create) return null
      cursor[key] = {}
    } else if (current === null || typeof current !== 'object' || Array.isArray(current)) {
      if (!create) return null
      cursor[key] = {}
    }
    cursor = cursor[key] as Record<string, unknown>
  }
  return cursor
}

export function applySettingsOps(data: Record<string, unknown>, ops: SettingsOp[]): void {
  if (!Array.isArray(ops) || ops.length === 0) throw new TypeError('at least one settings operation is required')
  for (const operation of ops) {
    validateKeyPath(operation.keyPath)
    const parent = walkToParent(data, operation.keyPath, operation.op === 'set')
    if (!parent) continue
    const key = operation.keyPath[operation.keyPath.length - 1]
    if (operation.op === 'set') parent[key] = structuredClone(operation.value)
    else delete parent[key]
  }
}

export function updateSettings(
  settingsPath: string,
  ops: SettingsOp[],
  options: JsonLockOptions = {},
): Promise<UpdateJsonResult> {
  const filePath = resolveSettingsPath(settingsPath)
  return updateJson(filePath, data => applySettingsOps(data, ops), {
    createIfMissing: true,
    ...options,
  })
}
