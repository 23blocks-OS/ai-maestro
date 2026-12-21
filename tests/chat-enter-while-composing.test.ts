import { it, expect } from 'vitest'
import { readFileSync } from 'fs'

// An Enter that commits dictation or IME text must not send: the committed phrase came back after the clear
// and went out again at the start of the next message (2026-12-20)
it.each(['components/ChatView.tsx', 'components/MobileChatView.tsx'])('%s does not send on an Enter that commits marked text', file => {
  const src = readFileSync(file, 'utf8')
  const handler = src.slice(src.indexOf('const handleKeyDown'))
  const guard = handler.indexOf('e.nativeEvent.isComposing || e.keyCode === 229) return')
  expect(guard).toBeGreaterThan(0)
  expect(guard).toBeLessThan(handler.indexOf("e.key === 'Enter'"))
})
