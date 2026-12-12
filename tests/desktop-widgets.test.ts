import { describe, it, expect } from 'vitest'
import { DESKTOP_WIDGETS_KEY, parseDesktopWidgets, writeDesktopWidget } from '@/hooks/useDesktopWidgets'

function memoryStore() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
}

describe('desktop widgets prefs', () => {
  it('shows every widget by default, and on junk', () => {
    const all = { hosts: true, activity: true, appBanner: true }
    expect(parseDesktopWidgets(null)).toEqual(all)
    expect(parseDesktopWidgets('not json')).toEqual(all)
    expect(parseDesktopWidgets('{"hosts":"no","other":false}')).toEqual(all)
  })

  it('keeps a closed widget closed and leaves the others alone', () => {
    const store = memoryStore()
    writeDesktopWidget(store, 'activity', false)
    writeDesktopWidget(store, 'appBanner', false)
    expect(parseDesktopWidgets(store.getItem(DESKTOP_WIDGETS_KEY))).toEqual({ hosts: true, activity: false, appBanner: false })
    writeDesktopWidget(store, 'activity', true)
    expect(parseDesktopWidgets(store.getItem(DESKTOP_WIDGETS_KEY))).toEqual({ hosts: true, activity: true, appBanner: false })
  })
})
