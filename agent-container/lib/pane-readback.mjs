/**
 * Reading a TUI pane: did our text get SUBMITTED, or is it just sitting there?
 *
 * ONE implementation, imported by both the TypeScript services and server.mjs.
 *
 * It lived in lib/notification-service.ts and was therefore unavailable to
 * server.mjs — which is the file the chat UI actually calls. So the chat sent
 * text and reported success without ever checking, for months, while a complete
 * verification routine sat one directory away. Duplicated logic that drifts is
 * the single most expensive pattern in this codebase; this module exists so
 * there is nothing to duplicate.
 */

/**
 * A line that is the agent's input prompt, after stripping the box-drawing
 * chrome TUIs wrap it in (`│ > `, `╭─`, and friends).
 *
 * Matches Claude Code and Codex (`>`), fish/starship prompts (`❯`), and a bare
 * shell (`$`, `%`). Deliberately loose: a false positive costs one unnecessary
 * resend, a false negative costs a lost message.
 */
// `⏵⏵ auto mode on` is Claude Code's mode footer BELOW the input box, never a prompt: matching it put the box on the
// accepted side, so text stuck in the box read as submitted
export const INPUT_PROMPT_LINE = /^[\s│┃|╎┆:]*(?:[>❯$%]|⏵(?!⏵))\s?/

/**
 * Claude Code renders your PREVIOUS prompt dim inside an EMPTY input box as a
 * hint. In a plain `capture-pane -p` it is indistinguishable from text you
 * typed — it cost two wrong diagnoses during one live debugging session on
 * 15 Sep 2026. Only `capture-pane -e` separates them, via SGR dim.
 */
const SGR_DIM_RUN = /\x1b\[2m[\s\S]*?(?:\x1b\[(?:0|22)m|$)/g
const SGR_ANY = /\x1b\[[0-9;]*m/g

// Claude Code 2.1.35x draws the hint in grey, not dim. Only grey right after the prompt sign is a hint: typed text has
// the default colour, and the echo of a sent prompt has a background or its own colour. The first letter can sit
// under the cursor (inverse).
const GREY = '\\x1b\\[38;(?:5;2(?:3[5-9]|4\\d)|2;([5-9]\\d|1\\d\\d);\\N;\\N)m'
const GREY_HINT = new RegExp(
  '(❯[ \\u00a0])(?:\\x1b\\[7m.\\x1b\\[(?:0|27)m)?' + GREY.replace(/\\N/g, '\\2') + '[^\\x1b]*' +
  '(?:(?:\\x1b\\[39m)?\\n(?:\\x1b\\[39m)?[ \\u00a0]{2}' + GREY.replace(/\\N/g, '\\3') + '[^\\x1b]*)*', 'g')

export function stripDimPlaceholder(paneWithEscapes) {
  return String(paneWithEscapes || '')
    .replace(SGR_DIM_RUN, '')
    .replace(GREY_HINT, (hint, prompt) => prompt + hint.replace(/[^\n]/g, ''))
    .replace(SGR_ANY, '')
}

/**
 * Split a pane into what the agent has ACCEPTED and what is still in its input
 * box. The input box is the tail of the pane from its last prompt line onward.
 */
export function splitPaneAtInput(pane) {
  const lines = String(pane || '').split('\n')
  let promptAt = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (INPUT_PROMPT_LINE.test(lines[i])) { promptAt = i; break }
  }
  if (promptAt === -1) return { accepted: pane, input: '' }
  return {
    accepted: lines.slice(0, promptAt).join('\n'),
    input: lines.slice(promptAt).join('\n'),
  }
}

/** Whitespace-insensitive: a TUI wraps long text mid-token across lines. */
function paneContains(pane, needle) {
  const strip = (s) => String(s || '').replace(/\s+/g, '')
  const n = strip(needle)
  return n.length > 0 && (strip(pane).includes(n) || strip(stripLineChrome(pane)).includes(n))
}

/**
 * Copilot CLI draws a right-hand border on every transcript line and a right-aligned
 * time (`11:40`) on the first line of a prompt echo. Once whitespace is removed those
 * sit between the lines of a multi-line or wrapped message, so it is never contiguous
 * and a submitted prompt looked unsent (the retry then delivered it twice). Compared
 * second, so tools that draw no such chrome behave exactly as before.
 */
function stripLineChrome(pane) {
  return String(pane || '')
    .split('\n')
    .map((line) => line
      .replace(/\s*[┃│]\s*$/, '')
      .replace(/\s{2,}\d{1,2}:\d{2}(?:\s?[AaPp][Mm])?\s*$/, ''))
    .join('\n')
}

/**
 * Proof of SUBMISSION, not merely of presence. The needle must appear ABOVE the
 * input box: a TUI echoes a submitted prompt into the transcript above its
 * input, so "above" is what submission looks like and "in the box" is what a
 * lost Enter looks like.
 */
export function paneSubmitted(pane, needle) {
  return paneContains(splitPaneAtInput(pane).accepted, needle)
}

/**
 * Looser proof for a message the TUI does not echo whole: the first line (at least 12
 * characters of it) appears above the input box. Claude Code collapses a large or
 * multi-line paste to `[Pasted text #1 +N lines]` and a long echo can scroll out of
 * the visible pane, so the whole message never matches although it was submitted
 * (#663: the retry then delivered it twice).
 */
export function paneSubmittedPrefix(pane, needle) {
  const first = String(needle || '').split('\n').map((l) => l.trim()).find(Boolean) || ''
  if (first.replace(/\s+/g, '').length < 12) return false
  return paneContains(splitPaneAtInput(pane).accepted, first)
}

/**
 * How many times the message (its first line when that is long enough, as paneSubmittedPrefix) already sits
 * above the input box. A schedule sends the same text every run, so the last run's echo can still be on screen:
 * proof of a new submission is a count higher than before the send (B030 review).
 */
export function countEchoes(pane, needle) {
  const strip = (s) => String(s || '').replace(/\s+/g, '')
  const first = String(needle || '').split('\n').map((l) => l.trim()).find(Boolean) || ''
  const n = strip(first).length >= 12 ? strip(first) : strip(needle)
  if (!n) return 0
  const hay = strip(stripLineChrome(splitPaneAtInput(pane).accepted))
  let count = 0
  for (let i = hay.indexOf(n); i !== -1; i = hay.indexOf(n, i + n.length)) count++
  return count
}

/**
 * The input box is there and holds nothing. After a delivery that is neither echoed nor
 * staged, an empty box means the Enter went through. A dialog holding the keyboard does
 * not look like this: its selected option (`❯ 1. Yes`) is a non-empty prompt line, and a
 * pane with no prompt line at all is not empty, it is unknown.
 */
export function paneInputEmpty(pane) {
  const lines = String(pane || '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!INPUT_PROMPT_LINE.test(lines[i])) continue
    const content = lines[i].replace(INPUT_PROMPT_LINE, '').replace(/[\s│┃|╎┆╭╮╰╯─]/g, '')
    return content === ''
  }
  return false
}

/**
 * The agent's TUI has drawn its input box: a prompt line (`❯` or `>`) with a rule of box-drawing characters
 * right above it, near the bottom of the pane. Claude Code draws this once it reads keys. Before that the pane
 * holds the shell's echo of the launch line and the program's startup output; text typed then is echoed by the
 * terminal (so a readback can find it) but the program may never take it as a prompt.
 * A shell prompt (`$`, `%`) never counts, and a quoted `> line` far up in the transcript is not the box.
 */
export function paneTuiReady(pane) {
  const lines = String(pane || '').split('\n').filter((l) => l.trim())
  const from = Math.max(1, lines.length - 12)
  for (let i = lines.length - 1; i >= from; i--) {
    if (!INPUT_PROMPT_LINE.test(lines[i])) continue
    const glyph = lines[i].replace(/^[\s│┃|╎┆:]*/, '').charAt(0)
    if (glyph !== '❯' && glyph !== '>') continue
    if (/[─━]{8,}/.test(lines[i - 1])) return true
  }
  return false
}

/** Our text is in the input box, unsubmitted — positive evidence of failure. */
export function paneStaged(pane, needle) {
  return paneContains(splitPaneAtInput(pane).input, needle)
}

/**
 * How to clear a TUI input box.
 *
 * NOT `C-u`. That was the clear key here for months and is a no-op in Claude
 * Code's input — verified by hand on a live agent: a staged line survived two
 * `C-u` and an `Escape`, and only backspace removed characters. A clear that
 * does not clear makes a retry WORSE than no retry, because the retype appends
 * to whatever is already staged.
 */
export function clearInputKeys(stagedLength) {
  return { key: 'BSpace', repeat: Math.min(2000, Math.max(16, (stagedLength || 0) + 16)) }
}

// The rule that closes an input box (`────`, `╰────╯`), or Claude Code's mode footer when no rule is drawn above it
const BOX_END_LINE = /^\s*(?:[╰└]?[─━]{8,}|⏵⏵)/

/** The input region cut at the line that closes the box; all of it when nothing does (a shell). */
function boxOnly(input) {
  const lines = String(input || '').split('\n')
  const end = lines.findIndex((line, i) => i > 0 && BOX_END_LINE.test(line))
  return end === -1 ? input : lines.slice(0, end).join('\n')
}

/** What is typed in the input box, without its prompt sign, borders and line wraps. */
function boxText(pane) {
  return stripLineChrome(boxOnly(splitPaneAtInput(pane).input))
    .split('\n')
    .map((line, i) => (i === 0 ? line.replace(INPUT_PROMPT_LINE, '') : line))
    .join('\n')
    .replace(/[│┃|╎┆╭╮╰╯─]/g, '')
    .replace(/\s+/g, '')
}

/** The input box holds exactly `message`, which we typed: not one character of a person's. */
export function boxHoldsOnly(pane, message) {
  const ours = String(message || '').replace(/[│┃|╎┆╭╮╰╯─]/g, '').replace(/\s+/g, '')
  return ours.length > 0 && boxText(pane) === ours
}

/**
 * How to clear OUR text out of the input box without touching a person's.
 *
 * `clearInputKeys` presses backspace length + 16 times. That is right when the box held
 * only our text (the extra presses land on nothing). When someone had already typed in
 * the box, our text sits at the END of theirs, and the same count also eats up to 16 of
 * their characters (B015). So look at the box: if anything besides our message is in it,
 * delete exactly our message, counted in characters as the TUI counts them (code points,
 * not UTF-16 units).
 *
 * A multi-line message may have been folded by the TUI into one `[Pasted text #1 +N lines]`
 * token, so its length says nothing about how many presses remove it. When a person's text
 * is also in the box, `repeat` is 0: do not clear, do not guess.
 *
 * Only the box is looked at: what a TUI draws under it (Claude Code's mode footer, a status
 * line) was not typed by anyone. Counted as input it read as a person's text next to ours, so
 * staged text of more than one line was never cleared and retyped.
 *
 * @param pane    capture of the pane where `message` was seen staged
 * @param message the text we typed
 * @returns {{key: string, repeat: number, preexisting: boolean}}
 */
export function clearInputPlan(pane, message) {
  const strip = (v) => String(v || '').replace(/\s+/g, '')
  const all = boxText(pane)
  const ours = strip(message)
  const at = ours ? all.indexOf(ours) : -1
  const preexisting = at !== -1 && (all.slice(0, at) + all.slice(at + ours.length)).length > 0
  if (!preexisting) {
    return { ...clearInputKeys(message ? [...message].length : 0), preexisting: false }
  }
  const multiline = /[\r\n]/.test(String(message))
  return { key: 'BSpace', repeat: multiline ? 0 : [...String(message)].length, preexisting: true }
}
