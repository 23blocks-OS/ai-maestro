import { describe, it, expect, vi, afterEach } from 'vitest'
import { copyText } from '@/lib/copy-text'

function page(clipboard: unknown, copied: boolean) {
  const ta = { value: '', style: {}, select: vi.fn(), remove: vi.fn() }
  const focused = { focus: vi.fn() }
  const execCommand = vi.fn(() => copied)
  vi.stubGlobal('navigator', { clipboard })
  vi.stubGlobal('document', { activeElement: focused, createElement: () => ta, body: { appendChild: vi.fn() }, execCommand })
  return { ta, focused, execCommand }
}
afterEach(() => vi.unstubAllGlobals())

describe('copyText', () => {
  it('uses the clipboard API when there is one', async () => {
    const writeText = vi.fn(async () => {})
    const { execCommand } = page({ writeText }, true)
    await copyText('hello')
    expect(writeText).toHaveBeenCalledWith('hello')
    expect(execCommand).not.toHaveBeenCalled()
  })
  it('copies on plain http, where there is none, and gives the focus back', async () => {
    const { ta, focused, execCommand } = page(undefined, true)
    await copyText('hello')
    expect(ta.value).toBe('hello')
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(ta.remove).toHaveBeenCalled()
    expect(focused.focus).toHaveBeenCalled()
  })
  it('says so when the browser refuses', async () => {
    page(undefined, false)
    await expect(copyText('hello')).rejects.toThrow()
  })
})
