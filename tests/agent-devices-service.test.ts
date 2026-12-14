import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { once } from 'events'
import type { Server } from 'http'
import { createRequire } from 'module'
import { Controller } from '@/lib/device-sdk/controller.mjs'

const agents = new Map<string, any>()
const updateAgent = vi.fn((id: string, u: any) => { const a = agents.get(id); if (a) { a.devicePeople = u.devicePeople ?? undefined }; return a })
vi.mock('@/lib/agent-registry', () => ({ getAgent: (id: string) => agents.get(id), loadAgents: () => [...agents.values()], updateAgent: (id: string, u: any) => updateAgent(id, u) }))

const { createDeviceHost } = await import('@/lib/device-host.mjs')
const { identity, seal, open: openPacket, nonce } = await import('@/lib/device-sdk/index.mjs')
const { builtinCapabilities } = await import('@/lib/device-sdk/capabilities.mjs') as any
const { bridge } = await import('./fixtures/device-protocol/clients/linux/server.mjs')
const { DeviceConnection } = await import('@/lib/device-sdk/reverse.mjs')
const svc = await import('@/services/agent-devices-service')

let dir = ''
let hosts: any[] = []
let servers: Server[] = []
const g = globalThis as any
const deviceKeys = new Map<string, any>()
const hardware = {
  cameraReady: () => true, indicatorReady: () => true, indicate: async () => {},
  snapshot: async () => ({ mime: 'image/jpeg', data: '/9j/2Q==' }),
  playReady: () => true,
  play: async (bytes: Buffer) => { played.push(bytes); return { played: true } },
}
const played: Buffer[] = []

function startHost() {
  const host = createDeviceHost({ agentsDir: dir })
  hosts.push(host)
  g._deviceHost = host
  return host
}

async function startDevice(peer: () => any, display?: any) {
  const device = identity()
  deviceKeys.set(device.key, device)
  const server = bridge(device, peer, hardware, display)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  servers.push(server)
  return { key: device.key, endpoint: `http://127.0.0.1:${(server.address() as any).port}`, name: 'kitchen' }
}

/** An agent with a device assigned to it, as `cli.mjs assign` on the device would do */
async function pair(id: string) {
  const { data } = await svc.getAgentDeviceIdentity(id) as any
  const device = await startDevice(() => ({ key: data.key, assignedAgent: data.address, camera: true, revision: 'r1' }))
  expect((await svc.addAgentDevice(id, device)).status).toBe(201)
  return device
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-devices-'))
  for (const id of ['a', 'b']) agents.set(id, { id, name: id, metadata: { amp: { address: `${id}@town.local` } } })
  startHost()
})

afterEach(async () => {
  for (const h of hosts) await h.stop()
  for (const s of servers) { s.close(); s.closeAllConnections() }
  hosts = []; servers = []
  agents.clear()
  delete g._deviceHost
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('an agent with no device costs nothing', () => {
  it('lists an empty list and writes no key and no file', async () => {
    expect((await svc.listAgentDevices('a')).data).toEqual({ devices: [] })
    expect(fs.existsSync(path.join(dir, 'a'))).toBe(false)
    expect(g._deviceHost.controller.timer).toBeFalsy()
  })

  it('an agent with no AMP address cannot own one, and says so', async () => {
    agents.set('c', { id: 'c' })
    expect((await svc.getAgentDeviceIdentity('c')).status).toBe(409)
    expect((await svc.addAgentDevice('c', { key: 'k', endpoint: 'http://127.0.0.1:1' })).status).toBe(409)
  })
})

describe('B046: a deleted or moved agent', () => {
  it('its key leaves the controller, and comes back from its file when the agent does', async () => {
    const device = await pair('a')
    g._deviceHost.dropAgent('a')
    expect(g._deviceHost.controller.agents.size).toBe(0)
    expect(((await svc.listAgentDevices('a')).data as any).devices.map((d: any) => d.key)).toEqual([device.key])
  })
})

describe('F083: the active device, for the card, the chat header and the hook', () => {
  it('none until a jump, then the device; none again after leaving it', async () => {
    expect(svc.activeDeviceOf(agents.get('a'))).toBeNull()
    const device = await pair('a')
    expect(svc.activeDeviceOf(agents.get('a'))).toBeNull()
    svc.jumpAgentDevice('a', device.key)
    expect(svc.activeDeviceOf(agents.get('a'))).toEqual({ key: device.key, name: 'kitchen' })
    expect(svc.activeDeviceOf(agents.get('b'))).toBeNull()
    svc.jumpAgentDevice('a', null)
    expect(svc.activeDeviceOf(agents.get('a'))).toBeNull()
  })

  it('an agent on another host gets nothing here: its own host lists it', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    expect(svc.activeDeviceOf({ ...agents.get('a'), hostId: 'some-other-host' })).toBeNull()
  })

  it('the hook reads the same active device from the file the controller saves', async () => {
    const hook = createRequire(import.meta.url)('../scripts/claude-hooks/ai-maestro-hook.cjs')
    const device = await pair('a')
    expect(hook.readActiveDevice('a', dir)).toBeNull()
    svc.jumpAgentDevice('a', device.key)
    expect(hook.readActiveDevice('a', dir)).toEqual({ key: device.key, name: 'kitchen' })
    expect(hook.readActiveDevice('b', dir)).toBeNull()
  })
})

describe('storage', () => {
  it('keeps the key private and out of the state file', async () => {
    await pair('a')
    const f = path.join(dir, 'a/devices')
    expect(fs.statSync(path.join(f, 'identity.json')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.join(f, 'state.json')).mode & 0o777).toBe(0o600)
    const { secret } = JSON.parse(fs.readFileSync(path.join(f, 'identity.json'), 'utf8'))
    expect(fs.readFileSync(path.join(f, 'state.json'), 'utf8')).not.toContain(secret.split('\n')[1])
  })

  it('a restart brings back the devices and the active one, asking each device who owns it', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    await hosts[0].stop()
    await startHost().restore([...agents.values()])
    const { devices } = (await svc.listAgentDevices('a')).data as any
    expect(devices).toMatchObject([{ key: device.key, verified: true, active: true, owner: 'a@town.local' }])
  })

  it('saved state is not ownership: a device now assigned elsewhere comes back unverified, and not active', async () => {
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    let peer = { key: data.key, assignedAgent: data.address, camera: true, revision: 'r1' }
    const device = await startDevice(() => peer)
    await svc.addAgentDevice('a', device)
    svc.jumpAgentDevice('a', device.key)
    await hosts[0].stop()
    peer = { ...peer, assignedAgent: 'b@town.local', revision: 'r2' }
    await startHost().restore([...agents.values()])
    const { devices } = (await svc.listAgentDevices('a')).data as any
    expect(devices[0]).toMatchObject({ verified: false, owner: null, active: false })
  })

  it('an offline device keeps its place, and becomes active again when it answers', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    await hosts[0].stop()
    const server = servers.pop()!
    const { port } = server.address() as any
    server.close(); server.closeAllConnections()
    await once(server, 'close')

    const host = startHost()
    await host.restore([...agents.values()])
    expect(((await svc.listAgentDevices('a')).data as any).devices[0].active).toBe(false)

    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const again = bridge(deviceKeys.get(device.key), () => ({ key: data.key, assignedAgent: data.address, camera: true, revision: 'r1' }), hardware)
    again.listen(port, '127.0.0.1')
    await once(again, 'listening')
    servers.push(again)
    await svc.refreshAgentDevice('a', device.key)
    await vi.waitFor(() => expect(host.inventory(agents.get('a'))[0].active).toBe(true))
  })
})

describe('two agents on one host', () => {
  it('each sees only its own, and the wrong agent gets 404', async () => {
    const device = await pair('a')
    await svc.getAgentDeviceIdentity('b')
    expect(((await svc.listAgentDevices('b')).data as any).devices).toEqual([])
    expect((await svc.invokeAgentDevice('b', device.key, { capability: 'device.health' })).status).toBe(404)
    expect((await svc.forgetAgentDevice('b', device.key)).status).toBe(404)
    const all = svc.listHostDevices().data as any
    expect(all.agents.map((x: any) => x.agentId)).toEqual(['a'])
  })

  it('a device already verified for one agent cannot be pinned by another', async () => {
    const device = await pair('a')
    await svc.getAgentDeviceIdentity('b')
    expect((await svc.addAgentDevice('b', device)).status).toBe(409)
  })
})

describe('pairing', () => {
  it('a device that has not assigned this agent yet stays pinned, not verified', async () => {
    const device = await startDevice(() => ({ key: identity().key, assignedAgent: 'x@town.local', camera: false, revision: 'r' }))
    const r = await svc.addAgentDevice('a', device) as any
    expect(r.status).toBe(202)
    expect(r.data.device).toMatchObject({ verified: false })
    expect((svc.jumpAgentDevice('a', device.key) as any).status).toBe(409)
  })

  it('refuses a public address, a bad key and a long name, before any network call', async () => {
    const key = identity().key
    expect((await svc.addAgentDevice('a', { key, endpoint: 'http://8.8.8.8:23110' })).status).toBe(400)
    expect((await svc.addAgentDevice('a', { key: 'nope', endpoint: 'http://127.0.0.1:1' })).status).toBe(400)
    expect((await svc.addAgentDevice('a', { key, endpoint: 'http://127.0.0.1:1', name: 'x'.repeat(81) })).status).toBe(400)
    expect(((await svc.listAgentDevices('a')).data as any).devices).toEqual([])
  })
})

describe('use', () => {
  it('a snapshot is a private file, not bytes in the answer, and only 20 are kept', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    const r = await svc.invokeAgentDevice('a', device.key, { capability: 'camera.snapshot' }) as any
    expect(r.data.value.data).toBeUndefined()
    expect(fs.statSync(r.data.value.path).mode & 0o777).toBe(0o600)
    const folder = path.dirname(r.data.value.path)
    for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(folder, `${device.key}-${1000 + i}.jpg`), 'x')
    g._deviceHost.saveSnapshot(agents.get('a'), device.key, { data: '/9j/2Q==' })
    expect(fs.readdirSync(folder)).toHaveLength(20)
  })

  it('an idle device refuses the camera with 409; health still works', async () => {
    const device = await pair('a')
    expect((await svc.invokeAgentDevice('a', device.key, { capability: 'camera.snapshot' })).status).toBe(409)
    expect((await svc.invokeAgentDevice('a', device.key, { capability: 'device.health' })).status).toBe(200)
  })

  it('forget removes it here and clears the active device', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    expect((await svc.forgetAgentDevice('a', device.key)).status).toBe(200)
    expect(((await svc.listAgentDevices('a')).data as any).devices).toEqual([])
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'a/devices/state.json'), 'utf8'))).toMatchObject({ devices: [], activeDeviceKey: null })
  })

  it('a device lists who it speaks for, and forgetting it clears that (F103)', async () => {
    const device = await pair('a')
    agents.get('a').devicePeople = { [device.key]: { personId: 'p1', name: 'Juan' }, other: { personId: 'p2', name: 'Ana' } }
    const listed = ((await svc.listAgentDevices('a')).data as any).devices
    expect(listed[0].speaksAs).toEqual({ personId: 'p1', name: 'Juan' })
    expect((await svc.forgetAgentDevice('a', device.key)).status).toBe(200)
    expect(updateAgent).toHaveBeenLastCalledWith('a', { devicePeople: { other: { personId: 'p2', name: 'Ana' } } })
    delete agents.get('a').devicePeople
  })

  it('answers 503 when the controller is not running, and 404 for an unknown agent', async () => {
    expect((await svc.listAgentDevices('nobody')).status).toBe(404)
    delete g._deviceHost
    expect((await svc.listAgentDevices('a')).status).toBe(503)
  })
})

describe('capture and the last picture (step 2)', () => {
  const stream = (frames: Buffer[]) => async function* () { for (const bytes of frames) yield { kind: 'x', sequence: 1, bytes } }

  it('video keeps the last frame; audio is a WAV; both are private files', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    const media = vi.spyOn(g._deviceHost.controller, 'media')
    media.mockImplementationOnce(stream([Buffer.from('one'), Buffer.from('two')]))
    const video = await svc.captureAgentDevice('a', device.key, { kind: 'video', seconds: 2 }) as any
    expect(fs.readFileSync(video.data.value.path, 'utf8')).toBe('two')
    expect(fs.statSync(video.data.value.path).mode & 0o777).toBe(0o600)
    media.mockImplementationOnce(stream([Buffer.alloc(32)]))
    const audio = await svc.captureAgentDevice('a', device.key, { kind: 'microphone' }) as any
    expect(audio.data.value.path).toMatch(/\.wav$/)
    expect(fs.readFileSync(audio.data.value.path).subarray(0, 4).toString()).toBe('RIFF')
    expect(media).toHaveBeenLastCalledWith('a@town.local', device.key, 'microphone', 5)
  })

  it('refuses a kind or length outside the limits before reaching the device', async () => {
    const device = await pair('a')
    const media = vi.spyOn(g._deviceHost.controller, 'media')
    for (const body of [{ kind: 'shell' }, { kind: 'toString' }, { kind: 'video', seconds: 31 }, { kind: 'microphone', seconds: 11 }, { kind: 'video', seconds: 0 }, { kind: 'video', seconds: '5' }]) {
      expect((await svc.captureAgentDevice('a', device.key, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(media).not.toHaveBeenCalled()
  })

  it('an idle device refuses a capture', async () => {
    const device = await pair('a')
    expect((await svc.captureAgentDevice('a', device.key, { kind: 'video' })).status).toBe(409)
  })

  it('a capture the person ended is the device\'s answer, not a network failure', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    vi.spyOn(g._deviceHost.controller, 'media').mockImplementationOnce(async function* () { throw new Error('Media ended: revoked') })
    expect(await svc.captureAgentDevice('a', device.key, { kind: 'video' })).toEqual({ data: { ok: false, error: 'revoked' }, status: 200 })
  })

  it('no capture yields an answer, not an empty file', async () => {
    const device = await pair('a')
    svc.jumpAgentDevice('a', device.key)
    vi.spyOn(g._deviceHost.controller, 'media').mockImplementationOnce(stream([]))
    expect((await svc.captureAgentDevice('a', device.key, { kind: 'video' })).status).toBe(409)
  })

  it('a plain screen shows the words when the call also asks for a face\'s options', async () => {
    const shown: any[] = []
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const device = await startDevice(() => ({ key: data.key, assignedAgent: data.address, outputs: { 'display.text': true }, revision: 'r1' }), { show: (_p: any, a: any) => shown.push(a), indicatorReady: () => true })
    expect((await svc.addAgentDevice('a', device)).status).toBe(201)
    svc.jumpAgentDevice('a', device.key)
    const res = await svc.invokeAgentDevice('a', device.key, { capability: 'display.text', args: { text: '42', style: 'number', durationMs: 8000 } }) as any
    expect(res.status).toBe(200)
    expect(shown).toEqual([{ text: '42' }])
  })

  it('the last picture is only for its own agent and device', async () => {
    const device = await pair('a')
    expect((await svc.latestAgentDeviceSnapshot('a', device.key)).status).toBe(404)
    svc.jumpAgentDevice('a', device.key)
    const taken = await svc.invokeAgentDevice('a', device.key, { capability: 'camera.snapshot' }) as any
    expect(((await svc.latestAgentDeviceSnapshot('a', device.key)).data as any).path).toBe(taken.data.value.path)
    await svc.getAgentDeviceIdentity('b')
    expect((await svc.latestAgentDeviceSnapshot('b', device.key)).status).toBe(404)
    expect((await svc.latestAgentDeviceSnapshot('a', '../../identity.json')).status).toBe(404)
  })
})

describe('a person at a device (F082)', () => {
  it('input through the hub reaches the host as an event, and makes the device active', async () => {
    const events: any[] = []
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1', onEvent: (e: any) => { events.push(e) } } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    let peer = { key: data.key, assignedAgent: data.address, revision: 'r1' }
    const device = await startDevice(() => peer)
    await svc.addAgentDevice('a', device)
    const connection = new DeviceConnection({
      origin: 'http://127.0.0.1:23112', identity: deviceKeys.get(device.key), getPeer: () => peer, retryMinMs: 10, retryMaxMs: 20,
      adapter: async (method: string, body: unknown, signal: AbortSignal) => {
        const res = await fetch(`${device.endpoint}/v1/${method}`, { signal, method: method === 'challenge' ? 'GET' : 'POST', ...(body ? { body: JSON.stringify(body) } : {}) })
        return { status: res.status, body: await res.json() }
      },
    })
    await connection.ready
    await vi.waitFor(() => connection.input('Is anyone there?'))
    await vi.waitFor(() => expect(events.find(e => e.type === 'device.input')).toBeTruthy())
    expect(events.find(e => e.type === 'device.input')).toMatchObject({ text: 'Is anyone there?', name: 'kitchen', agent: 'a@town.local', deviceKey: device.key })
    expect(host.agentIdOf('a@town.local')).toBe('a')
    expect(((await svc.listAgentDevices('a')) as any).data.devices[0].active).toBe(true)
    await connection.stop()
  })
})

describe('a device that connects in, such as a phone', () => {
  it('is pinned first, then connects, and the first refresh confirms it', async () => {
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1' } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    expect(data.hub).toBe('http://127.0.0.1:23112')
    const device = identity()
    deviceKeys.set(device.key, device)
    const peer = { key: data.key, assignedAgent: data.address, revision: 'r1', camera: true }
    const server = bridge(device, () => peer, hardware)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    servers.push(server)
    const origin = `http://127.0.0.1:${(server.address() as any).port}`

    const added = await svc.addAgentDevice('a', { key: device.key, endpoint: 'reverse', name: 'phone' }) as any
    expect(added.status).toBe(202)
    expect(added.data.device.endpoint).toEqual({ reverse: data.hub })

    const connection = new DeviceConnection({
      origin: data.hub, identity: device, getPeer: () => peer, retryMinMs: 10, retryMaxMs: 20,
      adapter: async (method: string, body: unknown, signal: AbortSignal) => {
        const res = await fetch(`${origin}/v1/${method}`, { signal, method: method === 'challenge' ? 'GET' : 'POST', ...(body ? { body: JSON.stringify(body) } : {}) })
        return { status: res.status, body: await res.json() }
      },
    })
    await connection.ready
    await vi.waitFor(async () => expect(((await svc.refreshAgentDevice('a', device.key)) as any).data.device.verified).toBe(true))
    await svc.jumpAgentDevice('a', device.key)
    const picture = await svc.invokeAgentDevice('a', device.key, { capability: 'camera.snapshot' }) as any
    expect(picture.data.value.mime).toBe('image/jpeg')
    await connection.stop()
  })

  it('after a move, a saved phone points at this host\'s hub, not the old one (F168)', async () => {
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1' } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const phone = identity().key
    // the state.json the old host wrote: its own hub
    fs.writeFileSync(path.join(dir, 'a/devices/state.json'), JSON.stringify({ version: 1, activeDeviceKey: null, devices: [{ key: phone, name: 'phone', endpoint: { reverse: 'http://100.64.0.9:23112' } }] }))
    await host.stop()
    const moved = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1' } as any)
    hosts.push(moved)
    g._deviceHost = moved
    await moved.restore([...agents.values()])
    const devices = ((await svc.listAgentDevices('a')).data as any).devices
    expect(devices.find((d: any) => d.key === phone).endpoint).toEqual({ reverse: data.hub })
  })

  it('takes the endpoint as an object too, and refuses nonsense', async () => {
    const device = identity()
    const object = await svc.addAgentDevice('a', { key: device.key, endpoint: { reverse: 'http://127.0.0.1:23112' }, name: 'phone' })
    expect(object.status).toBe(202)
    for (const endpoint of [{}, { reverse: 7 }, null, 5]) {
      expect((await svc.addAgentDevice('a', { key: identity().key, endpoint })).status, JSON.stringify(endpoint)).toBe(400)
    }
  })

  it('a host with no private address says so', async () => {
    expect((await svc.getAgentDeviceIdentity('a') as any).data.hub).toBeNull()
    expect((await svc.addAgentDevice('a', { key: identity().key, endpoint: 'reverse' })).status).toBe(409)
  })

  // S003: '::1' stands in for the home network address, so one computer can run it
  it('connects encrypted, and the home listener takes device connections only, never the HTTP API', async () => {
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1', homeAddress: '::1' } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    expect(data.home).toBe('http://::1:23112')
    const device = identity()
    deviceKeys.set(device.key, device)
    const peer = { key: data.key, assignedAgent: data.address, revision: 'r1', camera: true }
    const server = bridge(device, () => peer, hardware)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    servers.push(server)
    const origin = `http://127.0.0.1:${(server.address() as any).port}`
    await svc.addAgentDevice('a', { key: device.key, endpoint: 'reverse', name: 'board' })

    const connection = new DeviceConnection({
      origin: data.hub, identity: device, getPeer: () => peer, retryMinMs: 10, retryMaxMs: 20, secure: true,
      adapter: async (method: string, body: unknown, signal: AbortSignal) => {
        const res = await fetch(`${origin}/v1/${method}`, { signal, method: method === 'challenge' ? 'GET' : 'POST', ...(body ? { body: JSON.stringify(body) } : {}) })
        return { status: res.status, body: await res.json() }
      },
    })
    await connection.ready
    await vi.waitFor(async () => expect(((await svc.refreshAgentDevice('a', device.key)) as any).data.device.verified).toBe(true))
    await svc.jumpAgentDevice('a', device.key)
    expect(((await svc.invokeAgentDevice('a', device.key, { capability: 'camera.snapshot' })) as any).data.value.mime).toBe('image/jpeg')
    await connection.stop()

    // The home address: the key exchange starts there, and nothing else is served
    const { default: WebSocket } = await import('ws')
    const ws = new WebSocket(`ws://[::1]:23112/v1/secure/${device.key}`)
    const [hello] = await once(ws, 'message')
    expect(JSON.parse(hello.toString()).body).toBeTruthy()
    ws.terminate()
    expect((await fetch(`http://[::1]:23112/v1/devices/${device.key}`)).status).toBe(404)
  })

  it('takes boards from a tunnel on the relay port: encrypted only, never the HTTP API (S006)', async () => {
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1', relayPort: 23119, relayUrl: 'https://devices.example.com' } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    expect(data.relay).toBe('https://devices.example.com')
    const device = identity()
    deviceKeys.set(device.key, device)
    await svc.addAgentDevice('a', { key: device.key, endpoint: 'reverse', name: 'board' })
    await vi.waitFor(async () => expect((await fetch('http://127.0.0.1:23119/')).status).toBe(404))
    const { default: WebSocket } = await import('ws')
    // A plain connection through the tunnel arrives from loopback: refused before the upgrade
    const plain = new WebSocket(`ws://127.0.0.1:23119/v1/connect/${device.key}`)
    const [, response] = await once(plain, 'unexpected-response')
    expect(response.statusCode).toBe(403)
    expect(response.headers['x-adp-refusal']).toBe('secure_only')
    // The encrypted one: the key exchange starts
    const ws = new WebSocket(`ws://127.0.0.1:23119/v1/secure/${device.key}`)
    const [hello] = await once(ws, 'message')
    expect(JSON.parse(hello.toString()).body).toBeTruthy()
    ws.terminate()
    expect((await fetch(`http://127.0.0.1:23119/v1/devices/${device.key}`)).status).toBe(404)
  })

  it('has no relay unless the operator names a port', async () => {
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1' } as any)
    hosts.push(host)
    g._deviceHost = host
    expect(((await svc.getAgentDeviceIdentity('a')) as any).data.relay).toBeNull()
  })
})

describe('a person speaking at a device', () => {
  it('held to talk: the host transcribes it and it arrives as input, marked as voice', async () => {
    const events: any[] = []
    const heard: Buffer[] = []
    const voices: any[] = []
    const host = createDeviceHost({
      agentsDir: dir, hubAddress: '127.0.0.1', onEvent: (e: any) => { events.push(e) },
      speech: { ready: () => false, transcribe: async (audio: Buffer, voice: any) => { heard.push(audio); voices.push(voice); return '  Are you there?  ' }, identify: async () => ({ id: 'p-alice', name: 'Alice', confidence: 0.8 }) },
      voiceOf: (id: string) => agents.get(id)?.voice,
    } as any)
    agents.get('a').voice = { engine: 'elevenlabs', voiceId: 'v' }
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const peer = { key: data.key, assignedAgent: data.address, revision: 'r1' }
    const device = await startDevice(() => peer)
    await svc.addAgentDevice('a', device)
    const connection = new DeviceConnection({
      origin: 'http://127.0.0.1:23112', identity: deviceKeys.get(device.key), getPeer: () => peer, retryMinMs: 10, retryMaxMs: 20,
      adapter: async () => ({ status: 200, body: {} }),
    })
    await connection.ready
    const audio = Buffer.alloc(64)
    audio.write('RIFF', 0, 'latin1')
    audio.write('WAVE', 8, 'latin1')
    await vi.waitFor(() => connection.audio(audio))
    await vi.waitFor(() => expect(events.find(e => e.type === 'device.input')).toBeTruthy())
    expect(events.find(e => e.type === 'device.input')).toMatchObject({ text: 'Are you there?', source: 'voice', name: 'kitchen', speaker: { id: 'p-alice', name: 'Alice', confidence: 0.8 } })
    expect(heard[0].equals(audio)).toBe(true)
    // Heard the way the clip's own agent chose (F099)
    expect(voices[0]).toEqual({ engine: 'elevenlabs', voiceId: 'v' })
    await connection.stop()
  })

  describe('streamed talk (S012)', () => {
    /** The options the host gives the SDK's createHub, once it has a device */
    async function hubOptions(speech: any) {
      const spy = vi.spyOn(Controller.prototype, 'createHub')
      try {
        const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1', speech, voiceOf: (id: string) => agents.get(id)?.voice } as any)
        agents.get('a').voice = { engine: 'elevenlabs', voiceId: 'v' }
        hosts.push(host)
        g._deviceHost = host
        await pair('a')
        await vi.waitFor(() => expect(spy).toHaveBeenCalled())
        return { options: spy.mock.calls[0][0] as any, address: agents.get('a').metadata.amp.address }
      } finally { spy.mockRestore() }
    }
    const talk = () => ({ signal: new AbortController().signal, ended: Promise.resolve({ reason: 'completed', pcm: Buffer.alloc(4), wav: Buffer.from('RIFFclip') }) })

    it('hears the stream with the agent\'s voice settings and matches the voice on the whole talk', async () => {
      const streamed: any[] = []
      const identified: Buffer[] = []
      const { options, address } = await hubOptions({
        ready: () => false, transcribe: async () => 'batch',
        transcribeStream: async (t: any, voice: any) => { streamed.push([t, voice]); return 'Hello there' },
        identify: async (wav: Buffer) => { identified.push(wav); return { id: 'p-alice', name: 'Alice', confidence: 0.8 } },
      })
      const t = talk()
      expect(await options.transcribeStream(t, { agent: address, device: 'k' })).toEqual({ text: 'Hello there', speaker: { id: 'p-alice', name: 'Alice', confidence: 0.8 } })
      expect(streamed[0]).toEqual([t, { engine: 'elevenlabs', voiceId: 'v' }])
      expect(identified[0].toString()).toBe('RIFFclip')
    })

    it('a failed stream throws, so the SDK hears the whole clip with transcribe', async () => {
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { options, address } = await hubOptions({ ready: () => false, transcribe: async () => 'batch', transcribeStream: async () => { throw new Error('vendor down') }, identify: async () => null })
      await expect(options.transcribeStream(talk(), { agent: address, device: 'k' })).rejects.toThrow('vendor down')
      expect(err.mock.calls.flat().join('\n')).toMatch(/Streamed hearing failed, hearing the whole clip: vendor down/)
      expect(await options.transcribe(Buffer.from('RIFF'), { agent: address, device: 'k' })).toBe('batch')
      err.mockRestore()
    })

    it('no streaming speech to text: the host does not offer streamed talk', async () => {
      const { options } = await hubOptions({ ready: () => false, transcribe: async () => 'batch' })
      expect(options.transcribeStream).toBeUndefined()
    })
  })
})

describe('the agent speaking at a device that plays speech as it arrives (ADP S014)', () => {
  const pcm = (n: number, at = 0) => Buffer.from(Array.from({ length: n }, (_, i) => (i + at) % 251))

  /** A board on /v1/secure that offers speaker.play, and speaker.stream unless told not to */
  async function board({ stream = true, early = false } = {}) {
    const speech = {
      ready: async () => true,
      streamable: async () => true,
      groups: (text: string) => text.split('|'),
      synthesize: vi.fn(async function* (text: string) {
        const file = path.join(dir, `clip-${nonce()}.wav`)
        const wav = Buffer.alloc(44 + 3200)
        wav.write('RIFF', 0); wav.writeUInt32LE(36 + 3200, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
        wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(3200, 40)
        fs.writeFileSync(file, wav)
        for (const _ of text.split('|')) yield file
      }),
      stream: vi.fn(async function* (text: string) {
        if (text === 'broken') throw new Error('vendor down')
        yield pcm(3001)
        await new Promise((r) => setTimeout(r, 10))
        yield pcm(3001, 1)
      }),
    }
    const host = createDeviceHost({ agentsDir: dir, hubAddress: '127.0.0.1', speech } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const device = identity()
    const peer = { key: data.key, assignedAgent: data.address }
    const got = { streams: [] as Buffer[][], plays: 0 }
    const challenges = new Set<string>()
    let connection: any
    const adapter = async (method: string, body: any) => {
      if (method === 'challenge') { const challenge = nonce(); challenges.add(challenge); return { status: 200, body: { challenge } } }
      const cmd: any = openPacket(body, peer.key)
      if (!challenges.delete(cmd.challenge)) return { status: 403, body: {} }
      const answer = (f: any) => ({ status: 200, body: seal({ id: cmd.id, challenge: cmd.challenge, to: peer.key, ...f }, device.secret) })
      if (cmd.type === 'discover') {
        const caps = ['device.health', 'speaker.play', ...(stream ? ['speaker.stream'] : [])]
        return answer({ type: 'register', version: 1, bootId: 'b', revision: 'r1', assignedAgent: peer.assignedAgent, capabilities: caps, capabilityDefinitions: Object.fromEntries(caps.filter((c) => c !== 'device.health').map((c) => [c, builtinCapabilities[c]])), streams: [], permissions: { speaker: true } })
      }
      if (cmd.capability === 'speaker.stream') {
        const receiver = connection.playback(cmd.id)
        const chunks: Buffer[] = []
        got.streams.push(chunks)
        if (early) { receiver.close(); return answer({ type: 'result', ok: true, value: { played: false } }) }
        for await (const c of receiver) chunks.push(c)
        return answer({ type: 'result', ok: true, value: { played: (await receiver.ended) === 'completed' } })
      }
      if (cmd.capability === 'speaker.play') { got.plays++; return answer({ type: 'result', ok: true, value: { played: true } }) }
      return answer({ type: 'result', ok: true, value: { status: 'ok' } })
    }
    await svc.addAgentDevice('a', { key: device.key, endpoint: 'reverse', name: 'toy' })
    connection = new DeviceConnection({ origin: data.hub, identity: device, getPeer: () => peer, retryMinMs: 10, retryMaxMs: 20, secure: true, adapter })
    await connection.ready
    await vi.waitFor(async () => expect(((await svc.refreshAgentDevice('a', device.key)) as any).data.device.verified).toBe(true))
    await svc.jumpAgentDevice('a', device.key)
    return { host, speech, got, key: device.key, connection }
  }

  it('streams each group while it is made, and logs when the first audio went', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { host, speech, got, key, connection } = await board()
    expect(await host.speak(agents.get('a'), key, 'Hello there.|How are you?', { engine: 'elevenlabs', voiceId: 'v' })).toEqual({ played: true, voice: 'agent' })
    await vi.waitFor(() => expect(got.streams.length).toBe(2))
    await vi.waitFor(() => expect(Buffer.concat(got.streams[1]).length).toBe(6002))
    const expected = Buffer.concat([pcm(3001), pcm(3001, 1)]).subarray(0, 6002)
    expect(Buffer.concat(got.streams[0]).equals(expected)).toBe(true)
    expect(got.plays).toBe(0)
    expect(speech.synthesize).not.toHaveBeenCalled()
    expect((speech.stream.mock.calls[1] as any[])[2]).toEqual({ previous: 'Hello there.', next: undefined })
    expect(log.mock.calls.flat().join('\n')).toMatch(/\[Devices\] Streamed speech to .+: first audio sent \d+ ms after asking/)
    log.mockRestore()
    await connection.stop()
  })

  it('a device without speaker.stream gets whole clips', async () => {
    const { host, speech, got, key, connection } = await board({ stream: false })
    expect(await host.speak(agents.get('a'), key, 'Hello there.', { engine: 'elevenlabs', voiceId: 'v' })).toEqual({ played: true, voice: 'agent' })
    expect(got.plays).toBe(1)
    expect(speech.stream).not.toHaveBeenCalled()
    await connection.stop()
  })

  it('speech that cannot stream falls back to whole clips', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { host, got, key, connection } = await board()
    expect(await host.speak(agents.get('a'), key, 'broken', { engine: 'elevenlabs', voiceId: 'v' })).toEqual({ played: true, voice: 'agent' })
    expect(got.plays).toBe(1)
    expect(err.mock.calls.flat().join('\n')).toMatch(/Streamed speech to .+ failed, sending whole clips: vendor down/)
    err.mockRestore()
    await connection.stop()
  })

  it('a person talking at the device stops the answer: played:false, and nothing more is made', async () => {
    const { host, speech, got, key, connection } = await board({ early: true })
    expect(await host.speak(agents.get('a'), key, 'Hello there.|How are you?|Fine.|Bye.', { engine: 'elevenlabs', voiceId: 'v' })).toEqual({ played: false, voice: 'agent' })
    await new Promise((r) => setTimeout(r, 50))
    // The first group is short, so the second may already be on its way when the answer comes; never more
    expect(got.streams.length).toBeLessThanOrEqual(2)
    expect(speech.stream.mock.calls.length).toBeLessThanOrEqual(2)
    await connection.stop()
  })
})

describe('what a device shows about its agent (presence)', () => {
  const start = async (status: string | undefined, jump: boolean) => {
    const shown: any[] = []
    const display = { update: (_p: any, state: string, _o: number, active: boolean) => { shown.push({ state, active }); return true }, indicatorReady: () => false }
    const host = createDeviceHost({ agentsDir: dir, activity: async () => (status ? { a: { status } } : {}) } as any)
    hosts.push(host)
    g._deviceHost = host
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const device = identity()
    deviceKeys.set(device.key, device)
    const server = bridge(device, () => ({ key: data.key, assignedAgent: data.address, revision: 'r1' }), hardware, display as any)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    servers.push(server)
    await svc.addAgentDevice('a', { key: device.key, endpoint: `http://127.0.0.1:${(server.address() as any).port}`, name: 'kitchen' })
    if (jump) await svc.jumpAgentDevice('a', device.key)
    await host.publishPresence()
    return shown
  }

  it('tells a device who hears it, only for an agent whose hearing leaves the host (F099)', async () => {
    const heard: unknown[] = []
    for (const voice of [{ engine: 'elevenlabs', voiceId: 'v' }, { engine: 'local' }]) {
      const display = { update: (_p: any, _s: string, _o: number, _a: boolean, _l?: string, h?: string) => { heard.push(h); return true }, indicatorReady: () => false }
      const speech = { ready: () => false, hearingBy: async (v: any) => (v?.engine === 'elevenlabs' ? 'ElevenLabs' : null) }
      const host = createDeviceHost({ agentsDir: dir, activity: async () => ({}), voiceOf: () => voice, speech } as any)
      hosts.push(host)
      g._deviceHost = host
      const { data } = await svc.getAgentDeviceIdentity('a') as any
      const device = identity()
      deviceKeys.set(device.key, device)
      const server = bridge(device, () => ({ key: data.key, assignedAgent: data.address, revision: 'r1' }), hardware, display as any)
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      servers.push(server)
      await svc.addAgentDevice('a', { key: device.key, endpoint: `http://127.0.0.1:${(server.address() as any).port}`, name: 'kitchen' })
      await host.publishPresence()
    }
    // The second round also updates the first device: both stop showing it once the agent hears locally
    expect(heard[0]).toBe('ElevenLabs')
    expect(heard.slice(1).length).toBeGreaterThan(0)
    expect(heard.slice(1).every((h) => h === undefined)).toBe(true)
  })

  it('sends the name a person knows the agent by, and leaves out one a device would refuse', async () => {
    const names: unknown[] = []
    for (const label of ['Lola', 'bad\nname']) {
      const display = { update: (_p: any, _s: string, _o: number, _a: boolean, l?: string) => { names.push(l); return true }, indicatorReady: () => false }
      const host = createDeviceHost({ agentsDir: dir, activity: async () => ({}), labelOf: () => label } as any)
      hosts.push(host)
      g._deviceHost = host
      const { data } = await svc.getAgentDeviceIdentity('a') as any
      const device = identity()
      deviceKeys.set(device.key, device)
      const server = bridge(device, () => ({ key: data.key, assignedAgent: data.address, revision: 'r1' }), hardware, display as any)
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      servers.push(server)
      await svc.addAgentDevice('a', { key: device.key, endpoint: `http://127.0.0.1:${(server.address() as any).port}`, name: 'kitchen' })
      await host.publishPresence()
    }
    expect(names[0]).toBe('Lola')
    expect(names.length).toBeGreaterThan(1)
    expect(names.slice(1).every(n => n === undefined)).toBe(true)
  })

  it('says the agent is working, and that this is its active device', async () => {
    expect(await start('active', true)).toEqual([{ state: 'working', active: true }])
  })

  it('an idle device hears the state too, and is told it is not the active one', async () => {
    expect(await start('waiting', false)).toEqual([{ state: 'waiting', active: false }])
  })

  it('an agent the feed does not know is unknown, never guessed', async () => {
    expect(await start(undefined, false)).toEqual([{ state: 'unknown', active: false }])
  })

  it('a feed that fails or a device that refuses stops nothing', async () => {
    const host = createDeviceHost({ agentsDir: dir, activity: async () => { throw new Error('down') } } as any)
    hosts.push(host)
    await expect(host.publishPresence()).resolves.toBeUndefined()
  })

  it('a host with no devices keeps no timer', () => {
    const before = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length
    const host = createDeviceHost({ agentsDir: dir } as any)
    hosts.push(host)
    expect(process.getActiveResourcesInfo().filter(r => r === 'Timeout').length).toBe(before)
  })
})

describe("the agent's own voice (F092)", () => {
  const wav = () => { const b = Buffer.alloc(64); b.write('RIFF', 0, 'latin1'); b.write('WAVE', 8, 'latin1'); return b }
  let stopped = false
  const speech = (files: string[]) => ({
    ready: () => true,
    synthesize: async function* () { try { yield* files } finally { stopped = true } },
  })
  const setup = async (files: string[], outputs: Record<string, boolean>, voice?: object) => {
    played.length = 0
    stopped = false
    const host = createDeviceHost({ agentsDir: dir, speech: speech(files) } as any)
    hosts.push(host)
    g._deviceHost = host
    agents.get('a').voice = voice
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const device = await startDevice(() => ({ key: data.key, assignedAgent: data.address, revision: 'r1', outputs }))
    expect((await svc.addAgentDevice('a', device)).status).toBe(201)
    await svc.jumpAgentDevice('a', device.key)
    return device
  }
  const file = (name: string, bytes: Buffer) => { const p = path.join(dir, name); fs.writeFileSync(p, bytes); return p }

  it('plays each sentence on the device, in order', async () => {
    const one = wav(); const two = wav(); two[63] = 9
    const device = await setup([file('1.wav', one), file('2.wav', two)], { 'speaker.play': true }, { engine: 'local' })
    const result = await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello. Bye.' } }) as any
    expect(result.data).toEqual({ ok: true, value: { played: true, voice: 'agent' } })
    await vi.waitFor(() => expect(played).toEqual([one, two]))
  })

  it('sends the next sentence before the one playing ends, and the device keeps the order', async () => {
    // 16-bit mono at 16 kHz with real lengths, so the host can send ahead (ADP: calls play in order)
    const clip = (seconds: number) => { const pcm = Buffer.alloc(Math.round(16000 * seconds) * 2); const h = Buffer.alloc(44); h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8, 'latin1'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36, 'latin1'); h.writeUInt32LE(pcm.length, 40); return Buffer.concat([h, pcm]) }
    const sent: number[] = []
    const ended: number[] = []
    // The bridge's player is fixed when it starts, so it is swapped before the device starts
    const realPlay = hardware.play
    hardware.play = async (bytes: Buffer) => { played.push(bytes); await new Promise(r => setTimeout(r, 1200)); ended.push(Date.now()); return { played: true } }
    const device = await setup([file('1.wav', clip(1.2)), file('2.wav', clip(1.1))], { 'speaker.play': true }, { engine: 'local' })
    const realInvoke = Controller.prototype.invoke
    const invoke = vi.spyOn(Controller.prototype, 'invoke').mockImplementation(function (this: any, ...args: any[]) { if (args[2] === 'speaker.play') sent.push(Date.now()); return realInvoke.apply(this, args as any) } as any)
    try {
      await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello. Bye.' } })
      await vi.waitFor(() => expect(ended.length).toBe(2), { timeout: 5000 })
    } finally {
      hardware.play = realPlay
      invoke.mockRestore()
    }
    expect(played.map(b => b.length)).toEqual([44 + 38400, 44 + 35200])
    expect(sent[1]).toBeLessThan(ended[0])
   }, 10000)

  it('returns after the first sentence, while the rest plays', async () => {
    const one = wav(); const two = wav(); two[63] = 9
    const device = await setup([file('1.wav', one), file('2.wav', two)], { 'speaker.play': true }, { engine: 'local' })
    let release = () => {}
    const gate = new Promise<void>(r => { release = r })
    const realPlay = hardware.play
    hardware.play = async (bytes: Buffer) => { if (played.length === 1) await gate; return realPlay(bytes) }
    const result = await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello. Bye.' } })
    hardware.play = realPlay
    expect(result.status).toBe(200)
    expect(played).toEqual([one])
    release()
    await vi.waitFor(() => expect(played).toEqual([one, two]))
  })

  it('what the agent says also shows on the screen, and a screen that refuses changes nothing', async () => {
    const one = wav()
    const device = await setup([file('1.wav', one)], { 'speaker.play': true }, { engine: 'local' })
    const spy = vi.spyOn(g._deviceHost, 'invoke')
    const result = await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello.' } })
    expect(spy).toHaveBeenCalledWith(expect.anything(), device.key, 'display.text', { text: 'Hello.' })
    expect(result.status).toBe(200)
    await vi.waitFor(() => expect(played).toEqual([one]))
  })

  it('on a face (a device with expressions) what the agent says is not written on it', async () => {
    const one = wav()
    const device = await setup([file('1.wav', one)], { 'speaker.play': true }, { engine: 'local' })
    vi.spyOn(g._deviceHost, 'hasFace').mockReturnValue(true)
    const spy = vi.spyOn(g._deviceHost, 'invoke')
    expect((await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello.' } })).status).toBe(200)
    await vi.waitFor(() => expect(played).toEqual([one]))
    expect(spy).not.toHaveBeenCalledWith(expect.anything(), device.key, 'display.text', expect.anything())
  })

  it('a refusal stops the rest of the speech', async () => {
    const device = await setup([file('1.wav', Buffer.from('not audio')), file('2.wav', wav())], { 'speaker.play': true }, { engine: 'local' })
    const result = await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello. Bye.' } })
    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(played).toEqual([])
    expect(stopped).toBe(true)
  })

  it('stops making speech once a person is talking at the device', async () => {
    const device = await setup([file('1.wav', wav()), file('2.wav', wav())], { 'speaker.play': true }, { engine: 'elevenlabs', voiceId: 'v' })
    // The bridge answers this while a person holds the talk control (protocol capabilities.md)
    const invoke = vi.spyOn(Controller.prototype, 'invoke').mockResolvedValue({ played: false } as never)
    const result = await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'Hello. Bye.' } })
    const plays = invoke.mock.calls.filter((c) => c[2] === 'speaker.play').length
    invoke.mockRestore()
    expect(result.data).toEqual({ ok: true, value: { played: false, voice: 'agent' } })
    expect(plays).toBe(1)
    expect(stopped).toBe(true)
  })

  it('without the grant, a chosen voice, or an active device, no audio is made or played', async () => {
    const say = { capability: 'speaker.say', args: { text: 'Hello.' } }
    const noGrant = await setup([file('1.wav', wav())], { 'speaker.say': true }, { engine: 'local' })
    await svc.invokeAgentDevice('a', noGrant.key, say)
    expect(played).toEqual([])
    const noVoice = await setup([file('1.wav', wav())], { 'speaker.play': true })
    await svc.invokeAgentDevice('a', noVoice.key, say)
    expect(played).toEqual([])
    const idle = await setup([file('1.wav', wav())], { 'speaker.play': true }, { engine: 'local' })
    svc.jumpAgentDevice('a', null as any)
    expect((await svc.invokeAgentDevice('a', idle.key, say)).status).toBe(409)
    expect(played).toEqual([])
  }, 20000) // four fake devices: under a loaded machine 5 s was too tight (seen twice on 2026-11-07)

  it('the same limit on what an agent may say', async () => {
    const device = await setup([file('1.wav', wav())], { 'speaker.play': true }, { engine: 'local' })
    const result = await svc.invokeAgentDevice('a', device.key, { capability: 'speaker.say', args: { text: 'x'.repeat(501) } })
    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(played).toEqual([])
  })
})

describe('a bad file on disk (review of step 1)', () => {
  const stateFile = (id: string) => path.join(dir, id, 'devices/state.json')
  const keyFile = (id: string) => path.join(dir, id, 'devices/identity.json')

  it('an unreadable device list is left alone, and that agent says why', async () => {
    await pair('a')
    await hosts[0].stop()
    fs.writeFileSync(stateFile('a'), '{ not json')
    await startHost().restore([...agents.values()])
    const r = await svc.listAgentDevices('a')
    expect(r.status).toBe(500)
    expect((r.data as any).error).toBe('device_state_unreadable')
    expect(fs.readFileSync(stateFile('a'), 'utf8')).toBe('{ not json')
  })

  it('one bad agent does not stop the others restoring', async () => {
    await pair('a')
    const b = await pair('b')
    await hosts[0].stop()
    fs.writeFileSync(keyFile('a'), '{ not json')
    await startHost().restore([...agents.values()])
    expect(((await svc.listAgentDevices('b')).data as any).devices.map((d: any) => d.key)).toEqual([b.key])
    expect((svc.listHostDevices().data as any).agents.find((x: any) => x.agentId === 'a').error).toContain('device_state_unreadable')
  })

  it('a corrupt key is never replaced by a new one', async () => {
    await pair('a')
    await hosts[0].stop()
    fs.writeFileSync(keyFile('a'), 'garbage')
    startHost()
    expect((await svc.getAgentDeviceIdentity('a')).status).toBe(500)
    expect(fs.readFileSync(keyFile('a'), 'utf8')).toBe('garbage')
  })

  it('a saved device the SDK refuses stays on disk', async () => {
    await pair('a')
    await hosts[0].stop()
    const state = JSON.parse(fs.readFileSync(stateFile('a'), 'utf8'))
    state.devices.push({ key: identity().key, name: 'old', endpoint: 'http://8.8.8.8:1' })
    fs.writeFileSync(stateFile('a'), JSON.stringify(state))
    await startHost().restore([...agents.values()])
    await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(stateFile('a'), 'utf8')).devices.map((d: any) => d.name)).toContain('old'))
  })

  it('a loaded agent is never saved half way through: saves during loading are held', async () => {
    const one = await pair('a')
    const { data } = await svc.getAgentDeviceIdentity('a') as any
    const two = await startDevice(() => ({ key: data.key, assignedAgent: data.address, camera: true, revision: 'r' }))
    await svc.addAgentDevice('a', { ...two, name: 'office' })
    await hosts[0].stop()
    const writes: string[] = []
    const real = fs.renameSync
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from: any, to: any) => {
      real(from, to)
      if (String(to).endsWith('state.json')) writes.push(fs.readFileSync(to, 'utf8'))
    })
    await startHost().restore([...agents.values()])
    spy.mockRestore()
    for (const w of writes) expect(JSON.parse(w).devices.map((d: any) => d.key).sort()).toEqual([one.key, two.key].sort())
  })
})

describe('agents that change (review of step 1)', () => {
  it('an agent whose AMP address changes keeps its key and devices', async () => {
    const device = await pair('a')
    const key = ((await svc.getAgentDeviceIdentity('a')).data as any).key
    agents.get('a').metadata.amp.address = 'a2@town.local'
    expect(((await svc.getAgentDeviceIdentity('a')).data as any)).toEqual({ hub: null, home: null, relay: null, address: 'a2@town.local', key })
    expect(((await svc.listAgentDevices('a')).data as any).devices.map((d: any) => d.key)).toEqual([device.key])
    expect(svc.listHostDevices().status).toBe(200)
  })

  it('two live agents with one address: the second is refused, not given the first one\'s key', async () => {
    await pair('a')
    agents.set('x', { id: 'x', metadata: { amp: { address: 'a@town.local' } } })
    expect((await svc.getAgentDeviceIdentity('x')).status).toBe(409)
    expect(fs.existsSync(path.join(dir, 'x'))).toBe(false)
  })

  it('an agent deleted and made again under its name starts clean', async () => {
    const live = new Set(['a'])
    const host = createDeviceHost({ agentsDir: dir, agentExists: (id: string) => live.has(id) })
    hosts.push(host); g._deviceHost = host
    await pair('a')
    const old = ((await svc.getAgentDeviceIdentity('a')).data as any).key
    live.delete('a'); agents.delete('a')
    live.add('a2'); agents.set('a2', { id: 'a2', metadata: { amp: { address: 'a@town.local' } } })
    expect(((await svc.listAgentDevices('a2')).data as any).devices).toEqual([])
    expect(((await svc.getAgentDeviceIdentity('a2')).data as any).key).not.toBe(old)
  })

  it('a save that fails does not reach the SDK, and is tried again', async () => {
    const device = await pair('a')
    const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('ENOSPC') })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await svc.jumpAgentDevice('a', device.key) as any).status).toBe(200)
    spy.mockRestore(); errors.mockRestore()
    g._deviceHost.controller.changed()
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'a/devices/state.json'), 'utf8')).activeDeviceKey).toBe(device.key)
  })

  it('an agent that lives on another host is refused, and gets no key here', async () => {
    agents.set('r', { id: 'r', hostId: 'some-other-host', metadata: { amp: { address: 'r@town.local' } } })
    expect((await svc.getAgentDeviceIdentity('r')).status).toBe(409)
    expect(fs.existsSync(path.join(dir, 'r'))).toBe(false)
  })
})

describe('answers (review of step 1)', () => {
  it('re-pairing with a bad endpoint is 400, keeps the old one; a new device that has not assigned us is 202', async () => {
    const device = await pair('a')
    expect((await svc.addAgentDevice('a', { ...device, endpoint: 'http://8.8.8.8:1' })).status).toBe(400)
    expect(((await svc.listAgentDevices('a')).data as any).devices[0].endpoint).toBe(device.endpoint)
  })

  it('re-pairing with no name keeps the name', async () => {
    const device = await pair('a')
    await svc.addAgentDevice('a', { key: device.key, endpoint: device.endpoint })
    expect(((await svc.listAgentDevices('a')).data as any).devices[0].name).toBe('kitchen')
  })

  it('forget on an agent with no key, and a jump to an unknown device, are 404', async () => {
    expect((await svc.forgetAgentDevice('a', identity().key)).status).toBe(404)
    await pair('a')
    expect((await svc.jumpAgentDevice('a', identity().key) as any).status).toBe(404)
  })

  it.each([
    ['denied', 200], ['grant_revoked', 200], ['hardware_unavailable', 200], ['invalid_arguments', 200],
    ['Device is idle', 409], ['Request rejected: 403', 409], ['Device belongs to another agent', 409],
    ['Unknown capability', 400], ['Invalid capability arguments', 400], ['Invalid image format', 400],
    ['Unknown device', 404], ['Invalid signature', 502], ['Invalid packet', 502], ['Unexpected token < in JSON', 502],
    ['fetch failed', 502], ['Request rejected: 500', 502],
  ])('%s answers %i', async (message, status) => {
    const device = await pair('a')
    vi.spyOn(g._deviceHost, 'invoke').mockRejectedValueOnce(new Error(message))
    expect((await svc.invokeAgentDevice('a', device.key, { capability: 'device.health' })).status).toBe(status)
  })
})
