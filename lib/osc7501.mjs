// OSC 7501, the Program Status Protocol (https://www.superlogical.com/rex/docs/build/program-status): a terminal program
// reports its own state as ESC ] 7501 ; key=value:key=value... ended by BEL or ESC \. F136.
import { assertSessionName } from './tmux-safe.mjs'

const STATES = new Set(['idle', 'working', 'done', 'blocked', 'error', 'clear'])
const MAX_REPORT = 4096
const START = '\x1b]7501;'

/** One report body ("state=working:app=codex") → { state, app, kind, msg }, or null when it is not a valid report. */
export function parseReport(body) {
  const out = {}
  for (const part of body.split(':')) {
    const eq = part.indexOf('=')
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1)
  }
  if (!STATES.has(out.state)) return null
  let msg
  if (out.msg) {
    try { msg = Buffer.from(out.msg, 'base64').toString('utf8') } catch { msg = undefined }
    if (msg && /[\x00-\x08\x0b-\x1f\x7f]/.test(msg)) msg = undefined // untrusted text: no control characters
  }
  return { state: out.state, app: out.app, kind: out.kind, msg }
}

/** A stream parser: feed it raw pane output in any chunks; it calls onReport for every complete report. */
export function createParser(onReport) {
  let buf = ''
  return (chunk) => {
    buf += typeof chunk === 'string' ? chunk : chunk.toString('latin1')
    for (;;) {
      const at = buf.indexOf(START)
      if (at < 0) { buf = buf.slice(-(START.length - 1)); return } // keep a possible partial start
      const from = at + START.length
      const bel = buf.indexOf('\x07', from), st = buf.indexOf('\x1b\\', from)
      const end = bel < 0 ? st : st < 0 ? bel : Math.min(bel, st)
      if (end < 0) {
        if (buf.length - from > MAX_REPORT) buf = buf.slice(from) // too long: drop it, look for the next one
        else { buf = buf.slice(at); return }
        continue
      }
      const body = buf.slice(from, end)
      buf = buf.slice(end + (buf[end] === '\x07' ? 1 : 2))
      if (body.length <= MAX_REPORT && body !== '?') {
        const report = parseReport(body)
        if (report) onReport(report)
      }
    }
  }
}

/** A report → the hook vocabulary getActivity already reads (one status path, lib/agent-presence.ts). */
export function toHookStatus({ state, kind }) {
  if (state === 'working') return { hookStatus: 'active' }
  if (state === 'blocked') return kind === 'question' || kind === 'auth'
    ? { hookStatus: 'waiting_for_input', notificationType: 'elicitation_dialog' }
    : { hookStatus: 'permission_request' }
  if (state === 'clear') return { hookStatus: 'ended' }
  return { hookStatus: 'idle' } // idle, done, error
}

/** The tmux argv that copies a session's output to the reader; -o leaves an existing pipe alone. */
export function pipePaneArgs(sessionName, nodePath, readerPath, port = 23000) {
  assertSessionName(sessionName)
  for (const p of [nodePath, readerPath]) if (/['\n]/.test(p)) throw new Error(`unsafe path for pipe-pane: ${p}`)
  return ['pipe-pane', '-o', '-t', sessionName, `exec '${nodePath}' '${readerPath}' ${sessionName} ${Number(port) | 0}`]
}

/** Programs that send reports without being asked. Claude Code waits for a terminal answer tmux never gives (F136 step 3). */
export const reportsUnasked = (program) => /codex/i.test(program || '')
