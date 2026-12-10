/** F144: what the dashboard adds to an HTML canvas page, and the address that opens one page alone. */
import { describe, it, expect } from 'vitest'
import { injectScript, downloadablePage, canvasLink, canvasHost, printHeight, pickedPart, MAX_PRINT_HEIGHT, BRIDGE_SCRIPT } from '@/lib/canvas-page'

describe('a script added to a page', () => {
  it('comes before the scripts of the page, and keeps the doctype first', () => {
    const tag = '<script>X</script>'
    expect(injectScript('<!DOCTYPE html><html><head lang="en"><title>a</title>', 'X')).toBe(`<!DOCTYPE html><html><head lang="en">${tag}<title>a</title>`)
    expect(injectScript('<!doctype html>\n<p>a</p>', 'X')).toBe(`<!doctype html>${tag}\n<p>a</p>`)
    expect(injectScript('<header>a</header>', 'X')).toBe(`${tag}<header>a</header>`)
  })

  it('keeps a $ as it is', () => {
    expect(injectScript('<head>', "a('$&')")).toBe("<head><script>a('$&')</script>")
  })

  it('is valid, and does not end its own tag', () => {
    expect(() => new Function(BRIDGE_SCRIPT)).not.toThrow()
    expect(BRIDGE_SCRIPT).not.toContain('</script')
  })
})

it('a downloaded page has a maestro that does nothing', () => {
  const script = downloadablePage('<p>a</p>').match(/<script>(.*)<\/script>/)![1]
  const window: any = {}
  new Function('window', script)(window)
  expect(() => window.maestro.send('approve')).not.toThrow()
})

describe('the address of one page', () => {
  it('carries ids and the path', () => {
    expect(canvasLink('agent-1', 'mac-mini', 'reports/q1 & q2.html')).toBe('/canvas?agent=agent-1&host=mac-mini&file=reports%2Fq1+%26+q2.html')
    expect(canvasLink('agent-1', undefined, 'a.html')).toBe('/canvas?agent=agent-1&file=a.html')
  })

  it('finds a host by id or alias, and nothing else', () => {
    const hosts = [{ id: 'mac-mini', url: 'http://10.0.0.5:23000' }, { id: 'laptop', url: 'x', aliases: ['Laptop-Old'] }]
    expect(canvasHost(hosts, 'MAC-mini')).toBe(hosts[0])
    expect(canvasHost(hosts, 'laptop-old')).toBe(hosts[1])
    expect(canvasHost(hosts, 'http://evil.example')).toBeUndefined()
  })
})

it('the height a page reports is checked', () => {
  expect(printHeight(1200.4)).toBe(1201)
  expect(printHeight(9e9)).toBe(MAX_PRINT_HEIGHT)
  for (const bad of [0, -1, NaN, '1200', null, {}]) expect(printHeight(bad)).toBeNull()
})

it('a picked part is cut to its limits, whatever the page reports', () => {
  expect(pickedPart({ element: 'td.total', text: '$3,900' })).toEqual({ element: 'td.total', text: '$3,900' })
  const part = pickedPart({ element: 'a'.repeat(400), text: 'b'.repeat(600) })
  expect([part.element.length, part.text.length]).toEqual([300, 500])
  expect(pickedPart({ text: 5 })).toEqual({ element: '', text: '5' })
})
