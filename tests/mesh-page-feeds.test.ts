import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

vi.mock('@/services/projects-service', () => ({ listProjects: () => ({ data: { projects: [{ id: 'p1' }] }, status: 200 }), assignedProjectCards: () => [] }))
vi.mock('@/services/agent-tasks-service', () => ({ getOpenTasks: () => ({ data: { cards: [] }, status: 200 }), getTaskSummary: () => ({ data: { agents: { a1: { open: 1, waiting: 0, waitingOnOperator: 0 } } }, status: 200 }), coOwnedCards: () => [] }))
vi.mock('@/services/orgs-service', () => ({ listOrgs: () => ({ data: { organizations: [], defaultOrg: 'x' }, status: 200 }) }))
vi.mock('@/services/teams-service', () => ({ listAllTeams: () => ({ data: { teams: [] }, status: 200 }) }))
vi.mock('@/services/people-service', () => ({ listPeople: () => ({ data: { people: [] }, status: 200 }) }))
vi.mock('@/services/person-devices-service', () => ({ listDevices: () => ({ data: { devices: [] }, status: 200 }) }))
const peerHosts: any[] = []
vi.mock('@/lib/hosts-config', () => ({ getPeerHosts: () => peerHosts }))

const { meshFeedView, localFeed, PAGE_FEEDS } = await import('@/services/mesh-feeds-service')
const { peerFeed } = await import('@/services/shared-state')
const { fetchFeedFromHosts } = await import('@/lib/mesh-fetch')
const { askPeer, resetPeerFallback } = await import('@/lib/peer-fallback')

beforeEach(() => { peerHosts.length = 0; resetPeerFallback() })
afterEach(() => { for (const f of PAGE_FEEDS) peerFeed(f).clear(); vi.unstubAllGlobals() })

const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })

describe('page feeds over /mesh', () => {
  it('publishes this host\'s whole answer as one item, and serves it with the connected peers\' copies', async () => {
    expect(await localFeed('projects')).toEqual({ all: { projects: [{ id: 'p1' }] } })
    peerFeed('projects').set('mac-mini', { items: { all: { projects: [{ id: 'p2' }] } }, seq: 1, okAt: 1, connected: true })
    expect((await meshFeedView('projects')).data).toEqual({ self: { projects: [{ id: 'p1' }] }, peers: [{ hostId: 'mac-mini', data: { projects: [{ id: 'p2' }] } }], unreachable: [], absent: [] })
    expect((await meshFeedView('nope')).status).toBe(404)
  })

  it('a peer off the mesh is asked by this host for its own answer only; an old one is absent, a dead one unreachable', async () => {
    peerHosts.push({ id: 'mac-mini', url: 'http://mini' }, { id: 'lola', url: 'http://lola/' }, { id: 'old', url: 'http://old' }, { id: 'dead', url: 'http://dead' }, { id: 'off', url: 'http://off', enabled: false })
    peerFeed('projects').set('mac-mini', { items: { all: { projects: ['p2'] } }, seq: 1, okAt: 1, connected: true })
    const f = vi.fn(async (url: string) => {
      if (url === 'http://lola/api/mesh/projects?local=1') return json({ self: { projects: ['p3'] }, peers: [] })
      if (url.startsWith('http://old')) return json({}, 404)
      throw new Error('down')
    })
    vi.stubGlobal('fetch', f)
    const v = (await meshFeedView('projects')).data!
    expect(v.peers).toEqual([{ hostId: 'mac-mini', data: { projects: ['p2'] } }, { hostId: 'lola', data: { projects: ['p3'] } }])
    expect(v.absent).toEqual(['old'])
    expect(v.unreachable).toEqual(['dead'])
    expect(f.mock.calls.map(c => c[0]).sort()).toEqual(['http://dead/api/mesh/projects?local=1', 'http://lola/api/mesh/projects?local=1', 'http://old/api/mesh/projects?local=1'])
  })

  it('?local=1 answers for this host only and asks nobody (a fallback never fans out again)', async () => {
    peerHosts.push({ id: 'lola', url: 'http://lola' })
    peerFeed('projects').set('mac-mini', { items: { all: { projects: ['p2'] } }, seq: 1, okAt: 1, connected: true })
    const f = vi.fn(); vi.stubGlobal('fetch', f)
    expect((await meshFeedView('projects', { local: true })).data).toEqual({ self: { projects: [{ id: 'p1' }] }, peers: [], unreachable: [], absent: [] })
    expect(f).not.toHaveBeenCalled()
  })

  it('the page asks only its own host, and a host missing from the answer reads as down', async () => {
    const hosts: any[] = [{ id: 'me', name: 'me', url: 'http://me', isSelf: true }, { id: 'mac-mini', name: 'mini', url: 'http://mini/' }, { id: 'lola', name: 'lola', url: 'http://lola' }, { id: 'old', url: 'http://old' }, { id: 'off', url: 'http://off', enabled: false }]
    const f = vi.fn(async (url: string) => {
      if (url === '/api/mesh/orgs') return json({ self: { o: 1 }, peers: [{ hostId: 'mac-mini', data: { o: 2 } }], unreachable: ['lola'], absent: ['old'] })
      throw new Error('unexpected ' + url)
    })
    vi.stubGlobal('fetch', f)
    const r = await fetchFeedFromHosts<any>(hosts, 'orgs', '/api/orgs', 1000, { missingIsEmpty: true })
    expect(r.map(a => [a.host.id, a.ok, a.base, a.data])).toEqual([['me', true, '', { o: 1 }], ['mac-mini', true, 'http://mini', { o: 2 }], ['lola', false, 'http://lola', null], ['old', true, 'http://old', null]])
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('when its own host does not answer, every host reads as down and no other host is asked', async () => {
    const f = vi.fn(async () => { throw new Error('own host down') }); vi.stubGlobal('fetch', f)
    const r = await fetchFeedFromHosts<any>([{ id: 'me', url: '', isSelf: true } as any, { id: 'x', url: 'http://x' } as any], 'projects', '/api/projects')
    expect(r.map(a => a.ok)).toEqual([false, false])
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('askPeer: one probe for every page, with a backoff', () => {
  it('a dead peer is asked once until its backoff passes, then again; a good answer is reused for a while', async () => {
    let t = 0
    const now = () => t
    const f = vi.fn(async () => { throw new Error('down') }) as any
    const host: any = { id: 'dead', url: 'http://dead' }
    await Promise.all([askPeer(host, '/p', { now, fetchImpl: f }), askPeer(host, '/p', { now, fetchImpl: f })])
    t = 20_000; await askPeer(host, '/p', { now, fetchImpl: f })
    expect(f).toHaveBeenCalledTimes(1)
    t = 31_000; await askPeer(host, '/p', { now, fetchImpl: f })
    expect(f).toHaveBeenCalledTimes(2)
    t = 31_000 + 59_000; await askPeer(host, '/p', { now, fetchImpl: f })   // the wait doubled to 60 s
    expect(f).toHaveBeenCalledTimes(2)
    const ok = vi.fn(async () => json({ a: 1 })) as any
    t = 31_000 + 61_000; expect(await askPeer(host, '/p', { now, fetchImpl: ok })).toEqual({ ok: true, status: 200, data: { a: 1 } })
    t += 5_000; await askPeer(host, '/p', { now, fetchImpl: ok })
    expect(ok).toHaveBeenCalledTimes(1)
  })

  it('a slow peer does not hold the page: it answers not reachable (or its last answer) and the late answer is kept', async () => {
    let t = 0
    const now = () => t
    let answer!: (r: unknown) => void
    const slow = vi.fn(() => new Promise(r => { answer = r })) as any
    const host: any = { id: 'slow', url: 'http://slow' }
    expect(await askPeer(host, '/p', { now, fetchImpl: slow, waitMs: 10 })).toEqual({ ok: false })
    answer(json({ a: 1 }))
    await new Promise(r => setTimeout(r, 0))
    // The late answer is there for the next page, without asking again
    expect(await askPeer(host, '/p', { now, fetchImpl: slow, waitMs: 10 })).toEqual({ ok: true, status: 200, data: { a: 1 } })
    expect(slow).toHaveBeenCalledTimes(1)
    // Stale and slow again: the last good answer is served while it is asked again
    t = 20_000
    expect(await askPeer(host, '/p', { now, fetchImpl: slow, waitMs: 10 })).toEqual({ ok: true, status: 200, data: { a: 1 } })
    expect(slow).toHaveBeenCalledTimes(2)
  })
})
