/**
 * What devices tell the host, turned into messages for their agents (F082). A device knows only that someone used it:
 * the text is untrusted input and never carries a person's name, so it goes as an unverified sender and arrives wrapped.
 */
import { sendFromUI } from '@/lib/message-send'
import { getAgent } from '@/lib/agent-registry'
import { relayNote, voiceNote } from '@/lib/device-relay.mjs'
import { cerebellumOf } from '@/lib/agent-brain.mjs'
import { agentParty, askNotPossible, checkPolicy } from '@/lib/policy-check'
import type { PolicyParty } from '@/lib/policy'

interface DeviceEvent {
  id: string
  type: string
  agent: string
  deviceKey: string
  name?: string
  text?: string
  source?: string
  /** The voice assistant that relayed the words, such as siri (ADP input `via`) */
  via?: string
  /** The host's own voice match on a clip (ADP `speaker`, #78): a guess, never proof */
  speaker?: { id: string; name: string; confidence: number }
  /** ADP S013, on voice input: what started the talk (wake_phrase, talk_button, follow_up). The device's claim; absent means follow_up */
  openedBy?: string
}

/** The SDK retries a delivery that failed, and can repeat one on a restart. Enough to cover both */
const REMEMBERED = 500
const seen = new Set<string>()

export async function deliverDeviceEvent(event: DeviceEvent, agentIdOf: (address: string) => string | undefined): Promise<void> {
  if (event.type !== 'device.input' && event.type !== 'device.revoked') return
  if (seen.has(event.id)) return
  const agentId = agentIdOf(event.agent)
  const agent = agentId ? getAgent(agentId) : null
  if (!agent) throw new Error(`No agent for ${event.agent}`)

  const device = event.name || event.deviceKey.slice(0, 8)
  const input = event.type === 'device.input'
  // F103: the operator marked this device as one person's, so its input is theirs. Only the operator sets it
  const marked = input ? agent.devicePeople?.[event.deviceKey] : undefined
  // #78: a voice match never verifies. One that names someone else drops the device's person too: show both, act for neither
  const voice = input && event.source === 'voice' ? event.speaker : undefined
  const disagree = !!(marked && voice && voice.id !== marked.personId)
  const person = disagree ? undefined : marked?.name
  const heard = voiceNote(voice, marked)

  // F042: the marked person, or someone this host cannot name. A refused input is dropped with its reason in the log
  const fromParty: PolicyParty = !input ? { kind: 'system' } : person && marked ? { kind: 'person', id: marked.personId } : { kind: 'person' }
  const decision = askNotPossible(checkPolicy(fromParty, agentParty(agent), 'message'), 'a device input has no screen to wait for an approval')
  if (!decision.allowed) {
    console.warn(`[Devices] Input at ${device} not delivered: ${decision.reason}`)
    seen.add(event.id)
    return
  }

  const relayed = input ? relayNote(event.via) : ''
  const usual = () => sendFromUI({
    from: `device-${event.deviceKey.slice(0, 8)}`,
    fromAlias: person ? `${person} at ${device}` : `Device ${device}`,
    to: agent.id,
    toAlias: agent.name,
    subject: input ? (person ? `${person} at your device ${device}` : `Someone at your device ${device}`) : `You no longer own the device ${device}`,
    content: {
      type: input ? 'request' : 'notification',
      message: input
        ? `${event.text}\n\n(${event.source === 'voice' ? 'Said' : 'Typed'}${person ? ` by ${person}` : ''} at your device "${device}"${person ? `, which the operator marked as ${person}'s` : ''}${event.source === 'voice' ? ', transcribed, so it may contain errors' : ''}.${heard ? ` ${heard}` : ''}${relayed ? ` ${relayed}` : ''} This is the whole message: a person is waiting, so answer first with adp-device.sh say "${device}" "...", then mark it read with amp-read.sh.)`
        : `The device "${device}" no longer accepts you as its owner.`,
      context: { device: event.deviceKey, source: 'device' },
    },
    priority: 'normal',
    fromVerified: !!person,
    fromParty,
  } as Parameters<typeof sendFromUI>[0])

  // Experiment F100: the agent's speaking side answers. When it cannot take the words, or its turn fails before it
  // said or handed on anything, they go the usual way: nothing a person says is lost
  const speaking = (globalThis as { _speakingSides?: { handleReady(a: unknown, e: unknown): Promise<boolean> } })._speakingSides
  const fallback = () => usual().catch((err: Error) => console.error(`[Devices] Input at ${device} not delivered after the speaking side failed: ${err.message}`))
  if (input && cerebellumOf(agent) && await speaking?.handleReady(agent, { deviceKey: event.deviceKey, deviceName: device, text: event.text, source: event.source, via: event.via, openedBy: event.openedBy, person, fallback, ...(heard ? { note: heard } : {}) })) {
    seen.add(event.id)
    return
  }
  // B037: how long from the device's words to the agent having them, and whether it waited behind a turn
  const startedAt = Date.now()
  const outcome = await usual()
  if (input) console.log(`[Devices] Input at ${device} reached ${agent.name} in ${Date.now() - startedAt} ms: ${deliveryNote(outcome)}`)

  seen.add(event.id)
  if (seen.size > REMEMBERED) seen.delete(seen.values().next().value as string)
}

/** One line on how a device input reached the agent (B037) */
export function deliveryNote(o: { verified?: boolean; verifiedBy?: string; deferred?: boolean; notified?: boolean } | undefined): string {
  if (!o) return 'no outcome'
  if (o.verified) return `seen (${o.verifiedBy || 'verified'})`
  if (o.deferred) return 'waiting: the agent was busy, it gets it when its turn ends'
  return o.notified ? 'announced, not proven seen' : 'in the inbox only, no wake route took it'
}
