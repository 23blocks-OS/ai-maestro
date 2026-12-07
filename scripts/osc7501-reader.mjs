#!/usr/bin/env node
// Runs under `tmux pipe-pane`: reads one agent's raw pane output, keeps only OSC 7501 status reports, and posts them to
// the local AI Maestro like the Claude Code hook does. Repeats the last state every 5 minutes so it does not go stale.
import { createParser, toHookStatus } from '../lib/osc7501.mjs'
import { assertSessionName } from '../lib/tmux-safe.mjs'

const sessionName = process.argv[2]
assertSessionName(sessionName)
const url = `http://127.0.0.1:${Number(process.argv[3]) || 23000}/api/sessions/activity/update`
let last = null
let sending = Promise.resolve()

const post = (s) => (sending = sending.then(() => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ sessionName, status: s.hookStatus, ...s }),
  signal: AbortSignal.timeout(5000),
}).catch(() => {})))  // in order, one at a time

const parse = createParser((report) => {
  const s = toHookStatus(report)
  if (last && last.hookStatus === s.hookStatus && last.notificationType === s.notificationType) return
  last = s
  post(s)
})
process.stdin.on('data', parse)
process.stdin.on('end', () => sending.then(() => process.exit(0)))  // the pane closed: send what is left, then stop
setInterval(() => { if (last && last.hookStatus !== 'ended') post(last) }, 5 * 60 * 1000).unref()
