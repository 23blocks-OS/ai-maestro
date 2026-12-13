import { describe, it, expect, afterEach, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { transcribeStream } from '@/lib/hearing-elevenlabs-stream.mjs'
import { hearStream } from '@/lib/speech.mjs'

/** A fake ElevenLabs realtime server: `reply` decides what it answers to each audio chunk */
async function fakeVendor(reply: (msg: any, send: (m: object) => void) => void = () => {}) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.once('listening', r))
  const got: any[] = []
  const requests: { url?: string; key?: string }[] = []
  wss.on('connection', (ws, req) => {
    requests.push({ url: req.url, key: req.headers['xi-api-key'] as string })
    ws.send(JSON.stringify({ message_type: 'session_started', session_id: 's1' }))
    ws.on('message', d => { const m = JSON.parse(d.toString()); got.push(m); reply(m, o => ws.send(JSON.stringify(o))) })
  })
  servers.push(wss)
  return { url: `ws://127.0.0.1:${(wss.address() as any).port}/v1/speech-to-text/realtime`, got, requests }
}
const servers: WebSocketServer[] = []
afterEach(() => { servers.splice(0).forEach(s => { s.clients.forEach(c => c.terminate()); s.close() }) })

/** A Talk as the device SDK gives it: frames as they come, ended at the device's end, signal on abort */
function fakeTalk() {
  const frames: Buffer[] = []
  let wake = () => {}
  let over = false
  const control = new AbortController()
  let endTalk!: (v: any) => void
  let breakTalk!: (e: Error) => void
  const ended = new Promise<any>((res, rej) => { endTalk = res; breakTalk = rej })
  ended.catch(() => {})
  const talk = {
    signal: control.signal, ended, stop() {},
    async *[Symbol.asyncIterator]() {
      for (let i = 0; ; i++) {
        while (i >= frames.length && !over) { if (control.signal.aborted) throw new Error('revoked'); await new Promise<void>(r => { wake = r }) }
        if (control.signal.aborted) throw new Error('revoked')
        if (i >= frames.length) return
        yield frames[i]
      }
    },
  }
  return {
    talk,
    frame(b: Buffer) { frames.push(b); wake() },
    end() { over = true; const pcm = Buffer.concat(frames); endTalk({ reason: 'completed', pcm, wav: Buffer.concat([Buffer.from('RIFF'), pcm]) }); wake() },
    abort() { control.abort(new Error('revoked')); breakTalk(new Error('revoked')); wake() },
  }
}
const getKey = async () => 'test-key'

describe('ElevenLabs realtime hearing (S012)', () => {
  it('forwards each frame as it arrives, commits at the talk end and returns the committed text', async () => {
    const vendor = await fakeVendor((m, send) => { if (m.commit) send({ message_type: 'committed_transcript', text: ' Turn on the light ' }) })
    const t = fakeTalk()
    t.frame(Buffer.from([1, 2]))
    const heard = transcribeStream(t.talk as any, { getKey, url: vendor.url, language: 'es-CO' })
    await vi.waitFor(() => expect(vendor.requests).toHaveLength(1))
    t.frame(Buffer.from([3, 4]))
    t.frame(Buffer.from([5, 6]))
    // Sent while the talk goes on, not at its end (the last one is held for the commit)
    await vi.waitFor(() => expect(vendor.got).toHaveLength(2))
    t.end()
    expect(await heard).toBe('Turn on the light')
    expect(vendor.got.map(m => [Buffer.from(m.audio_base_64, 'base64').toString('hex'), m.commit, m.sample_rate, m.message_type]))
      .toEqual([['0102', false, 16000, 'input_audio_chunk'], ['0304', false, 16000, 'input_audio_chunk'], ['0506', true, 16000, 'input_audio_chunk']])
    expect(vendor.requests[0].key).toBe('test-key')
    const q = new URL(vendor.requests[0].url!, 'ws://x').searchParams
    expect(Object.fromEntries(q)).toEqual({ model_id: 'scribe_v2_realtime', audio_format: 'pcm_16000', commit_strategy: 'manual', language_code: 'es' })
  })

  it('a read that holds several frames goes on whole and in order; a long one in pieces of at most 1 s', async () => {
    const vendor = await fakeVendor((m, send) => { if (m.commit) send({ message_type: 'committed_transcript', text: 'ok' }) })
    const t = fakeTalk()
    // The SDK yields everything since the last read as one slice: here three 100 ms frames, then 2.5 s at once
    const several = Buffer.concat([Buffer.alloc(3200, 1), Buffer.alloc(3200, 2), Buffer.alloc(3200, 3)])
    const long = Buffer.alloc(80000)
    for (let i = 0; i < long.length; i++) long[i] = i % 251
    t.frame(several)
    t.frame(long)
    t.end()
    expect(await transcribeStream(t.talk as any, { getKey, url: vendor.url })).toBe('ok')
    const sent = vendor.got.map(m => Buffer.from(m.audio_base_64, 'base64'))
    expect(sent.map(b => b.length)).toEqual([9600, 32000, 32000, 16000])
    expect(vendor.got.map(m => m.commit)).toEqual([false, false, false, true])
    expect(Buffer.concat(sent).equals(Buffer.concat([several, long]))).toBe(true)
  })

  it('throws with no key, before connecting', async () => {
    const vendor = await fakeVendor()
    await expect(transcribeStream(fakeTalk().talk as any, { getKey: async () => null, url: vendor.url })).rejects.toThrow(/ELEVENLABS_API_KEY/)
    expect(vendor.requests).toHaveLength(0)
  })

  it('throws when the vendor sends an error', async () => {
    const vendor = await fakeVendor((_m, send) => send({ message_type: 'quota_exceeded', error: 'out of credits' }))
    const t = fakeTalk()
    t.frame(Buffer.from([1, 2]))
    t.frame(Buffer.from([3, 4]))
    await expect(transcribeStream(t.talk as any, { getKey, url: vendor.url })).rejects.toThrow(/quota_exceeded: out of credits/)
  })

  it('throws when the committed text does not come in time', async () => {
    const vendor = await fakeVendor()
    const t = fakeTalk()
    t.frame(Buffer.from([1, 2]))
    t.end()
    await expect(transcribeStream(t.talk as any, { getKey, url: vendor.url, finalMs: 100 })).rejects.toThrow(/no committed text in 100 ms/)
  })

  it('throws when it cannot connect', async () => {
    const t = fakeTalk()
    await expect(transcribeStream(t.talk as any, { getKey, url: 'ws://127.0.0.1:9/nothing' })).rejects.toThrow()
  })

  it('stops at once when the talk is revoked', async () => {
    const vendor = await fakeVendor()
    const t = fakeTalk()
    t.frame(Buffer.from([1, 2]))
    const heard = transcribeStream(t.talk as any, { getKey, url: vendor.url })
    await vi.waitFor(() => expect(vendor.requests).toHaveLength(1))
    t.abort()
    await expect(heard).rejects.toThrow(/revoked/)
  })
})

describe('hearStream: who hears a stream', () => {
  const engines = (scribeStream: any) => ({ elevenLabsKey: async () => 'k', scribeStream } as any)

  it('an agent on local hearing does not stream: the SDK hears its clip instead', async () => {
    await expect(hearStream(fakeTalk().talk, { engine: 'local' }, engines(async () => 'x'))).rejects.toThrow(/does not hear with ElevenLabs/)
  })

  it('logs the time from the talk end to the text', async () => {
    const t = fakeTalk()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const heard = hearStream(t.talk, { engine: 'elevenlabs', hearingLanguage: 'es' }, engines(async (_talk: any, o: any) => { t.end(); return `hola ${o.language}` }))
    expect(await heard).toBe('hola es')
    expect(log.mock.calls.flat().join('\n')).toMatch(/\[Voice\] Heard in \d+ ms after the talk ended \(ElevenLabs realtime\)/)
    log.mockRestore()
  })
})
