import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

// call:said may name its call (F033): the host takes the turn only for a live call between this agent and the phone's person
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-callturn-'))
vi.spyOn(os, 'homedir').mockReturnValue(home)
const { createCall, applyCallEvent, callTurnRefusal } = await import('@/lib/call-store')

const PERSON = 'f3b1c2d4-0000-4000-8000-000000000001'
const agent = { id: 'a-1', name: 'titania' }
let n = 0
const accept = (id: string) => applyCallEvent(id, { type: 'rtc:accept', callId: id, eventId: `e${++n}`, actor: `person:${PERSON}`, deviceId: 'device-ana-1' } as any)

beforeEach(() => fs.rmSync(path.join(home, '.aimaestro'), { recursive: true, force: true }))

describe('callTurnRefusal', () => {
  it('takes a turn on an accepted call between this agent and the phone\'s person, either direction', () => {
    const out = createCall('agent:titania', `person:${PERSON}`, 60_000)
    expect(accept(out.callId)).toMatchObject({ ok: true })
    expect(callTurnRefusal(out.callId, agent, PERSON)).toBeNull()
    const inbound = createCall(`person:${PERSON}`, 'titania@host.local', 60_000)
    expect(applyCallEvent(inbound.callId, { type: 'rtc:accept', callId: inbound.callId, eventId: `e${++n}`, actor: 'titania@host.local', deviceId: 'agent-session' } as any)).toMatchObject({ ok: true })
    expect(callTurnRefusal(inbound.callId, agent, PERSON)).toBeNull()
  })

  it('refuses a call still ringing, another agent\'s call, another person\'s phone, an unpaired phone and a made-up id', () => {
    const c = createCall('agent:titania', `person:${PERSON}`, 60_000)
    expect(callTurnRefusal(c.callId, agent, PERSON)).toMatch(/the call is inviting/)
    accept(c.callId)
    expect(callTurnRefusal(c.callId, { id: 'a-2', name: 'oberon' }, PERSON)).toMatch(/not between/)
    expect(callTurnRefusal(c.callId, agent, 'f3b1c2d4-0000-4000-8000-000000000002')).toMatch(/not between/)
    expect(callTurnRefusal(c.callId, agent, null)).toMatch(/approved key/)
    expect(callTurnRefusal('call-00000000', agent, PERSON)).toMatch(/no such call/)
    expect(callTurnRefusal('../etc', agent, PERSON)).toMatch(/not a call id/)
  })
})
