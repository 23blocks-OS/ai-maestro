/**
 * What a member may do: a person the verifier module let in (docs/design/agent-creation-and-member-access.md).
 * The owner (shared token, or a request from the computer itself) is not limited by this. Closed unless listed: a
 * new route is the owner's until it is added here.
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/** Set while a member's request runs. On globalThis: Next bundles its own copy of this file */
const requests = (globalThis.__aimMemberRequest ??= new AsyncLocalStorage())

/** Run a member's request, so that isMemberRequest() is true in everything it starts */
export function serveAsMember(fn) { return requests.run(true, fn) }

/** Asked where text reaches an agent: a member's text never goes to an agent that runs on the computer itself */
export function isMemberRequest() { return requests.getStore() === true }

export const MEMBER_TEXT_REFUSED = 'This agent does not run on its own machine. Only the owner of this AI Maestro can send it text'

/** Reads of shared data and of what the pages need. Not here: pairing, credentials, exports, files, settings, other hosts */
const OPEN_READS = [
  /^\/api\/agents(\/(deleted|directory|email-index|manager-links|resolve|signals|startup|unified|(by-name|directory\/lookup)\/[^/]+))?$/,
  /^\/api\/agents\/[^/]+(\/(amp\/addresses|avatar|avatar-loops(\/[^/]+)?|board|devices|messages(\/[^/]+)?|metadata|metrics|schedules?(\/[^/]+)?|session|skills(\/settings)?|tasks|chat\/reactions))?$/,
  /^\/api\/agent-types$/,
  /^\/api\/(caller|config|contacts|devices|organization|people|people-devices|policy|schedules|sessions|subconscious|voiceprints)$/,
  /^\/api\/(?!meetings\/inject-queue)(calls|meetings|orgs|people|projects|tasks|teams)(\/.*)?$/,
  /^\/api\/docker\/info$/,
  /^\/api\/hosts(\/(identity|load))?$/,
  /^\/api\/messages(\/(meeting|pending-wakes))?$/,
  /^\/api\/sessions\/activity$/,
  /^\/api\/v1\/quarantine(\/[^/]+)?$/,
  /^\/api\/world\/events$/,
]

/** What an agent said, remembers or works on: only when it runs on its own machine */
const REMOTE_AGENT_READS = /^\/api\/agents\/([^/]+)\/(chat|canvas(?:\/.*)?|commits|docs|graph\/.*|memory(?:\/.*)?|mcp|repos|search|secret-requests|sql-write-requests|tracking|devices\/.*|email\/addresses(?:\/[^/]+)?)$/

/** Changes to shared data: nothing here types into a session or starts a program. Messages and card comments: see isMemberRequest */
const OPEN_WRITES = [
  /^\/api\/agents\/[^/]+\/tasks(\/[^/]+(\/comments(\/[^/]+)?)?)?$/,
  /^\/api\/agents\/[^/]+\/(messages(\/[^/]+)?|chat\/reactions)$/,
  /^\/api\/(projects|contacts|calls)(\/.*)?$/,
  /^\/api\/teams\/[^/]+\/(tasks|documents)(\/.*)?$/,
  /^\/api\/meetings(\/[^/]+)?$/,
  /^\/api\/messages(\/forward)?$/,
  /^\/api\/people\/[^/]+\/messages(\/[^/]+)?$/,
  /^\/api\/people-devices\/[^/]+$/,
  /^\/api\/v1\/quarantine\/[^/]+\/reject$/,
]

/** Changes that reach a session: only when the agent runs on its own machine */
const REMOTE_AGENT_WRITES = /^\/api\/agents\/([^/]+)\/(chat|wake|hibernate|restart|schedule|schedules(?:\/[^/]+)?|files|canvas\/interactions|task-instruction|secret-requests(?:\/[^/]+)?|devices\/[^/]+\/(?:invoke|media|jump|refresh)|speech|metadata)$/

/** One spelling per path, the generous way: a spelling some router would still serve is judged like the plain one */
function normalPath(url) {
  let p = String(url || '').split('?')[0]
  if (/%2f/i.test(p)) return null // one segment for a router, two here
  try { p = decodeURIComponent(p) } catch { return null }
  if (/(^|\/)\.{1,2}(\/|$)|\\|%/.test(p)) return null
  return p.replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1')
}

/**
 * Why a member may not do this, or null.
 * @param {{ method?: string, url?: string }} req
 * @param {(idOrName: string) => boolean} isRemoteAgent
 */
export function memberRefusal(req, isRemoteAgent) {
  const path = normalPath(req.url)
  if (path === null) return 'This address is not a plain path'
  const low = path.toLowerCase()
  // Pages, and a module's own routes, which check their caller themselves
  if (low !== '/api' && !low.startsWith('/api/')) return null
  const read = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS'
  if ((read ? OPEN_READS : OPEN_WRITES).some((re) => re.test(path))) return null
  const m = (read ? REMOTE_AGENT_READS : REMOTE_AGENT_WRITES).exec(path)
  if (m && isRemoteAgent(m[1])) return null
  return m ? 'This agent runs on the AI Maestro computer itself. Only its owner can do this' : 'Only the owner of this AI Maestro can do this'
}

/**
 * The same for a WebSocket.
 * @param {string | null | undefined} pathname
 * @param {Record<string, unknown>} query
 * @param {(idOrName: string) => boolean} isRemoteAgent
 */
export function memberSocketRefusal(pathname, query, isRemoteAgent) {
  if (pathname === '/status' || pathname === '/meeting-chat' || pathname === '/v1/ws') return null
  const agent = pathname === '/term' ? query.name : pathname === '/companion-ws' ? query.agent : null
  // `host` and `socket` point the terminal at another computer or another tmux server
  if (typeof agent === 'string' && !query.host && !query.socket && isRemoteAgent(agent)) return null
  return 'Only the owner of this AI Maestro can open this'
}

/** A terminal a member sees: frames that show and chat pass, everything that would be typed is dropped */
export function memberMayType(text) {
  try {
    const type = JSON.parse(text)?.type
    return typeof type === 'string' && /^(ping|resize|tmux-scroll|chat:[\w-]+)$/.test(type)
  } catch { return false }
}

/** Drop a member's keys before any listener of this socket sees them */
export function closeKeys(ws) {
  const emit = ws.emit
  ws.emit = function (event, ...args) {
    if (event === 'message' && !memberMayType(String(args[0]))) return true
    return emit.call(this, event, ...args)
  }
}
