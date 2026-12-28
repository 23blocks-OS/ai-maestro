/**
 * The access log: who created an agent, typed into one or asked for a way in
 * (docs/design/agent-creation-and-member-access.md, section 5). Never a body, a query, a token or a cookie.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

const MAX_BYTES = 10 * 1024 * 1024
const dir = () => path.join(process.env.AIMAESTRO_HOME || path.join(os.homedir(), '.aimaestro'), 'logs')

const COMMAND = /^\/api\/(sessions\/[^/]+\/command|agents\/[^/]+\/(session|wake|chat|playback|task-instruction)|schedules\/[^/]+\/trigger|meetings\/[^/]+\/broadcast)\/?$/i
const CREATE = /^\/api\/(agents|sessions\/create|sessions\/restore|agents\/(docker\/create|cloud\/create|import|register)|agents\/[^/]+\/(transfer|recreate)|help\/agent|v1\/register)\/?$/i
const FILES = /^\/api\/(agents\/[^/]+\/(docs|graph\/code|search|canvas\/publish)|conversations\/parse)\/?$/i
const WAY_IN = /^\/(api\/hosts\/connect-info|api\/agents\/[^/]+\/(credential|export)|access\/pair)\/?$/i

/** 'create' | 'command' | 'way-in' | 'files' | null: what this request is to the log */
export function accessKind(method, url) {
  let p = String(url || '').split('?')[0]
  try { p = decodeURIComponent(p) } catch { /* as sent */ }
  // A request for another host is what it asks that host for
  p = p.replace(/\/{2,}/g, '/').replace(/^\/api\/peer\/[^/]+(?=\/api\/)/i, '')
  if (WAY_IN.test(p)) return 'way-in'
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return null
  return COMMAND.test(p) ? 'command' : CREATE.test(p) ? 'create' : FILES.test(p) ? 'files' : null
}

/**
 * Write one line. Never throws: a full disk must not stop a request
 * @param {any} req
 * @param {{ kind: string, why: string, subject?: string | null, role?: string | null, status?: number, refused?: string }} entry
 */
export function recordAccess(req, { kind, why, subject = null, role = null, status, refused }) {
  try {
    const file = path.join(dir(), kind === 'command' && why === 'loopback' ? 'access-local.jsonl' : 'access.jsonl')
    fs.mkdirSync(dir(), { recursive: true })
    try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`) } catch { /* no file yet */ }
    const cut = (v) => (v == null ? undefined : String(v).slice(0, 200))
    fs.appendFileSync(file, JSON.stringify({
      at: new Date().toISOString(), kind, method: req.method, path: cut(String(req.url || '').split('?')[0]), status, refused, why,
      subject: cut(subject), role: cut(role), address: cut(req.socket?.remoteAddress), forwardedFor: cut(req.headers?.['x-forwarded-for']),
    }) + '\n', { mode: 0o600 })
  } catch (err) { console.warn(`[access-log] not written: ${err?.message || err}`) }
}
