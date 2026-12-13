/**
 * Speech from ElevenLabs (docs/SPEC-ELEVENLABS-VOICE.md). The host holds the key and asks for one sentence at a time.
 * It yields the same WAV as Kokoro, 16-bit mono at 24 kHz, so nothing after this file knows which engine spoke.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { getBackend } from './secret-vault.mjs'

const API = 'https://api.elevenlabs.io'
const MODEL = 'eleven_flash_v2_5' // a constant, not a setting: an agent sounds the same on every host
const RATE = 24000
const MAX_PCM = 8 * RATE * 2 // speaker.play takes 384 KiB: 8 s of 16-bit mono
// About what fits in one 8-second clip, at a normal speaking rate
const CLIP_CHARS = 110
const REQUEST_MS = 20_000
const KEY_MS = 60_000
export const KEY_NAME = 'ELEVENLABS_API_KEY'

/** Read from the vault at most once a minute, so a key added with aim-secret works with no restart. */
export async function elevenLabsKey() {
  const cached = globalThis._elevenLabsKey
  if (cached && Date.now() - cached.at < KEY_MS) return cached.value
  let value = null
  try {
    value = await getBackend().get(KEY_NAME)
  } catch (err) {
    console.error(`[Voice] Could not read ${KEY_NAME}: ${err.message}`)
  }
  globalThis._elevenLabsKey = { value, at: Date.now() }
  return value
}

export const splitSentences = (text) => text.trim().split(/(?<=[.!?…])\s+/).filter(Boolean)

export function wavFrom(pcm) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(pcm.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

export async function request(url, init, fetcher, signal) {
  for (let attempt = 0; ; attempt++) {
    let res
    try {
      // A body that is a function is made again for the retry: a FormData is read once
      res = await fetcher(url, { ...init, ...(typeof init.body === 'function' ? { body: init.body() } : {}), signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]) })
    } catch (err) {
      if (signal.aborted || attempt) throw new Error(`ElevenLabs did not answer: ${err.message}`)
      continue
    }
    if (res.ok) return res
    if (attempt || (res.status !== 429 && res.status < 500)) throw new Error(`ElevenLabs answered ${res.status}`)
  }
}

/**
 * Yields WAV paths for the text. The first sentence comes alone, so the agent starts talking at once. The rest is
 * asked for while it plays and joined into clips of up to 8 seconds: each clip a device plays has a gap before it (a
 * signed request, a player starting), so fewer clips means fewer gaps. It asks ahead by about one clip of text and no
 * more: a person may interrupt, and audio nobody hears is still paid for. A failure carries `.rest`, the text not yet
 * spoken, so another engine can finish the reply.
 */
export async function* synthesize(text, voiceId, { getKey = elevenLabsKey, fetcher = fetch } = {}) {
  const key = await getKey()
  if (!key) throw Object.assign(new Error(`no ${KEY_NAME} on this host`), { rest: text })
  if (!voiceId) throw Object.assign(new Error('no ElevenLabs voice chosen'), { rest: text })
  const sentences = splitSentences(text)
  const stop = new AbortController()
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-eleven-'))
  const ask = async (i) => {
    const res = await request(`${API}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_${RATE}`, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: sentences[i], model_id: MODEL, previous_text: sentences[i - 1], next_text: sentences[i + 1] }),
    }, fetcher, stop.signal)
    return Buffer.from(await res.arrayBuffer())
  }
  // The next group: the sentences after `from` that fit about one clip, asked for together. The first is always alone.
  const group = (from) => {
    if (from >= sentences.length) return null
    let to = from + 1
    if (from > 0) for (let chars = sentences[from].length; to < sentences.length && chars + sentences[to].length <= CLIP_CHARS; to++) chars += sentences[to].length
    const asked = Promise.all(Array.from({ length: to - from }, (_, k) => ask(from + k)))
    asked.catch(() => {}) // read when its turn comes; stopping early must not leave it unhandled
    return { from, to, asked }
  }
  let number = 0
  let current = group(0)
  try {
    while (current) {
      const pcm = Buffer.concat(await current.asked)
      if (!pcm.length) throw new Error('ElevenLabs sent no audio')
      const next = group(current.to)
      for (let at = 0; at < pcm.length; at += MAX_PCM) {
        const file = path.join(out, `${String(++number).padStart(3, '0')}.wav`)
        fs.writeFileSync(file, wavFrom(pcm.subarray(at, at + MAX_PCM)))
        yield file
      }
      current = next
    }
  } catch (err) {
    err.rest = sentences.slice(current?.from ?? 0).join(' ')
    throw err
  } finally {
    stop.abort()
    fs.rmSync(out, { recursive: true, force: true })
  }
}

/** The text in the groups synthesize asks for: the first sentence alone, then about one 8-second clip each. */
export function groupSentences(text) {
  const sentences = splitSentences(text)
  const groups = []
  for (let from = 0; from < sentences.length; ) {
    let to = from + 1
    if (from > 0) for (let chars = sentences[from].length; to < sentences.length && chars + sentences[to].length <= CLIP_CHARS; to++) chars += sentences[to].length
    groups.push(sentences.slice(from, to).join(' '))
    from = to
  }
  return groups
}

/**
 * ADP S014: one group's speech as 16 kHz PCM, yielded as ElevenLabs sends it. The streaming endpoint is the one its
 * latency guide recommends when the text is known up front (the WebSocket one is for text that arrives in pieces).
 * Pieces may end in the middle of a sample; whoever reads them joins them.
 */
export async function* streamSpeech(text, voiceId, { previous, next, signal, getKey = elevenLabsKey, fetcher = fetch } = {}) {
  const key = await getKey()
  if (!key) throw new Error(`no ${KEY_NAME} on this host`)
  if (!voiceId) throw new Error('no ElevenLabs voice chosen')
  const stop = new AbortController()
  const res = await request(`${API}/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=pcm_16000`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: MODEL, previous_text: previous, next_text: next }),
  }, fetcher, signal ? AbortSignal.any([signal, stop.signal]) : stop.signal)
  let bytes = 0
  try {
    for await (const piece of res.body) {
      bytes += piece.length
      yield Buffer.from(piece)
    }
  } finally {
    stop.abort() // a reader that stopped early closes the request
  }
  if (!bytes) throw new Error('ElevenLabs sent no audio')
}

/** The voices this key can use. */
export async function listVoices({ getKey = elevenLabsKey, fetcher = fetch } = {}) {
  const key = await getKey()
  if (!key) return null
  // shortcut: first 100 voices only; add next_page_token if an account holds more
  const res = await request(`${API}/v2/voices?page_size=100&include_total_count=false`, { headers: { 'xi-api-key': key } }, fetcher, new AbortController().signal)
  const { voices = [] } = await res.json()
  return voices.map((v) => ({ id: v.voice_id, name: v.name, category: v.category, previewUrl: v.preview_url, labels: v.labels }))
}
