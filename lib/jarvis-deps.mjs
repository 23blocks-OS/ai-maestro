/**
 * The services an agent type's parts need (the Jarvis cerebellum): devices, voice, the agent's own environment. A module
 * that provides agent-type parts gets them as `host.agentParts` (lib/module-host.mjs). tests/jarvis-deps.test.ts holds
 * its keys; change them together with HOST_API.
 */
import fs from 'fs'
import { cerebellumOf } from './agent-brain.mjs'
import { relayNote } from './device-relay.mjs'
import { buildEnv, loadAgentCredential, credentialReady } from './streaming-runtime.mjs'
import { appendSpeakingLog, toChatEntry } from './speaking-log.mjs'
import { typeConfigFor } from './agent-types.mjs'

const devices = () => import('../services/agent-devices-service.ts')
const value = (r) => { if (r.status !== 200 || r.data?.ok === false) throw new Error(r.data?.error || r.data?.message || 'refused'); return r.data.value }

/** `getAgent` and `resolveJsonlPath` from the registry and the transcript reader; `terminalSessions` from server.mjs */
export function buildJarvisDeps({ getAgent, resolveJsonlPath, terminalSessions }) {
  return {
    cerebellumOf, relayNote,
    // A package from this installation, by name: the module decides which it needs
    importPackage: (name) => import(name),
    // The environment to run a model process as the agent: its own account when it has one (#65)
    agentEnv: {
      ready: ({ id, credential }) => credentialReady(id, credential),
      prepare: ({ id, credential }) => loadAgentCredential(id, credential),
      env: ({ id, name, credential }) => buildEnv(id, name, credential),
    },
    // A custom type built on Jarvis replaces prompt parts, start phrases and the model; the module decides what it may
    configFor: (agent) => typeConfigFor(agent),
    // A phone call's reply is over: after its last clip
    turnDone: (agentId, key) => {
      if (!key?.startsWith(`call:${agentId}:`)) return
      const ws = globalThis._callSockets?.get(key)
      if (ws?.readyState === 1 && ws._callReply) ws.send(JSON.stringify({ type: 'call:done', replyId: ws._callReply.id, ...(ws._callReply.callId && { callId: ws._callReply.callId }) }))
    },
    // The next sentence's speech starts now, in the agent's own voice, while the one before it plays
    prefetch: (agentId, text) => Promise.all([import('./speech.mjs'), import('./agent-registry.ts')])
      .then(([{ prefetchSpeech }, { getAgent }]) => prefetchSpeech(text, getAgent(agentId)?.voice)).catch(() => {}),
    say: async (agentId, key, text) => {
      // A meeting room (the meetings module) speaks there
      const extra = await globalThis._privateParts?.say?.(agentId, key, text)
      if (extra) return extra
      // A phone call: the same voice as every other medium, sent as clips the phone plays in order
      if (key.startsWith('call:')) {
        // The key names the agent the call is with: another agent's words never play on it
        const ws = key.startsWith(`call:${agentId}:`) ? globalThis._callSockets?.get(key) : null
        if (!ws || ws.readyState !== 1) return { played: false }
        const reply = ws._callReply ?? (ws._callReply = { id: globalThis.crypto.randomUUID(), seq: 0 })
        const seq = ++reply.seq
        // The words first, for the caption and the phone's echo check; then the audio, one frame per clip
        ws.send(JSON.stringify({ type: 'call:text', replyId: reply.id, ...(reply.callId && { callId: reply.callId }), seq, text }))
        const [{ speakWith }, { getAgent }] = await Promise.all([import('./speech.mjs'), import('./agent-registry.ts')])
        let part = 0, bytes = 0
        const call = reply.callId ? String(reply.callId).slice(0, 64) : 'no call id'
        for await (const file of speakWith(text, getAgent(agentId)?.voice)) {
          if (ws.readyState !== 1) {
            console.log(`[Call] ${call}: call:text seq ${seq} sent, the phone left after ${part} clip(s)`)
            return { played: false }
          }
          const wav = fs.readFileSync(file)
          bytes += wav.length
          ws.send(JSON.stringify({ type: 'call:clip', replyId: reply.id, ...(reply.callId && { callId: reply.callId }), seq, part: part++, text, wav: wav.toString('base64') }))
        }
        console.log(`[Call] ${call}: call:text seq ${seq} (${text.length} chars), ${part} call:clip(s), ${Math.round(bytes / 1024)} KB`)
        return { played: true }
      }
      const { invokeAgentDevice } = await import('../services/agent-devices-service.ts')
      return (await invokeAgentDevice(agentId, key, { capability: 'speaker.say', args: { text } })).data?.value
    },
    // A part of the agent (the voice part) says what it is doing; the agent's one status combines all its parts
    partStatus: (agentId, part, status) => import('../services/sessions-service.ts').then((m) => m.reportPartStatus(agentId, part, status)).catch(() => {}),
    transcriptPath: (agent) => resolveJsonlPath(agent)?.path,
    // The device it is at: quick things it does itself (F100). The device's own switches still decide
    device: {
      look: async (agentId, key) => {
        const v = value(await (await devices()).invokeAgentDevice(agentId, key, { capability: 'camera.snapshot', args: {} }))
        return { mime: v.mime, data: fs.readFileSync(v.path).toString('base64') }
      },
      show: async (agentId, key, text, options = {}) => value(await (await devices()).invokeAgentDevice(agentId, key, { capability: 'display.text', args: { ...options, text } })),
      // S010: a picture on its screen or face, such as the one it just took
      showImage: async (agentId, key, { mime, data }, options = {}) => value(await (await devices()).invokeAgentDevice(agentId, key, { capability: 'display.image', args: { ...options, mime, data } })),
      // S007: an expression on a face; the device refuses a name it did not offer
      express: async (agentId, key, args) => value(await (await devices()).invokeAgentDevice(agentId, key, { capability: 'display.expression', args })),
      health: async (agentId, key) => value(await (await devices()).invokeAgentDevice(agentId, key, { capability: 'device.health', args: {} })),
      // Device operations of the meetings module
      ...(globalThis._privateParts?.deviceOps?.() ?? {}),
      listen: async (agentId, key, seconds) => {
        const v = value(await (await devices()).captureAgentDevice(agentId, key, { kind: 'microphone', seconds }))
        const { hear } = await import('./speech.mjs')
        return hear(fs.readFileSync(v.path), getAgent(agentId)?.voice)
      },
    },
    log: (agentId, entry) => {
      const record = appendSpeakingLog(agentId, entry)
      // Live: anyone with this agent's chat open sees it now
      const name = getAgent(agentId)?.name
      const st = name && terminalSessions.get(name)
      if (record && st?.chatClients?.size) {
        const msg = JSON.stringify({ type: 'chat:messages', data: [toChatEntry(record)] })
        st.chatClients.forEach((ws) => { if (ws.readyState === 1) try { ws.send(msg) } catch {} })
      }
    },
  }
}
