/**
 * What a person says at a device, heard while they speak (ADP S012 streamed talk), from ElevenLabs Scribe Realtime.
 * The socket opens when the talk starts and the PCM goes as it arrives, in pieces of at most 1 s. The device's end of talk is the end of
 * the turn: the last frame goes with a manual commit and the committed transcript is the text. Any failure throws, so
 * the device SDK hears the whole clip with the batch path instead (lib/hearing-elevenlabs.mjs).
 */
import WebSocket from 'ws'
import { elevenLabsKey, KEY_NAME } from './speech-elevenlabs.mjs'
import { HEARING_LANGUAGE } from './speech-local.mjs'

const URL = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime'
const MODEL = 'scribe_v2_realtime'
const CONNECT_MS = 5000
/** From the device's end of talk to the committed text */
const FINAL_MS = 8000
/** A read of the talk holds every frame since the last one (seconds of audio after a slow connect): sent in 1 s pieces */
const PIECE_BYTES = 32000

export async function transcribeStream(talk, { getKey = elevenLabsKey, language = HEARING_LANGUAGE, url = URL, connectMs = CONNECT_MS, finalMs = FINAL_MS } = {}) {
  const key = await getKey()
  if (!key) throw new Error(`no ${KEY_NAME} on this host`)
  const query = new URLSearchParams({ model_id: MODEL, audio_format: 'pcm_16000', commit_strategy: 'manual', language_code: language.split('-')[0] })
  const ws = new WebSocket(`${url}?${query}`, { headers: { 'xi-api-key': key } })
  let fail
  const failed = new Promise((_, reject) => { fail = reject })
  failed.catch(() => {})
  let finish
  const final = new Promise((resolve) => { finish = resolve })
  const committed = []
  let commitSent = false
  ws.on('message', (data) => {
    let m
    try { m = JSON.parse(data) } catch { return }
    // Every vendor error (auth_error, quota_exceeded, input_error, ...) carries an error string
    if (typeof m?.error === 'string') return fail(new Error(`ElevenLabs realtime ${m.message_type}: ${m.error}`))
    if (m?.message_type === 'committed_transcript' && typeof m.text === 'string') {
      committed.push(m.text.trim())
      if (commitSent) finish(committed.filter(Boolean).join(' '))
    }
  })
  ws.on('error', (err) => fail(err))
  ws.on('close', (code) => fail(new Error(`ElevenLabs realtime closed (${code})`)))
  const opened = new Promise((resolve) => ws.once('open', resolve))
  const onAbort = () => fail(talk.signal.reason ?? new Error('talk aborted'))
  if (talk.signal.aborted) onAbort()
  talk.signal.addEventListener('abort', onAbort, { once: true })
  const timers = []
  const within = (promise, ms, what) => Promise.race([promise, failed, new Promise((_, reject) => timers.push(setTimeout(() => reject(new Error(`ElevenLabs realtime: no ${what} in ${ms} ms`)), ms)))])
  const send = (frame, commit) => ws.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: Buffer.from(frame).toString('base64'), commit, sample_rate: 16000 }))
  try {
    // The talk keeps its frames, so the person speaks while the socket opens
    await within(opened, connectMs, 'connection')
    const frames = talk[Symbol.asyncIterator]()
    let held = null
    for (;;) {
      const { value, done } = await Promise.race([frames.next(), failed])
      if (done) break
      for (let at = 0; at < value.length; at += PIECE_BYTES) {
        if (held) send(held, false)
        held = value.subarray(at, at + PIECE_BYTES)
      }
    }
    if (!held) throw new Error('ElevenLabs realtime: the talk had no audio')
    commitSent = true
    send(held, true)
    return await within(final, finalMs, 'committed text')
  } finally {
    talk.signal.removeEventListener('abort', onAbort)
    timers.forEach(clearTimeout)
    ws.removeAllListeners('close')
    ws.on('error', () => {})
    ws.terminate()
  }
}
