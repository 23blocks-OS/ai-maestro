import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Run the hook without React: refs persist, effects run once, state setters do nothing
vi.mock('react', () => ({
  useState: (v: unknown) => [v, () => {}],
  useRef: (v: unknown) => ({ current: v }),
  useCallback: (fn: unknown) => fn,
  useEffect: (fn: () => void) => { fn() },
}))

describe('useHosts while the server is down', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

  it('keeps one retry chain, so requests stay at the back-off rate', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('down') })
    vi.stubGlobal('fetch', fetchMock)
    const { useHosts } = await import('../hooks/useHosts')
    useHosts()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    // One chain capped at 15 s is about 40 requests in 10 minutes; a chain per 30 s tick was hundreds
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(50)
  })
})
