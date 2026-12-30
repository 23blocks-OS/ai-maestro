/** Single-owner updates for Claude Code's extraKnownMarketplaces setting. */
import { homedir } from 'os'
import { join } from 'path'
import { updateSettings, type JsonLockOptions } from './settings-gate'

export interface ExtraKnownMarketplace {
  name: string
  source: unknown
}

export function updateExtraKnownMarketplaces(
  settingsPath: string = join(homedir(), '.claude', 'settings.json'),
  marketplace: ExtraKnownMarketplace,
  options: JsonLockOptions = {},
) {
  if (!marketplace || !marketplace.name || typeof marketplace.name !== 'string') {
    throw new TypeError('marketplace.name is required')
  }
  return updateSettings(settingsPath, [{
    op: 'set',
    keyPath: ['extraKnownMarketplaces', marketplace.name],
    value: marketplace.source,
  }], options)
}

export function removeExtraKnownMarketplace(
  settingsPath: string = join(homedir(), '.claude', 'settings.json'),
  name: string,
  options: JsonLockOptions = {},
) {
  if (!name) throw new TypeError('marketplace name is required')
  return updateSettings(settingsPath, [{
    op: 'delete',
    keyPath: ['extraKnownMarketplaces', name],
  }], options)
}
