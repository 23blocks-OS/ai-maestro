/**
 * Calls Service
 *
 * A call between a caller and a callee (a person or an agent) moves through the states in
 * lib/amp-rtc.ts. This service creates calls and applies events to them; the store arbitrates
 * who answered first. No media here: a call is signalling only until the audio layer exists
 * (F052). No login, by design: `actor` is claimed by whoever sends the event, as everywhere in
 * AI Maestro the network is the trust boundary.
 */

import type { Caller } from '@/lib/caller-identity'
import { createCall, getCall, listCalls, applyCallEvent, isCallId } from '@/lib/call-store'
import { pushCall } from '@/lib/push-expo'
import { RTC_EVENT_TYPES, type RTCCall, type RTCEvent } from '@/lib/amp-rtc'
import { checkPolicy, holdForApproval, resolveParty } from '@/lib/policy-check'
import { policyDeniedResult } from '@/lib/policy'
import { type ServiceResult, missingField, invalidField, notFound, serviceError, operationFailed, forbidden } from '@/services/service-errors'
import { getAgent, getAgentByNameAnyHost } from '@/lib/agent-registry'
import { cerebellumOf } from '@/lib/agent-brain.mjs'
import { personIdFromAddress } from '@/lib/person-address'
import { isSelf } from '@/lib/hosts-config'
import { canRun } from '@/lib/host-capabilities'

/**
 * A call is a voice conversation, so only an agent with a fast voice (a Jarvis agent with its cerebellum on) calls or is
 * called. An agent this host does not know (another host's) is left to its own host. Persons are never refused here.
 */
function voicelessAgent(ref: string): string | null {
  if (ref.startsWith('person:') || personIdFromAddress(ref)) return null
  const name = (ref.startsWith('agent:') ? ref.slice(6) : ref).split('@')[0]
  const agent = getAgent(name) || getAgentByNameAnyHost(name)
  return agent && !cerebellumOf(agent) ? agent.name : null
}

const isPerson = (ref: string) => ref.startsWith('person:') || !!personIdFromAddress(ref)

/** A fast-voice agent that lives on this host: it answers a person's call itself, at once (F033) */
function answeringAgent(ref: string) {
  if (isPerson(ref)) return null
  const agent = getAgent((ref.startsWith('agent:') ? ref.slice(6) : ref).split('@')[0])
  return agent && (!agent.hostId || isSelf(agent.hostId)) && cerebellumOf(agent) ? agent : null
}

const PARTY = /^[A-Za-z0-9][A-Za-z0-9@._:-]{0,127}$/
// 2026-11-23: 30 s ran out while a phone woke, opened the app and found the call (Lola rang Juan; the call was gone)
const DEFAULT_TTL_S = 75
const MAX_TTL_S = 120

const party = (v: unknown) => typeof v === 'string' && PARTY.test(v)

const LIVE = new Set(['inviting', 'ringing', 'accepted', 'connected'])

/** The app polls this for its own calls: ?callee=person:<id>&active=1 */
export function getCalls(opts: { caller?: string | null; callee?: string | null; active?: boolean } = {}): ServiceResult<{ calls: RTCCall[] }> {
  const calls = listCalls()
    .filter(c => !opts.caller || c.caller === opts.caller)
    .filter(c => !opts.callee || c.callee === opts.callee)
    .filter(c => !opts.active || LIVE.has(c.state))
  return { data: { calls }, status: 200 }
}

/** `agent:<id>` when the server knows which agent asks (an agent on another machine): it acts only for itself */
const asAgent = (who?: Caller) => (who?.kind === 'agent' ? `agent:${who.agentId}` : null)

export function getCallById(id: string, who?: Caller): ServiceResult<{ call: RTCCall }> {
  const call = getCall(id)
  const me = asAgent(who)
  return call && (!me || call.caller === me || call.callee === me) ? { data: { call }, status: 200 } : notFound('Call', id)
}

/**
 * POST /api/calls. A video call from an agent opens as a meeting room on this host (the phone creates the room and
 * invites the agent), so it rings as video only when this host can run that room for guests and give the agent a
 * voice; otherwise it rings as a voice call and says why, so a video call never rings that cannot open.
 */
export async function startCallFromRequest(params: Record<string, unknown>, can = canRun, who?: Caller): Promise<ServiceResult<{ call: RTCCall; videoRefused?: string; slowVoice?: string }>> {
  const me = asAgent(who)
  if (me && params.caller !== me) return forbidden('An agent calls only as itself')
  let videoRefused: string | undefined
  if (params.video === true && typeof params.caller === 'string' && !isPerson(params.caller)) {
    for (const name of ['publicMeetings', 'agentVoice']) {
      const c = await can(name).catch(() => ({ can: false, why: 'could not check' }))
      if (!c.can) { videoRefused = `${name}: ${c.why}`; break }
    }
  }
  // F109: a fast-voice agent here whose speaking side this host cannot run still talks, through its main session
  // (slower); the call says why, so the app can tell the person instead of leaving them waiting
  let slowVoice: string | undefined
  for (const ref of [params.caller, params.callee]) {
    if (typeof ref !== 'string' || !answeringAgent(ref)) continue
    const c = await can('speakingSide').catch(() => ({ can: false, why: 'could not check' }))
    if (!c.can) slowVoice = `speakingSide: ${c.why}`
    break
  }
  const r = startCall(videoRefused ? { ...params, video: false } : params)
  return r.data && (videoRefused || slowVoice) ? { ...r, data: { ...r.data, ...(videoRefused && { videoRefused }), ...(slowVoice && { slowVoice }) } } : r
}

export function startCall(params: Record<string, unknown>): ServiceResult<{ call: RTCCall }> {
  if (params.caller === undefined || params.caller === '') return missingField('caller')
  if (params.callee === undefined || params.callee === '') return missingField('callee')
  if (!party(params.caller)) return invalidField('caller', 'caller must be an id or address of letters, digits and @ . _ : -')
  if (!party(params.callee)) return invalidField('callee', 'callee must be an id or address of letters, digits and @ . _ : -')
  if (params.caller === params.callee) return invalidField('callee', 'a call needs two parties')
  const ttl = params.ttlSeconds ?? DEFAULT_TTL_S
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl < 1 || ttl > MAX_TTL_S) return invalidField('ttlSeconds', `ttlSeconds must be 1 to ${MAX_TTL_S}`)
  if (params.video !== undefined && typeof params.video !== 'boolean') return invalidField('video', 'video must be true or false')
  for (const ref of [params.caller, params.callee] as string[]) {
    const who = voicelessAgent(ref)
    if (who) return forbidden(`${who} has no fast voice: only a Jarvis agent with its cerebellum on can call or be called`)
  }
  // F042: this host's rules for calls (a rule with action "call", or one for any action)
  const caller = resolveParty(params.caller as string)
  const callee = resolveParty(params.callee as string)
  // A call cannot wait (F118): an ask is refused now with a quarantine entry; approving it lets the next identical call through, once
  const decision = holdForApproval(checkPolicy(caller, callee, 'call'), caller, callee, 'call')
  if (!decision.allowed) return policyDeniedResult(decision)
  try {
    const call = createCall(params.caller as string, params.callee as string, ttl * 1000, Date.now(), params.video === true)
    // A person calling a fast-voice agent here: the agent answers now, through the same state machine as any answer,
    // so the phone has a live call whose callId its voice turns name. Nothing to ring: the callee is an agent.
    // Its media end is this server (the speaking side), already up, so it connects too: only the answering device may
    // send rtc:connected, and that is agent:<id>, which nothing else speaks for. Left accepted, the call timed out
    // 15 s later in the middle of the conversation (2026-12-02, call eac4b22a).
    const agent = isPerson(call.caller) ? answeringAgent(call.callee) : null
    if (agent) {
      const deviceId = `agent:${agent.id}`
      const accepted = applyCallEvent(call.callId, { type: 'rtc:accept', callId: call.callId, eventId: `auto-accept-${call.callId}`, actor: call.callee, deviceId })
      const r = accepted.ok ? applyCallEvent(call.callId, { type: 'rtc:connected', callId: call.callId, eventId: `auto-connect-${call.callId}`, actor: call.callee, deviceId }) : accepted
      if (r.ok) return { data: { call: r.call }, status: 201 }
      console.warn(`[Calls] ${agent.name} could not answer call ${call.callId}: ${r.reason}`)
      return { data: { call: accepted.ok ? accepted.call : call }, status: 201 }
    }
    // Ring the callee's phone. Fire-and-forget: a push must never delay or fail starting the call.
    pushCall(call).catch(err => console.warn('[Push] call push failed:', err))
    return { data: { call }, status: 201 }
  } catch (error) {
    return operationFailed('start call', (error as Error).message)
  }
}

// 410: the call ran out of time; 409: the call is not in a state that takes this event
const REFUSED: Record<string, [number, string]> = {
  invalid_event: [400, 'invalid_request'],
  unauthorized_actor: [403, 'forbidden'],
  expired: [410, 'gone'],
  terminal: [409, 'invalid_state'],
  invalid_transition: [409, 'invalid_state'],
  wrong_device: [409, 'invalid_state'],
}

export function sendCallEvent(id: string, params: Record<string, unknown>, who?: Caller): ServiceResult<{ call: RTCCall; duplicate?: boolean }> {
  if (!isCallId(id)) return invalidField('id', 'not a call id')
  if (!(RTC_EVENT_TYPES as readonly unknown[]).includes(params.type) || params.type === 'rtc:invite') return invalidField('type', `type must be one of: ${RTC_EVENT_TYPES.filter(t => t !== 'rtc:invite').join(', ')}`)
  if (typeof params.eventId !== 'string' || !params.eventId || params.eventId.length > 128) return invalidField('eventId', 'eventId is required (up to 128 characters), repeat it to retry safely')
  if (!party(params.actor)) return invalidField('actor', 'actor is required')
  const me = asAgent(who)
  if (me && params.actor !== me) return forbidden('An agent acts in a call only as itself')
  if (params.deviceId !== undefined && !party(params.deviceId)) return invalidField('deviceId', 'deviceId must be letters, digits and @ . _ : -')
  const event: RTCEvent = { type: params.type as RTCEvent['type'], callId: id, eventId: params.eventId, actor: params.actor as string, deviceId: params.deviceId as string | undefined }
  const result = applyCallEvent(id, event)
  if (result.ok) return { data: { call: result.call, ...(result.duplicate ? { duplicate: true } : {}) }, status: 200 }
  if (result.reason === 'not_found') return notFound('Call', id)
  const [status, code] = REFUSED[result.reason] || [409, 'invalid_state']
  return serviceError(code as 'invalid_state', `The call did not accept ${event.type}: ${result.reason}`, status, { details: { reason: result.reason } })
}
