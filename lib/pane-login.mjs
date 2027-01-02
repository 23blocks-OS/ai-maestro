/**
 * Claude Code's sign-in screen (/login) read from pane text, and typing the browser's code into it.
 *
 * Ink hard-wraps the sign-in URL into real newlines, so it cannot be copied from a terminal (capture-pane -J does
 * not join it). The chat shows a card with the URL rebuilt whole and a field for the code. A pane is untrusted
 * text: only an https URL on an Anthropic host with an oauth path becomes a link. docs/CHAT-ARCHITECTURE.md
 */

const URL_ANCHOR_RE = /Use the URL below to sign in/i
const PASTE_RE = /Paste code here/i
// After the paste line only the input, an error and the footer may follow. More, a turn or a success message: over.
const OVER_RE = /^\s*(?:●|⎿|✻)|^\s*❯\s+\S|Login successful|Press Enter to continue/i
const MAX_LINES_BELOW = 6
const MAX_URL = 4096

const ALLOWED_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com']

/** An https URL on an Anthropic host (claude.ai, claude.com, *.claude.com, anthropic.com, *.anthropic.com) with an oauth path */
export function isAllowedLoginUrl(url) {
  if (typeof url !== 'string' || url.length > MAX_URL || /\s/.test(url)) return false
  let u
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false
  const host = u.hostname.toLowerCase()
  const onHost = host === 'claude.ai' || ALLOWED_HOSTS.slice(1).some((h) => host === h || host.endsWith('.' + h))
  return onHost && /(^|\/)oauth(\/|$)/i.test(u.pathname)
}

/**
 * The sign-in screen when it is the last thing on the pane: `{ url, error? }`, else null.
 * The URL is the lines after "Use the URL below to sign in", from the first https:// line, trimmed and joined until a
 * blank line or the "Paste code here" line.
 */
export function parseLoginScreen(paneText) {
  if (!paneText) return null
  const lines = String(paneText).split('\n').map((l) => l.replace(/\s+$/, ''))
  let anchor = -1
  // A narrow pane breaks the sentence itself ("Use the URL below to" / "sign in"), so it is matched over three lines
  for (let i = lines.length - 1; i >= 0; i--) {
    if (URL_ANCHOR_RE.test(lines.slice(i, i + 3).map((l) => l.trim()).join(' '))) { anchor = i; break }
  }
  if (anchor === -1) return null
  let i = anchor + 1
  while (i < lines.length && !lines[i].trim().startsWith('https://')) {
    if (PASTE_RE.test(lines[i])) return null
    i++
  }
  let url = ''
  for (; i < lines.length && lines[i].trim() && !PASTE_RE.test(lines[i]); i++) url += lines[i].trim()
  const paste = lines.findIndex((l, n) => n >= i && PASTE_RE.test(l))
  if (paste === -1 || !isAllowedLoginUrl(url)) return null
  const below = lines.slice(paste + 1).filter((l) => l.trim())
  if (below.length > MAX_LINES_BELOW || below.some((l) => OVER_RE.test(l))) return null
  const errorAt = below.findIndex((l) => /^\s*✘/.test(l))
  if (errorAt === -1) return { url }
  const error = [below[errorAt], ...below.slice(errorAt + 1).filter((l) => !/^\s*esc to /i.test(l))]
    .map((l) => l.replace(/^\s*✘\s*/, '').trim()).join(' ').slice(0, 300)
  return { url, error }
}

/** The chat card for a pane (both renderers draw it from hookState.login); its id is the URL, new per sign-in */
export function loginCardFromPane(paneText) {
  const screen = parseLoginScreen(paneText)
  return screen ? { status: 'login_required', login: screen, cardId: screen.url, source: 'pane' } : null
}

/** The code the browser shows: trimmed, [A-Za-z0-9#_\-.~], at most 512 characters. Null when not valid. */
export function validLoginCode(code) {
  const c = String(code ?? '').trim()
  return c.length > 0 && c.length <= 512 && /^[A-Za-z0-9#_\-.~]+$/.test(c) ? c : null
}

/** What the code field on the last sign-in screen holds (masked by Claude Code), '' when empty */
export function codeFieldText(paneText) {
  const lines = String(paneText || '').split('\n')
  const paste = lines.findLastIndex((l) => PASTE_RE.test(l))
  if (paste === -1) return ''
  const same = lines[paste].replace(/^.*Paste code here(?: if prompted)?/i, '')
  return (/\S/.test(same) ? same : lines[paste + 1] || '').replace(/^\s*>\s?/, '').trim()
}

export const LOGIN_SCREEN_GONE = 'The sign-in screen is no longer on the agent\'s screen, so the code was not typed.'
export const LOGIN_CODE_INVALID = 'That does not look like a sign-in code. Copy the whole code the browser shows.'
const SETTLE_MS = 1500

/**
 * Type a sign-in code into the pane. Caller holds withPaneLock. Types only while the sign-in screen for `cardId` is the
 * last thing on the pane; clears a non-empty code field first, types the code literally, presses Enter, reads back.
 * Never logs the code.
 * @param io.capture () => Promise<string>|string  plain pane text
 * @param io.type    (text: string) => Promise<unknown>|unknown  literal text, no Enter
 * @param io.press   (key: 'Enter'|'BSpace', repeat?: number) => Promise<unknown>|unknown
 * @returns {Promise<{ ok: boolean, signedIn?: boolean, error?: string }>}
 */
export async function typeLoginCode(code, cardId, io, { settleMs = SETTLE_MS } = {}) {
  const c = validLoginCode(code)
  if (!c) return { ok: false, error: LOGIN_CODE_INVALID }
  const pane = await io.capture()
  const screen = parseLoginScreen(pane)
  if (!screen || (cardId && screen.url !== cardId)) return { ok: false, error: LOGIN_SCREEN_GONE }
  // The field shows what was typed (masked); a code appended to it would be wrong
  if (codeFieldText(pane)) await io.press('BSpace', 600)
  await io.type(c)
  await io.press('Enter')
  await new Promise((r) => setTimeout(r, settleMs))
  const still = parseLoginScreen(await io.capture())
  if (still?.error) return { ok: false, error: still.error }
  return { ok: true, signedIn: !still }
}
