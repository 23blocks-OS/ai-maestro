/**
 * Speech for small speakers (backlog F131): low cut, compressor, limiter. A board's speaker is quiet and distorts
 * when its volume goes up; speech that is loud on average plays louder at the same volume. Measured on a XIAO with a
 * MAX98357A (2026-11-23): ElevenLabs speech went from -22.5 to about -15 dBFS on average, clean at the board's 12%.
 * The same chain as `highpass=180,acompressor=threshold=-30dB:ratio=6:attack=3:release=60:makeup=10,alimiter=0.89`
 * (ffmpeg's compressor follows the RMS level, and its makeup is a linear factor).
 */
const CUT_HZ = 180
const THRESHOLD_DB = -30
const RATIO = 6
const ATTACK_MS = 3
const RELEASE_MS = 60
const MAKEUP_DB = 20 // ffmpeg's makeup=10 is a linear factor: x10, +20 dB
const CEILING = 0.89 // -1 dBFS
const LOOKAHEAD_MS = 2
const LIMIT_RELEASE_MS = 40

/** Finds a chunk of a RIFF/WAVE buffer: its start and size, or null. */
function chunk(wav, id) {
  for (let at = 12; at + 8 <= wav.length; ) {
    const size = wav.readUInt32LE(at + 4)
    if (wav.toString('ascii', at, at + 4) === id) return at + 8 + size <= wav.length ? { at: at + 8, size } : null
    at += 8 + size + (size & 1)
  }
  return null
}

/** A louder copy of a 16-bit mono PCM WAV; anything else comes back unchanged. */
export function louder(wav) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return wav
  const fmt = chunk(wav, 'fmt '), data = chunk(wav, 'data')
  if (!fmt || !data || fmt.size < 16) return wav
  const format = wav.readUInt16LE(fmt.at), channels = wav.readUInt16LE(fmt.at + 2)
  const rate = wav.readUInt32LE(fmt.at + 4), bits = wav.readUInt16LE(fmt.at + 14)
  if (format !== 1 || channels !== 1 || bits !== 16 || rate < 8000) return wav
  const n = Math.floor(data.size / 2)
  const x = new Float32Array(n)
  for (let i = 0; i < n; i++) x[i] = wav.readInt16LE(data.at + 2 * i) / 32768

  // Low cut: RBJ high-pass biquad, Q 0.707. A small speaker cannot play this range; it only uses up the headroom.
  const w = (2 * Math.PI * CUT_HZ) / rate, alpha = Math.sin(w) / (2 * Math.SQRT1_2), cos = Math.cos(w), a0 = 1 + alpha
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = b0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0
  for (let i = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0; i < n; i++) {
    const y = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y
    x[i] = y
  }

  // Compressor: an RMS envelope with attack and release; above the threshold, 6:1; then the makeup gain
  const att = Math.exp(-1 / ((ATTACK_MS / 1000) * rate)), rel = Math.exp(-1 / ((RELEASE_MS / 1000) * rate))
  for (let i = 0, env = 0; i < n; i++) {
    const power = x[i] * x[i]
    env = power > env ? att * env + (1 - att) * power : rel * env + (1 - rel) * power
    const over = 10 * Math.log10(env + 1e-12) - THRESHOLD_DB
    const gainDb = (over > 0 ? -over * (1 - 1 / RATIO) : 0) + MAKEUP_DB
    x[i] *= 10 ** (gainDb / 20)
  }

  // Limiter: the gain each sample needs to stay under the ceiling, the smallest over a short look ahead, released
  // slowly. The final clamp only catches rounding.
  const ahead = Math.max(1, Math.round((LOOKAHEAD_MS / 1000) * rate))
  const need = new Float32Array(n)
  for (let i = 0; i < n; i++) need[i] = Math.min(1, CEILING / (Math.abs(x[i]) + 1e-9))
  const lrel = 1 - Math.exp(-1 / ((LIMIT_RELEASE_MS / 1000) * rate))
  const out = Buffer.from(wav)
  for (let i = 0, g = 1; i < n; i++) {
    let low = need[i]
    for (let k = 1; k < ahead && i + k < n; k++) if (need[i + k] < low) low = need[i + k]
    g = Math.min(low, g + lrel * (1 - g))
    const v = Math.max(-CEILING, Math.min(CEILING, x[i] * g))
    out.writeInt16LE(Math.round(v * 32767), data.at + 2 * i)
  }
  return out
}

/**
 * A copy of a 16-bit mono PCM WAV at a lower sample rate; anything else, or a rate that is not lower, comes back
 * unchanged. A board on Wi-Fi downloads, checks and decodes every byte before it plays: 16 kHz is a third smaller
 * than 24 kHz and still clear speech (ADP speaker.play takes any 16-bit PCM WAV; the ESP32 client plays 8 to 48 kHz).
 */
export function atRate(wav, rate) {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') return wav
  const fmt = chunk(wav, 'fmt '), data = chunk(wav, 'data')
  if (!fmt || !data || fmt.size < 16) return wav
  const format = wav.readUInt16LE(fmt.at), channels = wav.readUInt16LE(fmt.at + 2)
  const from = wav.readUInt32LE(fmt.at + 4), bits = wav.readUInt16LE(fmt.at + 14)
  if (format !== 1 || channels !== 1 || bits !== 16 || !(rate < from)) return wav
  const n = Math.floor(data.size / 2)
  const x = new Float32Array(n)
  for (let i = 0; i < n; i++) x[i] = wav.readInt16LE(data.at + 2 * i)
  // Low-pass below the new Nyquist (windowed sinc, Hann, 0.45 of the new rate) so nothing folds back as hiss
  const TAPS = 24, fc = (0.45 * rate) / from
  const h = new Float32Array(2 * TAPS + 1)
  let sum = 0
  for (let k = -TAPS; k <= TAPS; k++) sum += h[k + TAPS] = (k ? Math.sin(2 * Math.PI * fc * k) / (Math.PI * k) : 2 * fc) * (0.5 + 0.5 * Math.cos((Math.PI * k) / (TAPS + 1)))
  const y = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let v = 0
    for (let k = -TAPS; k <= TAPS; k++) { const j = i + k; if (j >= 0 && j < n) v += x[j] * h[k + TAPS] }
    y[i] = v / sum
  }
  // Then read it at the new rate, between samples by straight lines
  const m = Math.floor((n * rate) / from)
  const out = Buffer.alloc(44 + 2 * m)
  out.write('RIFF', 0); out.writeUInt32LE(36 + 2 * m, 4); out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34)
  out.write('data', 36); out.writeUInt32LE(2 * m, 40)
  for (let j = 0; j < m; j++) {
    const t = (j * from) / rate, i = Math.floor(t), f = t - i
    const v = y[i] * (1 - f) + (i + 1 < n ? y[i + 1] : y[i]) * f
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), 44 + 2 * j)
  }
  return out
}

/**
 * louder() for speech that arrives in pieces (ADP S014 streamed playback): the same chain, sample for sample, so the
 * pieces joined are exactly louder() of the whole clip. push() takes 16-bit mono PCM of any length and returns what is
 * ready; the limiter's look ahead holds back about 2 ms, which end() returns.
 */
export function louderStream(rate) {
  const f = Math.fround
  const w = (2 * Math.PI * CUT_HZ) / rate, alpha = Math.sin(w) / (2 * Math.SQRT1_2), cos = Math.cos(w), a0 = 1 + alpha
  const b0 = (1 + cos) / 2 / a0, b1 = -(1 + cos) / a0, b2 = b0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0
  const att = Math.exp(-1 / ((ATTACK_MS / 1000) * rate)), rel = Math.exp(-1 / ((RELEASE_MS / 1000) * rate))
  const ahead = Math.max(1, Math.round((LOOKAHEAD_MS / 1000) * rate))
  const lrel = 1 - Math.exp(-1 / ((LIMIT_RELEASE_MS / 1000) * rate))
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, env = 0, g = 1, carry = null
  const xs = [], needs = [] // samples waiting for their look ahead
  const emit = (out, final) => {
    while (xs.length && (final || xs.length >= ahead)) {
      let low = needs[0]
      for (let k = 1; k < ahead && k < needs.length; k++) if (needs[k] < low) low = needs[k]
      g = Math.min(low, g + lrel * (1 - g))
      const v = Math.max(-CEILING, Math.min(CEILING, xs.shift() * g))
      needs.shift()
      out.push(Math.round(v * 32767))
    }
  }
  const run = (final) => (pcm) => {
    let bytes = carry ? Buffer.concat([carry, pcm]) : pcm
    carry = bytes.length % 2 ? bytes.subarray(bytes.length - 1) : null
    const out = []
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const s = f(bytes.readInt16LE(i) / 32768)
      const y = b0 * s + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
      x2 = x1; x1 = s; y2 = y1; y1 = y
      let v = f(y)
      const power = v * v
      env = power > env ? att * env + (1 - att) * power : rel * env + (1 - rel) * power
      const over = 10 * Math.log10(env + 1e-12) - THRESHOLD_DB
      v = f(v * 10 ** (((over > 0 ? -over * (1 - 1 / RATIO) : 0) + MAKEUP_DB) / 20))
      xs.push(v)
      needs.push(f(Math.min(1, CEILING / (Math.abs(v) + 1e-9))))
      emit(out, false)
    }
    emit(out, final)
    const buf = Buffer.alloc(out.length * 2)
    out.forEach((v, i) => buf.writeInt16LE(v, i * 2))
    return buf
  }
  return { push: run(false), end: () => run(true)(Buffer.alloc(0)) }
}
