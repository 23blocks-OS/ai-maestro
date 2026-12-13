/** F089 step 1: the directory merges per field, converges through any peer, and remembers deletes */
import { describe, it, expect } from 'vitest'
import { mergeEntry, writeLocal, syncLocal, forgetHome, newer, valuesOf, entryKey, TOMBSTONE_MS, FUTURE_MS, type Directory } from '@/lib/mesh-directory'

const T = 1_800_000_000_000
const exchange = (from: Directory, to: Directory, now = T) => { for (const e of Object.values(from)) mergeEntry(to, JSON.parse(JSON.stringify(e)), now) }
const v = (d: Directory, type: 'agent' | 'person', id: string) => valuesOf(d[entryKey(type, id)])

describe('mesh directory (F089)', () => {
  it('orders stamps by version, then time, then host', () => {
    expect(newer({ v: 2, t: 1, h: 'a' }, { v: 1, t: 9, h: 'z' })).toBe(true)
    expect(newer({ v: 1, t: 2, h: 'a' }, { v: 1, t: 1, h: 'z' })).toBe(true)
    expect(newer({ v: 1, t: 1, h: 'b' }, { v: 1, t: 1, h: 'a' })).toBe(true)
    expect(newer({ v: 1, t: 1, h: 'a' }, { v: 1, t: 1, h: 'a' })).toBe(false)
  })

  it('a host that sleeps is still known, through any peer', () => {
    const mini: Directory = {}, mac: Directory = {}, book: Directory = {}
    syncLocal(mini, [{ type: 'agent', id: 'a1', values: { name: 'lola', address: 'lola@town.aimaestro.local' } }], 'mini', T)
    exchange(mini, mac)          // mini -> mac, then mini sleeps
    exchange(mac, book)          // book only ever talks to mac
    expect(v(book, 'agent', 'a1')).toMatchObject({ name: 'lola', home: 'mini', deleted: false })
  })

  it('fields merge one by one, and both sides converge', () => {
    const a: Directory = {}, b: Directory = {}
    writeLocal(a, 'person', 'p1', { name: 'Ana', address: 'p-p1@t' }, 'A', T)
    exchange(a, b)
    writeLocal(a, 'person', 'p1', { name: 'Ana María' }, 'A', T + 1)   // a renames
    writeLocal(b, 'person', 'p1', { org: 'acme' }, 'B', T + 2)         // b adds a field
    exchange(a, b); exchange(b, a)
    expect(v(a, 'person', 'p1')).toEqual(v(b, 'person', 'p1'))
    expect(v(a, 'person', 'p1')).toMatchObject({ name: 'Ana María', org: 'acme' })
  })

  it('an unchanged value gets no new stamp, so the gossip stops', () => {
    const a: Directory = {}
    expect(writeLocal(a, 'agent', 'x', { name: 'n' }, 'A', T)).toBe(true)
    expect(writeLocal(a, 'agent', 'x', { name: 'n' }, 'A', T + 5)).toBe(false)
    const b: Directory = {}
    exchange(a, b)
    expect(Object.values(b).some((e) => mergeEntry(a, e, T))).toBe(false)
  })

  it('a removed entity is a tombstone an old copy cannot undo, forgotten after 180 days', () => {
    const home: Directory = {}, peer: Directory = {}
    syncLocal(home, [{ type: 'agent', id: 'a1', values: { name: 'old' } }], 'H', T)
    exchange(home, peer)
    const stale = JSON.parse(JSON.stringify(peer))
    syncLocal(home, [], 'H', T + 10)                                    // the agent is deleted
    exchange(stale, home)                                               // an old copy comes back
    expect(v(home, 'agent', 'a1').deleted).toBe(true)
    syncLocal(home, [], 'H', T + 10 + TOMBSTONE_MS + 1)
    expect(home[entryKey('agent', 'a1')]).toBeUndefined()
  })

  it('a home can move: the new host writes over the old one', () => {
    const a: Directory = {}, b: Directory = {}
    syncLocal(a, [{ type: 'agent', id: 'm', values: { name: 'mover' } }], 'A', T)
    exchange(a, b)
    syncLocal(b, [{ type: 'agent', id: 'm', values: { name: 'mover' } }], 'B', T + 100)   // now runs on B
    syncLocal(a, [], 'A', T + 50)                                                          // A tombstoned it earlier
    exchange(a, b); exchange(b, a)
    expect(v(a, 'agent', 'm')).toMatchObject({ home: 'B' })
    // A's tombstone outranked B's untouched deleted flag; B's next sync puts it right, and A leaves it alone
    syncLocal(b, [{ type: 'agent', id: 'm', values: { name: 'mover' } }], 'B', T + 200)
    syncLocal(a, [], 'A', T + 210)
    exchange(b, a); exchange(a, b)
    expect(v(a, 'agent', 'm')).toMatchObject({ home: 'B', deleted: false })
    expect(v(b, 'agent', 'm')).toEqual(v(a, 'agent', 'm'))
  })

  it('refuses a stamp from the future, and junk', () => {
    const d: Directory = {}
    expect(mergeEntry(d, { type: 'agent', id: 'x', fields: { name: { value: 'evil', v: 99, t: T + FUTURE_MS + 1, h: 'Z' } } }, T)).toBe(false)
    expect(mergeEntry(d, { type: 'robot' as any, id: 'x', fields: {} }, T)).toBe(false)
    expect(mergeEntry(d, null as any, T)).toBe(false)
  })
})

describe('stale directory entries (B063 rules 2-6)', () => {
  const lola = { type: 'agent' as const, id: 'l1', values: { name: 'lola' } }
  const crm = { type: 'agent' as const, id: 'c1', values: { name: 'crm' } }

  it('rule 2: a host whose id changed tombstones what it no longer holds under the old id, and rewrites what it holds', () => {
    const host: Directory = {}, peer: Directory = {}
    syncLocal(host, [lola, crm], 'a', T)                              // the host was called "a"
    exchange(host, peer)
    // now it is "b", with "a" kept as an alias, and it holds only lola
    const isMine = (h: string) => h === 'a' || h === 'b'
    syncLocal(host, [lola], 'b', T + 10, isMine)
    expect(v(host, 'agent', 'l1')).toMatchObject({ home: 'b', deleted: false })
    expect(v(host, 'agent', 'c1')).toMatchObject({ home: 'a', deleted: true })
    exchange(host, peer, T + 20)
    expect(v(peer, 'agent', 'c1').deleted).toBe(true)
    expect(v(peer, 'agent', 'l1')).toMatchObject({ home: 'b', deleted: false })
    // without the alias list (an older version), the old-id entry stays live
    const old: Directory = {}
    syncLocal(old, [lola, crm], 'a', T)
    syncLocal(old, [lola], 'b', T + 10)
    expect(v(old, 'agent', 'c1').deleted).toBe(false)
  })

  it('rule 3: a move writes the new home first, so neither side ever sees the agent deleted, whatever the order', () => {
    for (const targetFirst of [true, false]) {
      const src: Directory = {}, dst: Directory = {}
      syncLocal(src, [lola], 'src', T)
      exchange(src, dst)
      writeLocal(src, 'agent', 'l1', { home: 'dst' }, 'src', T + 5)   // the move, after the target proved the key
      syncLocal(src, [], 'src', T + 6)                                 // the agent is gone here: the entry is left alone
      expect(v(src, 'agent', 'l1')).toMatchObject({ home: 'dst', deleted: false })
      if (targetFirst) { syncLocal(dst, [lola], 'dst', T + 7); exchange(dst, src, T + 8); exchange(src, dst, T + 8) }
      else { exchange(src, dst, T + 8); expect(v(dst, 'agent', 'l1')).toMatchObject({ home: 'dst', deleted: false }); syncLocal(dst, [lola], 'dst', T + 9); exchange(dst, src, T + 10) }
      for (const d of [src, dst]) expect(v(d, 'agent', 'l1')).toMatchObject({ home: 'dst', deleted: false })
    }
  })

  it('rule 4: forgetting a retired host tombstones its live entries everywhere, and a peer\'s old copy does not bring them back', () => {
    const old: Directory = {}, here: Directory = {}, peer: Directory = {}
    syncLocal(old, [lola, crm], 'old', T)
    writeLocal(old, 'agent', 'c1', { deleted: true }, 'old', T + 1)      // one already gone
    exchange(old, here); exchange(old, peer)
    syncLocal(here, [{ type: 'agent', id: 'x', values: { name: 'mine' } }], 'here', T + 2)
    expect(forgetHome(here, 'old', 'here', T + 3)).toBe(1)              // lola only; crm was a tombstone already
    expect(here[entryKey('agent', 'l1')].fields.deleted).toMatchObject({ value: true, h: 'here' })
    expect(v(here, 'agent', 'x').deleted).toBe(false)                   // another home is not touched
    exchange(peer, here, T + 4)                                         // the peer's live copy merges in
    expect(v(here, 'agent', 'l1').deleted).toBe(true)
    exchange(here, peer, T + 4)
    expect(v(peer, 'agent', 'l1').deleted).toBe(true)
    expect(forgetHome(here, 'old', 'here', T + 5)).toBe(0)
  })

  it('rule 5: no host tombstones another host\'s entries on its own, known or not', () => {
    const old: Directory = {}, here: Directory = {}
    syncLocal(old, [lola], 'old', T)
    exchange(old, here)
    // "old" is not in here's hosts.json and never writes again: here's syncs leave the entry live, months later too
    syncLocal(here, [], 'here', T + 10, (h) => h === 'here')
    syncLocal(here, [], 'here', T + TOMBSTONE_MS + 10, (h) => h === 'here')
    expect(v(here, 'agent', 'l1')).toMatchObject({ home: 'old', deleted: false })
  })

  it('rule 6: a forgotten host that comes back holding the agent wins it back within one poll', () => {
    const old: Directory = {}, here: Directory = {}
    syncLocal(old, [lola, crm], 'old', T)
    exchange(old, here)
    forgetHome(here, 'old', 'here', T + 10)
    exchange(here, old, T + 20)                                          // old comes back and merges the tombstones
    expect(v(old, 'agent', 'l1').deleted).toBe(true)
    syncLocal(old, [lola], 'old', T + 30)                               // it still holds lola, not crm
    expect(old[entryKey('agent', 'l1')].fields.deleted.v).toBeGreaterThan(here[entryKey('agent', 'l1')].fields.deleted.v)
    exchange(old, here, T + 40)
    expect(v(here, 'agent', 'l1')).toMatchObject({ home: 'old', deleted: false })
    expect(v(here, 'agent', 'c1').deleted).toBe(true)
  })

  it('an older computer (merge only, the old syncLocal) passes the tombstones on to a third', () => {
    const old: Directory = {}, here: Directory = {}, older: Directory = {}, third: Directory = {}
    syncLocal(old, [lola], 'old', T)
    exchange(old, here); exchange(old, older); exchange(old, third)
    forgetHome(here, 'old', 'here', T + 10)
    exchange(here, older, T + 20)
    syncLocal(older, [], 'older', T + 21)                                // today's rule: only its own home
    exchange(older, third, T + 22)
    expect(v(third, 'agent', 'l1').deleted).toBe(true)
  })
})

import http from 'http'
import { afterEach } from 'vitest'
import { createMesh } from '@/lib/mesh-sync.mjs'

describe('the directory feed over real mesh sockets', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { cleanups.splice(0).forEach((f) => f()) })
  const until = async (fn: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 20)) } }

  // As server.mjs wires it: the feed publishes a copy of the whole directory, peers merge what they receive
  async function host(id: string, own: () => any[], peers: () => Array<{ id: string; url: string }>) {
    const dir: Directory = {}
    const mesh = createMesh({
      selfId: id, version: 't', getPeers: peers, log: () => {},
      feeds: { directory: { pollMs: 100, polledOnly: true, get: async () => { syncLocal(dir, own(), id); return structuredClone(dir) } } },
      copies: { directory: new Map() },
      onRemoteChange: (feed: string, _h: string, _k: string, info: any) => { if (feed === 'directory' && info) mergeEntry(dir, info) },
    } as any)
    const server = http.createServer()
    server.on('upgrade', (req, sock, head) => mesh.handleUpgrade(req, sock, head))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    cleanups.push(() => { mesh.stop(); server.close() })
    return { mesh, dir, url: `http://127.0.0.1:${(server.address() as any).port}` }
  }

  it('reaches a host that never talks to the owner, and survives the owner going away', async () => {
    const a = await host('a', () => [{ type: 'agent', id: 'x1', values: { name: 'dahlia', addresses: ['ai-maestro-app@t'] } }], () => [])
    const b = await host('b', () => [], () => [{ id: 'a', url: a.url }])
    const c = await host('c', () => [], () => [{ id: 'b', url: b.url }])
    b.mesh.start(); c.mesh.start()
    await until(() => valuesOf(c.dir[entryKey('agent', 'x1')] ?? { fields: {} } as any).name === 'dahlia')
    a.mesh.stop()
    await new Promise((r) => setTimeout(r, 300))
    for (const h of [b, c]) expect(valuesOf(h.dir[entryKey('agent', 'x1')])).toMatchObject({ name: 'dahlia', home: 'a', deleted: false })
  })
})
