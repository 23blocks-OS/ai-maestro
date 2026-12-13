/**
 * F162: a remote agent's parts (the Jarvis cerebellum) run in its own machine, beside its session
 * (agent-container/lib/parts-host.mjs). On this host, globalThis._speakingSides is this router: a local agent's turn
 * goes to the module loaded here (globalThis._localSpeakingSides, when there is one), a remote agent's to its agent
 * server. The turn's `fallback` (deliver the words the usual way) cannot cross the network, so it stays here under an
 * id; the machine calls it back through POST /api/agents/<id>/parts { op: 'fallback' } (services/remote-parts-service.ts).
 * docs/design/remote-jarvis-agents.md
 */
import { randomUUID } from 'crypto'

const FALLBACK_MS = 10 * 60_000
// globalThis: the Next routes and server.mjs load their own copies of this file
const store = () => (globalThis._partsFallbacks ??= new Map())

/** Keep a turn's fallback for its agent; returns the id the machine calls it back with */
export function keepFallback(agentId, fn, now = Date.now()) {
  const s = store()
  for (const [id, f] of s) if (now - f.at > FALLBACK_MS) s.delete(id)
  const id = randomUUID().replace(/-/g, '')
  s.set(id, { agentId, fn, at: now })
  return id
}

export function dropFallback(id) {
  store().delete(id)
}

/** Run a kept fallback once, only for the agent it was kept for; false when there is none (gone, used, or another agent's) */
export function runFallback(agentId, id, now = Date.now()) {
  const f = typeof id === 'string' ? store().get(id) : undefined
  if (!f || f.agentId !== agentId || now - f.at > FALLBACK_MS) return false
  store().delete(id)
  try { void Promise.resolve(f.fn()).catch((err) => console.error(`[Speaking] the fallback failed: ${err?.message}`)) } catch (err) { console.error(`[Speaking] the fallback failed: ${err?.message}`) }
  return true
}

/**
 * The router.
 *   local()              the module's parts on this host, or null
 *   isRemote(agent)      a remote agent (lib/remote-agent-client.ts isRemoteAgent)
 *   cerebellumOf(agent)  lib/agent-brain.mjs
 *   turn(agent, body)    POST /api/parts/turn on its agent server: resolves true when taken
 *   ensure(agent)        POST /api/parts/ensure on its agent server
 */
export function routeSpeakingSides({ local, isRemote, cerebellumOf, turn, ensure, log = (m) => console.warn(m) }) {
  async function remoteTurn(agent, t) {
    if (!cerebellumOf(agent)) return false
    const { fallback, ...words } = t || {}
    const fallbackId = typeof fallback === 'function' ? keepFallback(agent.id, fallback) : undefined
    try {
      const taken = await turn(agent, fallbackId ? { ...words, fallbackId } : words)
      if (!taken && fallbackId) dropFallback(fallbackId)
      return !!taken
    } catch (err) {
      if (fallbackId) dropFallback(fallbackId)
      log(`[Speaking] ${agent.name}: its machine did not take the words (${err?.message}); they go the usual way`)
      return false
    }
  }
  const warm = (agent) => Promise.resolve().then(() => ensure(agent)).catch(() => {})
  return {
    handleReady: async (agent, t) => (isRemote(agent) ? remoteTurn(agent, t) : !!(await local()?.handleReady?.(agent, t))),
    handle: (agent, t) => (isRemote(agent) ? remoteTurn(agent, t) : local()?.handle?.(agent, t) ?? false),
    ensure: (agent) => (isRemote(agent) ? void warm(agent) : local()?.ensure?.(agent)),
    prepare: async (agent) => (isRemote(agent) ? warm(agent) : local()?.prepare?.(agent)),
    // A remote agent's machine keeps its own 'always' cerebellum warm
    keepWarm: async (agents) => local()?.keepWarm?.((agents || []).filter((a) => !isRemote(a))),
    stop: (id) => local()?.stop?.(id),
    stopAll: () => local()?.stopAll?.(),
    get: (id) => local()?.get?.(id),
  }
}
