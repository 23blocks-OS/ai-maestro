/** host.ui.faceScript() (lib/face-script.mjs): AI Maestro builds its own face for modules' pages, with the page's React */
import { describe, it, expect } from 'vitest'
import vm from 'vm'
import { faceScript } from '@/lib/face-script.mjs'

describe('the face script', () => {
  it('builds once, leaves React to the page, and sets window.AIMaestroFace.mountFace', async () => {
    const js = (await faceScript()).toString()
    expect(await faceScript()).toBe(await faceScript())
    expect(js).not.toMatch(/__SECRET_INTERNALS|react\.production/)
    const React = { createElement: () => null, useEffect() {}, useRef: () => ({}), useState: (v: unknown) => [v, () => {}], useMemo: (f: () => unknown) => f(), useCallback: (f: unknown) => f }
    const ctx = vm.createContext({ window: { React, ReactDOM: {} }, React, ReactDOM: {} })
    vm.runInContext(js, ctx)
    expect(typeof (ctx as any).AIMaestroFace.mountFace).toBe('function')
  }, 30_000)
})
