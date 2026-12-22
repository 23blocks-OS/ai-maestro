/**
 * Prove a message was SUBMITTED to a TUI pane, and recover once if it was not.
 *
 * ONE implementation, used by both send paths:
 *
 *   - `server.mjs sendChatMessage`            — what the chat UI calls
 *   - `services/agents-chat-service.ts`       — what the REST endpoint calls
 *
 * The two wrappers stay separate on purpose: one resolves an agent from the
 * registry and guards against a bare shell, the other handles tmux copy-mode and
 * the permission cache. Different inputs, different concerns. What was duplicated
 * is *this* — the poll/detect/clear/retype loop, written twice on 15 Sep 2026 and
 * therefore fixable in only one of them at a time.
 *
 * Delivery is injected rather than assumed. The chat path pastes through a tmux
 * buffer (handles newlines and quoting for free); the service path types with
 * send-keys through the runtime abstraction that its tests mock. Both are
 * legitimate, so the shared part is the proof, not the typing.
 */

import { paneSubmitted, paneSubmittedPrefix, paneStaged, paneInputEmpty, stripDimPlaceholder, clearInputPlan, countEchoes, boxHoldsOnly } from './pane-readback.mjs'
import { approvalKindForProgram, parseApprovalForProgram } from './pane-approval.mjs'
import { parsePermissionMenu, dialogFooterShown } from './pane-permission.mjs'
import { loginCardFromPane } from './pane-login.mjs'

/** ~3s per attempt: a TUI can take a moment to echo a submitted prompt. */
export const VERIFY_POLLS = 12
export const POLL_INTERVAL_MS = 250
/** One retry. If a dialog is holding the keyboard, a third attempt will not help. */
export const MAX_SENDS = 2

export const NOT_SUBMITTED_MESSAGE =
  "Your message reached the agent's input box but was never submitted — something in " +
  'the terminal is holding the keyboard, usually a prompt or dialog waiting for an ' +
  "answer. Open this agent's terminal, clear whatever is waiting, and send again."

export const BARE_SHELL_MESSAGE =
  'The agent\'s session is sitting at a shell prompt — no agent program is running in it, ' +
  'so this message would be executed as shell commands instead of read. ' +
  'Wake the agent (or start its program in the Terminal tab). ' +
  'If waking does not help, the configured program is probably not installed or not on PATH ' +
  'in that session — check the Terminal tab and try running it by hand.'

export const PERMISSION_PENDING_MESSAGE = 'Agent is waiting for permission approval. Approve or deny the pending action first.'

export const CARD_CHANGED_MESSAGE = "The question on the agent's screen changed before your answer arrived, so the key was not sent. Look at the new question."

/**
 * Which question a card answers, so an answer tapped on an old card (a second device, a late tap) is not pressed
 * into the next question. A card with a menu is that menu (its text and options, as read from the pane); a card
 * without one (Claude Code's observed request) is the hook's request, whose updatedAt is new for each request.
 */
export function cardIdentity(hookState, card) {
  return menuIdentity(card) ?? requestIdentity(hookState)
}
function menuIdentity(card) {
  if (!card?.options?.length) return null
  // Only what the pane gives (cardWithPaneMenu keeps message, screen and options as read), so the card and the
  // answer check name the same question the same way.
  // shortcut: two questions with the same text and options (the same command twice; a tall Claude dialog whose
  // command scrolled out of view) look the same, and a late tap answers the second; use the transcript's
  // tool_use id if that ever matters.
  const text = [card.message, card.screen?.title, card.screen?.command, card.screen?.header, ...card.options.map((o) => `${o.key}${o.label}`)]
    .join('\n').replace(/\s+/g, '')
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return `p:${h.toString(36)}`
}
function requestIdentity(hookState) {
  return hookState?.observed && hookState.status === 'permission_request' && hookState.updatedAt ? `h:${hookState.updatedAt}` : null
}

/**
 * May an answer to the card `cardId` be pressed now? The question on screen is the menu read from the pane, or
 * the hook's current request. Refused only when one of them is known and neither is the card's: an old client
 * (no cardId) or a screen that tells nothing is left to answerKeyAllowed.
 */
export function cardStillCurrent(cardId, hookState, paneCard) {
  if (!cardId) return true
  const now = [menuIdentity(paneCard), requestIdentity(hookState)].filter(Boolean)
  return now.length === 0 || now.includes(cardId)
}

export const QUESTION_PENDING_MESSAGE = 'The agent is waiting for an answer in its terminal, and this text would be taken as that answer. Answer it first, then send again.'

/**
 * Does a question or picker hold the keyboard? By the footer it ends with, in the last two lines only: the same words
 * higher up are conversation, and a narrow pane wraps the footer.
 */
export function paneShowsQuestion(paneText) {
  const footer = String(paneText || '').split('\n').map(l => l.trim()).filter(Boolean).slice(-2).join(' ').toLowerCase()
  return /\besc to (cancel|exit|go back)\b/.test(footer)
}

/** Does this pane show a live permission menu right now? Grok, Codex and Copilot by their own parsers; Claude Code by its menu's last lines. */
/**
 * The approval card a pane's text shows, or null: the program's own menu (Grok, Codex, Copilot), else Claude Code's
 * numbered menu. server.mjs detectPermissionFromPane reads a local pane with it, the remote chat (F160) a captured one.
 * @returns {Record<string, any> | null}
 */
export function permissionFromPaneText(paneText, program) {
  return approvalKindForProgram(program) ? parseApprovalForProgram(program, paneText) : parsePermissionMenu(paneText)
}

/** The chat card a pane shows: a menu (permissionFromPaneText), else Claude Code's sign-in screen (lib/pane-login.mjs) */
export function cardFromPaneText(paneText, program) {
  return permissionFromPaneText(paneText, program) || (approvalKindForProgram(program) ? null : loginCardFromPane(paneText))
}

/**
 * May a card's answer key be pressed into this pane? A key pressed with no dialog on screen goes to the
 * agent instead: a digit is typed into its input box, and Esc interrupts a running turn. Esc needs a
 * dialog on screen (a parsed menu or a dialog footer, so a menu the parser cannot read still counts) and
 * no running turn; a digit needs a parsed menu or a dialog footer.
 */
export function answerKeyAllowed(paneText, key, program) {
  if (!paneText) return false
  const lines = paneText.split('\n').map((l) => l.trim().toLowerCase()).filter(Boolean)
  const decision = dialogFooterShown(paneText) || !!permissionFromPaneText(paneText, program)
  if (key !== 'Escape') return decision
  return decision && !lines.slice(-15).join('\n').includes('esc to interrupt')
}

export const ARROW_MENU_NOT_ANSWERED = "The menu on the agent's screen did not move to your choice, so Enter was not pressed. Look at the menu again."

/**
 * Answer a menu that has no numbers (answerBy 'arrows'): move the ❯ to option `key` (the card's 1-based key) ONE
 * Up/Down at a time, reading the pane after each press, and press Enter only once the ❯ sits on that option. Every
 * read must still show the menu the caller checked (its identity), so a menu that changed or closed gets no further
 * key. A digit is never typed into such a menu. Caller holds withPaneLock and has checked the card (cardStillCurrent)
 * on `paneText`, the capture this answer starts from.
 * @param io.capture () => Promise<string>|string  plain pane text
 * @param io.press   (key: 'Up'|'Down'|'Enter') => Promise<unknown>|unknown
 * @param {string} [paneText] the capture the caller checked; read afresh when not given
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
export async function answerArrowMenu(key, io, paneText) {
  const read = async () => parsePermissionMenu(await io.capture())
  const card = paneText != null ? parsePermissionMenu(paneText) : await read()
  const target = Number(key) - 1
  if (card?.answerBy !== 'arrows' || !/^\d+$/.test(String(key)) || !card.options[target]) return { ok: false, error: ARROW_MENU_NOT_ANSWERED }
  const id = menuIdentity(card)
  const label = card.options[target].label
  let now = card
  for (let step = 0; step < card.options.length && now.selectedIndex !== target; step++) {
    await io.press(now.selectedIndex < target ? 'Down' : 'Up')
    let moved = null
    for (let poll = 0; poll < 10 && !moved; poll++) {
      await sleep(100)
      const next = await read()
      if (menuIdentity(next) !== id) return { ok: false, error: CARD_CHANGED_MESSAGE }
      if (next.selectedIndex !== now.selectedIndex) moved = next
    }
    if (!moved) break
    now = moved
  }
  // The ❯ is not on the choice (a wrapped label read as two options, a key that did nothing): no Enter
  if (now.selectedIndex !== target || now.options[target]?.label !== label) return { ok: false, error: ARROW_MENU_NOT_ANSWERED }
  await io.press('Enter')
  // Proof is the menu leaving the screen. Enter is never pressed twice: a second one could answer the next dialog.
  for (let poll = 0; poll < 25; poll++) {
    await sleep(200)
    if (menuIdentity(await read()) !== id) return { ok: true }
  }
  return { ok: false, error: ARROW_MENU_STILL_SHOWN }
}
export const ARROW_MENU_STILL_SHOWN = "Enter was pressed on the agent's menu, but the menu is still on its screen. Open the agent's terminal to see why."

export function paneShowsPermission(paneText, program) {
  if (!paneText) return false
  if (approvalKindForProgram(program)) return !!parseApprovalForProgram(program, paneText)
  // Enter on a menu without numbers picks its selected option, so a chat line must not be typed into one
  if (parsePermissionMenu(paneText)?.answerBy === 'arrows') return true
  const lastLines = paneText.split('\n').map(l => l.trim()).filter(Boolean).slice(-12).join('\n').toLowerCase()
  return lastLines.includes('esc to cancel') &&
    (lastLines.includes('do you want to proceed') || lastLines.includes('yes, and don\'t ask') || /❯\s*1\.\s*yes/i.test(lastLines))
}

/**
 * Why a chat line must not be typed into this pane now, or null. Every chat send path asks this one check:
 * a shell would RUN the text (#426), and Enter on a live permission menu would ANSWER it. A question takes any text
 * as its answer (Claude Code 2.1.341): right for what a person says in the chat (`answering`), wrong for the rest (B053).
 * @param {{ atShell: boolean, paneText?: string, program?: string, answering?: boolean }} pane
 */
export function chatPreflight({ atShell, paneText, program, answering = false }) {
  if (atShell) return BARE_SHELL_MESSAGE
  if (paneShowsPermission(paneText, program)) return PERMISSION_PENDING_MESSAGE
  if (!answering && paneShowsQuestion(paneText)) return QUESTION_PENDING_MESSAGE
  return null
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * One message at a time per pane. Two sends typed into the same input box at once are glued
 * into one prompt, and one send's clear-and-retype erases the other's text (an upload of three
 * images to a busy agent lost one, 2026-11-13). Every path that types into a pane takes this
 * lock: the chat (server.mjs), the REST and upload path, and schedules. The map lives on
 * globalThis because server.mjs and the Next.js bundle load this module separately in one process.
 */
const paneLocks = (globalThis.__aimPaneLocks ??= new Map())
export function withPaneLock(sessionName, fn) {
  const prev = paneLocks.get(sessionName) || Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.catch(() => {})
  paneLocks.set(sessionName, tail)
  tail.then(() => { if (paneLocks.get(sessionName) === tail) paneLocks.delete(sessionName) })
  return run
}

/**
 * @param message  the text that was (or is about to be) delivered
 * @param io.capture   () => Promise<string>|string — pane capture WITH escapes (-e)
 * @param io.deliver   () => Promise<void>          — type/paste the text and submit
 * @param io.clear     (count) => Promise<void>     — remove `count` characters
 * @param io.enter     () => Promise<void>          — press Enter alone
 * @param io.echoesBefore  optional: how many copies of the message were above the input box before the send
 *   (countEchoes). When given, only a HIGHER count is proof: a repeated message (a schedule) must not be
 *   "proven" by the previous run's echo.
 * @returns {{submitted: boolean, attempts: number, inferred?: boolean}}
 *   `inferred` is set when no echo was seen but the input box ended up empty (see below).
 */
export async function deliverAndVerify(message, io) {
  let enterOnly = false
  let enteredAlone = false
  for (let attempt = 1; attempt <= MAX_SENDS; attempt++) {
    if (enterOnly) await io.enter()
    else await io.deliver()
    enterOnly = false

    let pane = ''
    let staged = false
    for (let poll = 0; poll < VERIFY_POLLS; poll++) {
      await sleep(POLL_INTERVAL_MS)
      pane = stripDimPlaceholder(await io.capture())

      // Proof of submission is POSITION: above the input box, not merely present.
      const echoed = io.echoesBefore === undefined
        ? paneSubmitted(pane, message) || paneSubmittedPrefix(pane, message)
        : countEchoes(pane, message) > io.echoesBefore
      if (echoed) {
        return { submitted: true, attempts: attempt }
      }

      // Still in the box is not yet stuck: an agent whose screen lags has not read the Enter yet. Clearing and
      // retyping now lands behind that Enter, so the first copy is submitted and the retype stays in the box,
      // to go out with the next message (2026-12-20). Decide only when the whole window has passed.
      staged = paneStaged(pane, message)
    }

    // A busy Claude Code reads the text and its Enter as one paste, and the Enter becomes a line break. An Enter on
    // its own then submits, where a retype can lose its Enter the same way.
    if (staged && !enteredAlone && boxHoldsOnly(pane, message)) {
      enterOnly = enteredAlone = true
      attempt-- // nothing typed: not one of the sends
      continue
    }

    if (staged) {
      // In the box, unsubmitted. Retyping without clearing APPENDS, so clear
      // first — with backspaces, because C-u does nothing to this input.
      if (attempt < MAX_SENDS) {
        // Only our own text: a person may have typed in the box before it (B015).
        const { repeat } = clearInputPlan(pane, message)
        if (repeat === 0) return { submitted: false, attempts: attempt }
        await io.clear(repeat)
      }
      continue
    }

    // Neither echoed nor staged for the whole window. An EMPTY input box means the text left
    // it: the Enter went through and the echo was collapsed or scrolled away. Retrying would
    // deliver the message twice (#663). Retry only on positive evidence that it is still staged.
    if (paneInputEmpty(pane)) return { submitted: true, attempts: attempt, inferred: true }
    // A slash command that opens a picker or panel (/model, /usage) replaces the input box and echoes nothing until
    // it closes, so the pane shows neither. A retype would go into the picker (Enter there saves its choice).
    if (!staged && /^\/[a-z][\w:-]*(?:\s|$)/i.test(String(message).trim())) return { submitted: true, attempts: attempt, inferred: true }
  }
  return { submitted: false, attempts: MAX_SENDS }
}
