/**
 * Streaming Bridge — cross-module accessor for live SDK sessions.
 *
 * lib/streaming-runtime.mjs (raw ESM, imported by server.mjs) owns the actual
 * Session objects and stores them on `globalThis._streamSessions`. This bridge
 * is a thin reader that the Next-bundled service/delivery layer imports WITHOUT
 * pulling in the Claude Agent SDK. It exists so AMP delivery can push a message
 * into a streaming agent's live session even though the two module graphs
 * (raw-ESM server vs. webpack-bundled Next) never share instances directly.
 *
 * Mirrors the shared-state-bridge.mjs pattern.
 */

/** @returns the shared agentKey -> Session map (or an empty map if none yet). */
function sessionMap() {
  return globalThis._streamSessions || null
}

/**
 * Push a synthetic user turn into an agent's live streaming session, if one
 * exists. Returns true if a session was found and the text was queued.
 *
 * Used by the AMP delivery layer to wake a streaming agent the same way a tmux
 * notification wakes a terminal agent — except this lands directly in the SDK
 * input stream, so it is reliable regardless of the agent's TUI state.
 */
export function pushToStreamSession(agentKey, text) {
  if (!agentKey || !text) return false
  const map = sessionMap()
  if (!map) return false
  const session = map.get(String(agentKey))
  if (!session || session.closed || session.exited) return false
  try {
    session.push(text)
    return true
  } catch {
    return false
  }
}

/** Send an event to the views open on a streaming session. Not buffered: it is no part of the replay. */
export function broadcastToStreamSession(agentKey, event) {
  const session = agentKey ? sessionMap()?.get(String(agentKey)) : null
  if (!session) return
  const msg = JSON.stringify(event)
  session.clients.forEach((ws) => { if (ws.readyState === 1) { try { ws.send(msg) } catch { /* gone */ } } })
}

/** The views (sockets) open on the agent's streaming sessions, keyed by id or name as /stream-chat keys them */
export function streamClients(agent) {
  const map = sessionMap()
  if (!map || !agent) return []
  return [agent.id, agent.name, agent.alias].filter(Boolean).flatMap(k => [...(map.get(String(k))?.clients || [])])
}

/** True if the agent currently has a live (non-closed) streaming session. */
export function hasStreamSession(agentKey) {
  const map = sessionMap()
  if (!map || !agentKey) return false
  const s = map.get(String(agentKey))
  return !!(s && !s.closed && !s.exited)
}

/**
 * Stop the agent's streaming sessions (keyed by id or name, as /stream-chat keys them) and wait until each
 * has ended. Resolves true when none is left running; false when one did not end within `timeoutMs`.
 */
export async function stopStreamSessions(agent, { timeoutMs = 8000 } = {}) {
  const map = sessionMap()
  if (!map || !agent) return true
  const keys = [agent.id, agent.name, agent.alias].filter(Boolean).map(String)
  const live = keys.map(k => [k, map.get(k)]).filter(([, s]) => s)
  for (const [k, s] of live) {
    console.log(`[StreamBridge] Stopping streaming session ${k}`)
    try { s.close() } catch { /* ignore */ }
  }
  const end = Date.now() + timeoutMs
  while (live.some(([, s]) => !s.exited) && Date.now() < end) await new Promise(r => setTimeout(r, 100))
  for (const [k, s] of live) if (s.exited && map.get(k) === s) map.delete(k)
  return live.every(([, s]) => s.exited)
}
