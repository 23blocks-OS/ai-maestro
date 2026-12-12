'use client'

/**
 * Which optional sidebar widgets this browser shows: the Hosts list, the activity monitor (agent signals) and the
 * get-the-app banner. Display prefs per browser, so localStorage, one key; Settings > Desktop turns them back on.
 */
import { useCallback, useSyncExternalStore } from 'react'

export const DESKTOP_WIDGETS_KEY = 'aimaestro-desktop-widgets'
export type DesktopWidget = 'hosts' | 'activity' | 'appBanner'
export type DesktopWidgets = Record<DesktopWidget, boolean>
export const DESKTOP_WIDGET_DEFAULTS: DesktopWidgets = { hosts: true, activity: true, appBanner: true }

type Store = Pick<Storage, 'getItem' | 'setItem'>

/** Parse what is stored; anything missing or unreadable is on. */
export function parseDesktopWidgets(raw: string | null): DesktopWidgets {
  try {
    const saved = raw ? JSON.parse(raw) : {}
    const out = { ...DESKTOP_WIDGET_DEFAULTS }
    for (const k of Object.keys(out) as DesktopWidget[]) if (typeof saved?.[k] === 'boolean') out[k] = saved[k]
    return out
  } catch { return { ...DESKTOP_WIDGET_DEFAULTS } }
}

export function writeDesktopWidget(store: Store, widget: DesktopWidget, shown: boolean): DesktopWidgets {
  const next = { ...parseDesktopWidgets(store.getItem(DESKTOP_WIDGETS_KEY)), [widget]: shown }
  store.setItem(DESKTOP_WIDGETS_KEY, JSON.stringify(next))
  return next
}

const listeners = new Set<() => void>()
let cachedRaw: string | null | undefined
let cached = DESKTOP_WIDGET_DEFAULTS

function readRaw(): string | null {
  try { return localStorage.getItem(DESKTOP_WIDGETS_KEY) } catch { return null }
}
function getSnapshot(): DesktopWidgets {
  const raw = readRaw()
  if (raw !== cachedRaw) { cachedRaw = raw; cached = parseDesktopWidgets(raw) }
  return cached
}
function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => { if (e.key === DESKTOP_WIDGETS_KEY || e.key === null) cb() }
  window.addEventListener('storage', onStorage)
  return () => { listeners.delete(cb); window.removeEventListener('storage', onStorage) }
}

export function useDesktopWidgets() {
  const widgets = useSyncExternalStore(subscribe, getSnapshot, () => DESKTOP_WIDGET_DEFAULTS)
  const setShown = useCallback((widget: DesktopWidget, shown: boolean) => {
    try { writeDesktopWidget(localStorage, widget, shown) } catch { /* storage blocked: nothing to save */ }
    listeners.forEach(l => l())
  }, [])
  return { widgets, setShown }
}
