/** A dialog's footer, in the last 4 lines of text: what Claude Code, Codex and Copilot end every dialog with. */
export const DIALOG_FOOTER_RE = /esc to cancel|enter to confirm|esc to exit/

/**
 * Does a dialog hold the keyboard? Its footer is its last line of text, above at most a rule or a box border.
 * Higher up it is only text on screen; Claude's usage-limit wait ("continuing automatically at 3:45pm · esc to
 * cancel") sits at the idle prompt.
 */
export function dialogFooterShown(paneText) {
  const lines = String(paneText || '').split('\n').map((l) => l.trim().toLowerCase()).filter(Boolean)
  return lines.slice(-4).some((l) => DIALOG_FOOTER_RE.test(l) && !l.includes('continuing automatically'))
}

/**
 * Parse a Claude Code permission / choice menu out of captured tmux pane text.
 *
 * Pure (no tmux, no IO) so it is unit-testable. Returns the permission-card shape
 * that chat clients render, or null when there is no complete, active menu.
 *
 * Fixes for the bug where TALL prompts silently drop option 1 (usually "Yes"):
 *  1. Anchor on the menu STRUCTURE. Find the live "1." and walk the key sequence
 *     1,2,3,… instead of trusting a fixed line window (a long tool preview pushes
 *     the menu's top line far above any slice, and option 1 is the first casualty).
 *  2. Reject a TRUNCATED parse. A real menu is 1..N with no gaps; anything else
 *     means lines were lost, so return null and let the caller retry rather than
 *     render a menu that is quietly missing "Yes".
 *  3. TRUNCATE long labels instead of dropping them. Dropping a >90-char label
 *     punched a hole in the middle of the menu that the completeness check would
 *     then reject; long AskUserQuestion choices now survive.
 * @returns {Record<string, any> | null}
 */
export function parsePermissionMenu(paneText) {
  if (!paneText) return null

  // Strip the box-drawing borders Claude Code wraps the menu in, and trailing ws.
  const lines = paneText.split('\n').map((l) =>
    l.replace(/[│┃╎╏┆┇]/g, ' ').replace(/\s+$/, ''))

  // A menu without numbers (answered with the arrow keys) is anchored on its footer, so it goes first: numbered
  // lists in the conversation above must not stop it, and it never matches a numbered menu.
  const arrows = parseArrowMenu(lines)
  if (arrows) return arrows

  // Every numbered option line, with its position in the capture.
  const optRe = /^[\s❯>▶*]*(\d+)\.\s+(.+?)\s*$/
  const optLines = []
  lines.forEach((l, idx) => {
    const m = l.match(optRe)
    if (m) optLines.push({ idx, key: m[1], label: m[2].replace(/\s+/g, ' ').trim() })
  })
  if (optLines.length < 2) return null

  // The live menu starts at the LAST "1." in view (older menus and prose lists sit
  // above it). Walk the key sequence downward, matching by KEY, so wrapped label
  // lines between options do not break the run.
  let startI = -1
  for (let i = optLines.length - 1; i >= 0; i--) {
    if (optLines[i].key === '1') { startI = i; break }
  }
  if (startI === -1) return null // no option 1 in view means the parse is truncated

  const block = [optLines[startI]]
  let expected = 2
  for (let i = startI + 1; i < optLines.length; i++) {
    const n = Number(optLines[i].key)
    if (n === 1) break // a newer menu began
    if (n === expected) { block.push(optLines[i]); expected++ }
  }

  // Guard against a gapped menu (e.g. a mangled middle option): if a numbered line
  // that is not the start of a new menu sits just below the block, the run broke.
  const lastIdx = block[block.length - 1].idx
  const trailing = optLines.find((o) => o.idx > lastIdx && o.idx - lastIdx <= 4)
  if (trailing && trailing.key !== '1') return null

  // Confirm an ACTIVE prompt: a dialog footer at the bottom of the screen (every Claude Code 2.1.x dialog: tool
  // approval, question, plan) or the ❯ selector on an option (older menus without a footer line). Phrasing alone is
  // not enough: "1. … 2. … Would you like to proceed with 1 or 2?" is the agent's own reply, not a menu.
  const near = lines.slice(Math.max(0, block[0].idx - 8)).join('\n')
  const hasSelector = /[❯▶]\s*\d+\.\s/.test(near)
  if (!dialogFooterShown(paneText) && !hasSelector) return null

  // A LIVE menu is the last thing in the pane.
  //
  // Everything above still matches a menu that scrolled out of view hours ago:
  // `near` runs from the menu to the END of the capture, so an "esc to cancel"
  // or a leftover `❯ 1.` selector anywhere below a dead menu satisfies it. With
  // a 200-line scrollback that is a near-certainty on a busy agent.
  //
  // Measured 15 Sep 2026: this resurrected a six-option question the user had
  // answered hours earlier and the conversation had moved 46 messages past. It
  // re-rendered as a live card on every reload, and the same false positive
  // deadlocked the chat by convincing sendChatMessage a permission was pending.
  //
  // The tell is simple: if the agent has SPOKEN since the menu, the menu is over.
  // Claude Code marks its own turns (● assistant, ⎿ tool result, ✻ status) and
  // echoes submitted prompts as `❯ <text>`. None of those may appear below the
  // menu block. An empty `❯` is the waiting input box and is expected.
  const CONVERSATION_AFTER = /^\s*(?:●|⎿|✻)|^\s*[❯>]\s+\S/
  const belowMenu = lines.slice(block[block.length - 1].idx + 1)
  if (belowMenu.some((l) => CONVERSATION_AFTER.test(l))) return null

  const byKey = new Map()
  for (const o of block) {
    if (!o.label) continue
    const label = o.label.length > 200 ? o.label.slice(0, 197) + '…' : o.label
    byKey.set(o.key, {
      key: o.key,
      label,
      value: /^(no|decline|cancel|don'?t)\b/i.test(label) ? 'no' : 'yes', // only a label that STARTS with a refusal: "Yes, and don't ask again" is a yes
    })
  }
  const options = Array.from(byKey.values()).sort((a, b) => Number(a.key) - Number(b.key))

  // Completeness: keys must be exactly 1..N. Reject a truncated/corrupt scrape.
  if (options.length < 2) return null
  for (let i = 0; i < options.length; i++) {
    if (Number(options[i].key) !== i + 1) return null
  }

  const qMatch = near.match(/((?:Do you want|Would you like)[^\n?]*\??|Select login method:|How do you want to sign in\?)/i)
  const question = qMatch ? qMatch[1].trim() : 'The agent is asking to run a tool'
  const card = { status: 'permission_request', message: question, description: question, options, source: 'pane' }
  // What is being approved, read from the same screen as the options (B025), so the card never shows
  // only "Do you want to proceed?"
  const dialog = readDialog(lines, block[0].idx)
  if (dialog) {
    card.screen = dialog
    if (dialog.title) card.description = dialog.title
    if (/^bash command$/i.test(dialog.header) && dialog.command) {
      card.toolName = 'Bash'
      card.toolInput = { command: dialog.command }
    }
  }
  return card
}

const ARROW_FOOTER_RE = /enter to (?:confirm|select)|esc to cancel/i
const SELECTED_RE = /^(\s*[❯▶]\s+)(\S.*)$/
const MAX_ARROW_OPTIONS = 12

/**
 * A Claude Code menu with no numbers, answered by moving the ❯ with Up/Down and pressing Enter:
 *
 *     ❯ No, don't use it
 *       Yes, trust this repository
 *
 *    enter to confirm · esc to cancel
 *
 * The footer must be one of the last two lines; the options sit directly above it (only blank lines or a rule
 * between, so nothing was said after the menu); every option starts at the column of the selected label, and exactly
 * one line carries the selector. The card has the numbered card's shape (key = position, 1-based, so a card answer
 * names an option the same way), plus answerBy: 'arrows' and selectedIndex (0-based) for the answer path.
 */
function parseArrowMenu(lines) {
  let footer = -1
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 2; i--) {
    const t = lines[i].trim()
    if (!t) continue
    seen++
    if (ARROW_FOOTER_RE.test(t) && !/continuing automatically/i.test(t)) { footer = i; break }
  }
  if (footer === -1) return null
  let last = footer - 1
  while (last >= 0 && (!lines[last].trim() || /^[─━═╌]{3,}$/.test(lines[last].trim()))) last--
  if (last < 0) return null

  // Walk up from the last option while lines are options: the selected line, or a line starting at the label column
  const col = (() => {
    for (let i = last; i >= 0 && lines[i].trim(); i--) {
      const m = lines[i].match(SELECTED_RE)
      if (m) return m[1].length
    }
    return -1
  })()
  if (col === -1) return null
  const options = []
  let selectedIndex = -1
  let first = last
  for (let i = last; i >= 0; i--) {
    const l = lines[i]
    const sel = l.match(SELECTED_RE)
    const sibling = !sel && l.trim() && l.length - l.trimStart().length === col
    if (sel && sel[1].length !== col) return null
    if (!sel && !sibling) break
    const label = (sel ? sel[2] : l.trim()).replace(/\s+/g, ' ')
    if (/^\d+\.\s/.test(label)) return null // a numbered menu (parsed, or rejected as truncated, by the numbered path)
    if (/^(?:\[[ x✔]?\]|[☐☑✔◯◉●○])\s/.test(label)) return null // a multi-select list: Enter there does not pick the row
    if (sel) { if (selectedIndex !== -1) return null; selectedIndex = i }
    options.unshift(label)
    first = i
  }
  if (selectedIndex === -1 || options.length < 2 || options.length > MAX_ARROW_OPTIONS) return null

  // The question: the last sentence ending in "?" in the text above the options, inside the dialog
  const above = []
  for (let i = first - 1; i >= 0 && i >= first - 30; i--) {
    const t = lines[i].trim()
    if (/^─{10,}$/.test(t) || /^(?:⏺|●|⎿|✻)/.test(t)) break
    if (t) above.unshift(t)
  }
  const asked = above.join(' ').match(/[^.?!]*\?/g)
  const dialog = readDialog(lines, first)
  const question = asked ? asked[asked.length - 1].trim() : (dialog?.header || 'The agent is asking you to choose')
  const card = {
    status: 'permission_request',
    message: question,
    description: question,
    options: options.map((l, i) => {
      const label = l.length > 200 ? l.slice(0, 197) + '…' : l
      return { key: String(i + 1), label, value: /^(no|decline|cancel|don'?t)\b/i.test(label) ? 'no' : 'yes' }
    }),
    answerBy: 'arrows',
    selectedIndex: selectedIndex - first,
    source: 'pane',
  }
  if (dialog) card.screen = dialog
  return card
}

/**
 * The dialog above a menu: its header ("Bash command", "Edit file", ...), the first line of its body (Claude
 * Code's description of the action) and the text in its dashed box (the command). Walks up from the menu to
 * the dialog's top border; null when there is no such dialog (a question asked in prose, a truncated capture).
 *
 *    ──────────────────
 *     Bash command
 *     Create empty file a2.txt
 *    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *     touch /work/proj/a2.txt
 *    ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 *     Do you want to proceed?
 */
function readDialog(lines, menuIdx) {
  const body = []
  let top = -1
  for (let i = menuIdx - 1; i >= 0 && i >= menuIdx - 40; i--) {
    const t = lines[i].trim()
    if (/^─{10,}$/.test(t)) { top = i; break }
    if (/^(?:⏺|●|⎿)/.test(t)) break // conversation: this is not inside a dialog
    body.unshift(t)
  }
  if (top === -1) return null
  const rows = body.filter(Boolean)
  const question = rows.findIndex((l) => /^(?:Do you want|Would you like)/i.test(l))
  const above = question === -1 ? rows : rows.slice(0, question)
  if (above.length === 0) return null
  const header = above[0]
  const isRule = (l) => /^╌{5,}$/.test(l)
  const ruleAt = above.map((l, i) => (isRule(l) ? i : -1)).filter((i) => i !== -1)
  const command = ruleAt.length >= 2 ? above.slice(ruleAt[0] + 1, ruleAt[1]).join('\n').trim() : ''
  const prose = above.slice(1).filter((l, i) => !isRule(l) && !/^Tip:/i.test(l) &&
    (ruleAt.length < 2 || i + 1 < ruleAt[0] || i + 1 > ruleAt[1]))
  return {
    header,
    title: (prose[0] || '').slice(0, 200),
    ...(command && { command: command.length > 2000 ? command.slice(0, 1997) + '…' : command }),
  }
}
