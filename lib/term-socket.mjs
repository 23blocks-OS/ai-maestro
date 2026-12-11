/**
 * Rules of the WebSockets server.mjs serves, kept here so they can be tested without starting the server.
 */

/** A protocol frame (a JSON object with a string `type`), or null for text a person typed. A frame is never typed */
export function protocolFrame(text) {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed.type === 'string' ? parsed : null
  } catch { return null }
}

/** What the sender of a chat frame is told when the frame could not be handled. Nothing for frames that take no answer */
export function chatFrameFailure(frame, error) {
  if (!/^(chat|call):/.test(frame.type) || frame.type === 'chat:subscribe') return []
  const message = frame.type === 'chat:send' ? frame.message : frame.type === 'call:said' ? frame.text : undefined
  return [...(message ? [{ type: 'chat:sendFailed', message, error }] : []), { type: 'chat:error', error }]
}

/** Every socket in a session's chatClients joins here: sweepChatClients cuts one that has no pong listener */
export function addChatClient(clients, ws) {
  if (clients.has(ws)) return
  ws._isAlive = true; ws._missed = 0
  ws.on('pong', () => { ws._isAlive = true; ws._missed = 0 })
  clients.add(ws)
}

/**
 * One heartbeat round: a client that missed two pings in a row (about 60 s) is dead. One miss was too strict for a phone
 * on a call: it dropped a voice call's chat socket three times in three minutes (2026-11-23), and text was lost.
 */
export function sweepChatClients(clients, onDead) {
  clients.forEach(ws => {
    if (ws._isAlive === false && (ws._missed = (ws._missed || 0) + 1) >= 2) {
      onDead(ws)
      ws.terminate()
      clients.delete(ws)
      return
    }
    ws._isAlive = false
    ws.ping() // RFC 6455 protocol ping: a browser answers by itself
  })
}

/**
 * The agent's terminal ended (it stopped or restarted). Its terminal sockets close. The chat-only ones need no terminal,
 * so the session stays for them: true when any remain, false when there is nothing to keep.
 */
export function endTerminal(state) {
  const chatOnly = [...(state.chatClients || [])].filter(ws => !state.clients.has(ws) && ws.readyState === 1)
  if (chatOnly.length === 0) return false
  state.clients.forEach(ws => {
    state.chatClients.delete(ws)
    try { if (ws.readyState === 1) ws.close(1000, 'Session cleaned up') } catch { /* already gone */ }
  })
  state.clients.clear()
  try { state.logStream?.end() } catch { /* already closed */ }
  state.logStream = null
  state.ptyProcess = null
  return true
}

/**
 * Wraps a connection handler that does async work before it listens: the socket is not read until the handler is done,
 * so a frame (or a close) that comes at once is not lost.
 */
export function readWhenReady(handler) {
  return async (ws, ...args) => {
    ws.pause()
    try { await handler(ws, ...args) } finally { ws.resume() }
  }
}
