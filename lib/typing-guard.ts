/**
 * May automatic text (a message notice, a schedule, a board instruction) be typed into this pane now? (B055, B053)
 * A person's unfinished line would be sent with it, and an open question would take it as the answer.
 * When the pane cannot be read the answer is yes: a reader that fails must not make an agent deaf.
 * Call it inside withPaneLock, just before typing. docs/DESIGN-TYPING-GUARD.md
 */
import { getRuntime } from '@/lib/agent-runtime'
import { paneShowsPermission, paneShowsQuestion } from '@/lib/chat-verify.mjs'
import { stripDimPlaceholder } from '@/lib/pane-readback.mjs'

export const DRAFT_REASON = 'there is unsent text in its terminal'
export const QUESTION_REASON = 'it is waiting for an answer in its terminal'

const RULE = /^\s*─{5,}/
// The text cursor drawn as an inverse character over the first letter of the dim hint: not typed text
const CURSOR_ON_HINT = /\x1b\[7m.\x1b\[(?:0|27)m(?=\x1b\[2m)/g

/**
 * Claude Code's input box holds typed text. The box is what sits between the last two rules of the pane and starts
 * with its prompt; any other shape is "cannot tell", so false. `pane` is a capture with escapes (-e).
 */
export function inputBoxHoldsText(pane: string): boolean {
  const lines = stripDimPlaceholder(pane.replace(CURSOR_ON_HINT, '')).split('\n')
  const bottom = lines.findLastIndex((l) => RULE.test(l))
  const top = lines.slice(0, Math.max(bottom, 0)).findLastIndex((l) => RULE.test(l))
  if (top < 0) return false
  const box = lines.slice(top + 1, bottom).join('\n').trim()
  return /^[❯!]/.test(box) && box !== '❯' && box !== '!'
}

/** Why automatic text must not go into this pane now, or null. `pane` is a capture with escapes (-e). */
export function typingHold(pane: string, program?: string): string | null {
  const plain = stripDimPlaceholder(pane)
  if (paneShowsPermission(plain, program) || paneShowsQuestion(plain)) return QUESTION_REASON
  return inputBoxHoldsText(pane) ? DRAFT_REASON : null
}

/** The same, for a live session. AIM_TYPING_GUARD=off turns it off. */
export async function typingHoldFor(sessionName: string, program?: string): Promise<string | null> {
  if (process.env.AIM_TYPING_GUARD === 'off') return null
  try {
    return typingHold(await getRuntime().capturePaneRaw(sessionName, 60), program)
  } catch {
    return null
  }
}
