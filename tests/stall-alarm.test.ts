/**
 * F013 stall alarm (lib/stall-alarm.ts): an agent left in Needs you, or Working with no progress, tells a person once,
 * again only after a backoff, clears when it moves on, and only its own host alarms it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/hosts-config', async (o) => ({ ...(await o<object>()), isSelf: (id: string) => id === 'here' }))

import { checkStalls, resetStalls, stallOf, stallThresholds, REPEAT_MS, type StallDeps } from '@/lib/stall-alarm'
import { stallFromActivity, type SessionActivityMap } from '@/lib/agent-presence'
import type { Agent } from '@/types/agent'

const MIN = 60_000
const T0 = Date.parse('2026-12-01T10:00:00Z')
const bob = { id: 'a-bob', name: 'bob', hostId: 'here', lifecycle: 'running' } as unknown as Agent

function setup(agents: Agent[] = [bob]) {
  let now = T0
  let activity: SessionActivityMap = {}
  const sent: string[] = []
  const deps: StallDeps = {
    agents: async () => agents,
    activity: async () => activity,
    notify: (id, kind, minutes) => { sent.push(`${id}:${kind}:${minutes}`) },
    now: () => now,
    env: {},
  }
  return {
    deps, sent,
    at: (min: number) => { now = T0 + min * MIN },
    feed: (a: SessionActivityMap) => { activity = a },
  }
}

const waiting = { lastActivity: new Date(T0).toISOString(), status: 'waiting' as const, hookStatus: 'permission_request' }
const working = (lastMin: number) => ({ lastActivity: new Date(T0 + lastMin * MIN).toISOString(), status: 'active' as const, hookStatus: 'active' })

beforeEach(() => resetStalls())

describe('stall alarm', () => {
  it('needs-you: tells a person once the wait passes the threshold, not before', async () => {
    const s = setup()
    s.feed({ bob: waiting })
    await checkStalls(s.deps)
    s.at(14); await checkStalls(s.deps)
    expect(s.sent).toEqual([])
    expect(stallOf('a-bob')).toBeUndefined()
    s.at(15); await checkStalls(s.deps)
    expect(s.sent).toEqual(['a-bob:needs-you:15'])
    expect(stallOf('a-bob')).toEqual({ kind: 'needs-you', since: new Date(T0).toISOString() })
  })

  it('needs-you: a blocked startup counts too (the feed says waiting with a reason)', async () => {
    const s = setup()
    s.feed({ bob: { lastActivity: new Date(T0).toISOString(), status: 'waiting', blocked: 'startup blocked: Do you trust this folder?' } })
    await checkStalls(s.deps)
    s.at(15); await checkStalls(s.deps)
    expect(s.sent).toEqual(['a-bob:needs-you:15'])
  })

  it('working: no activity for the threshold is a stall; activity keeps it quiet', async () => {
    const s = setup()
    s.feed({ bob: working(0) })
    s.at(9); await checkStalls(s.deps)
    expect(s.sent).toEqual([])
    s.feed({ bob: working(8) }) // a tool batch came back: progress
    s.at(12); await checkStalls(s.deps)
    expect(s.sent).toEqual([])
    s.at(18); await checkStalls(s.deps)
    expect(s.sent).toEqual(['a-bob:working:10'])
    expect(stallOf('a-bob')?.kind).toBe('working')
  })

  it('backoff: never every pass; again after each REPEAT_MS step, then quiet', async () => {
    const s = setup()
    s.feed({ bob: waiting })
    await checkStalls(s.deps)
    for (let m = 15; m <= 15 + 60 * 24; m++) { s.at(m); await checkStalls(s.deps) }
    const first = 15, second = first + REPEAT_MS[0] / MIN, third = second + REPEAT_MS[1] / MIN
    expect(s.sent).toEqual([`a-bob:needs-you:${first}`, `a-bob:needs-you:${second}`, `a-bob:needs-you:${third}`])
  })

  it('clears when the agent moves on, and a new stall starts over', async () => {
    const s = setup()
    s.feed({ bob: waiting })
    await checkStalls(s.deps)
    s.at(15); await checkStalls(s.deps)
    s.feed({ bob: { lastActivity: new Date(T0 + 16 * MIN).toISOString(), status: 'idle', hookStatus: 'idle' } })
    s.at(16); await checkStalls(s.deps)
    expect(stallOf('a-bob')).toBeUndefined()
    s.feed({ bob: waiting })
    s.at(17); await checkStalls(s.deps)
    s.at(31); await checkStalls(s.deps)
    expect(s.sent).toEqual(['a-bob:needs-you:15'])
    s.at(32); await checkStalls(s.deps)
    expect(s.sent).toEqual(['a-bob:needs-you:15', 'a-bob:needs-you:15'])
  })

  it('an offline agent is not alarmed, whatever an old report says', async () => {
    const s = setup([{ ...bob, lifecycle: 'hibernated' } as Agent])
    s.feed({ bob: waiting })
    await checkStalls(s.deps)
    s.at(60); await checkStalls(s.deps)
    expect(s.sent).toEqual([])
  })

  it('multi-host: only the host the agent lives on alarms it; the others read the alarm from its feed', async () => {
    const remote = { id: 'a-ann', name: 'ann', hostId: 'there', lifecycle: 'running' } as unknown as Agent
    const s = setup([bob, remote])
    // Even if a peer copy of ann reached this feed, under both keys, this host sends nothing for her
    s.feed({ bob: waiting, ann: { ...waiting, hostId: 'there' }, 'ann@there': { ...waiting, hostId: 'there' } })
    await checkStalls(s.deps)
    s.at(60); await checkStalls(s.deps)
    expect(s.sent).toEqual(['a-bob:needs-you:60'])
    expect(stallOf('a-ann')).toBeUndefined()
    // The page on this host shows ann's alarm as her own host published it
    const stall = { kind: 'working' as const, since: new Date(T0).toISOString() }
    const feed: SessionActivityMap = { 'ann@there': { ...working(0), hostId: 'there', stall }, ann: { ...working(0), stall: undefined } }
    expect(stallFromActivity(feed, { id: 'a-ann', name: 'ann', hostId: 'there' })).toEqual(stall)
    expect(stallFromActivity(feed, { id: 'a-ann', name: 'ann', hostId: 'there', hostUnreachable: true })).toBeUndefined()
  })

  it('thresholds come from the host environment; 0 turns a kind off', async () => {
    expect(stallThresholds({})).toEqual({ 'needs-you': 15 * MIN, working: 10 * MIN })
    expect(stallThresholds({ AIM_STALL_NEEDS_YOU_MINUTES: '5', AIM_STALL_WORKING_MINUTES: 'x' })).toEqual({ 'needs-you': 5 * MIN, working: 10 * MIN })
    const s = setup()
    s.deps.env = { AIM_STALL_NEEDS_YOU_MINUTES: '0' }
    s.feed({ bob: waiting })
    await checkStalls(s.deps)
    s.at(120); await checkStalls(s.deps)
    expect(s.sent).toEqual([])
  })
})
