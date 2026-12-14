/**
 * A person's own picture as an agent's avatar.
 *
 * POST /api/agents/{id}/avatar takes one multipart field, "file": PNG, JPEG,
 * WebP or HEIC/HEIF, at most 5 MB, recognised by its first bytes (the name and
 * Content-Type are ignored). The picture is decoded and re-encoded with sharp:
 * the uploaded bytes are never stored or served, and the metadata (EXIF, GPS)
 * is dropped. It is turned upright, cropped to a centred square and saved in
 * the agent's own directory, beside its living-avatar loops:
 *
 *   ~/.aimaestro/agents/<id>/avatar/custom.webp      (at most 1024 px)
 *   ~/.aimaestro/agents/<id>/avatar/custom-256.webp
 *   ~/.aimaestro/agents/<id>/avatar/custom-128.webp
 *
 * The registry's `avatar` becomes /api/agents/<id>/avatar?v=<ms>, and
 * getAvatarThumbUrl (lib/hash-utils) maps it to ?size=128|256 for small draws.
 */

import fs from 'fs'
import path from 'path'
import { getAgent, getAgentBySession, updateAgent } from '@/lib/agent-registry'
import { avatarDir } from '@/lib/avatar-loops'
import { isSelf } from '@/lib/hosts-config'
import { peerAuth } from '@/lib/host-sync'
import {
  agentNotFound,
  invalidRequest,
  payloadTooLarge,
  serviceError,
  type ServiceResult,
} from '@/services/service-errors'

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024
const FULL_PX = 1024
export const AVATAR_SIZES = [128, 256] as const
// A 5 MB file can still decode to a huge bitmap; 64 MP covers a 48 MP phone photo
const MAX_PIXELS = 64_000_000

type Kind = 'png' | 'jpeg' | 'webp' | 'heif'

/** What the first bytes say the file is, or null for anything not accepted. */
export function sniffImage(b: Buffer): Kind | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp'
    && ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'].includes(b.toString('latin1', 8, 12))) return 'heif'
  return null
}

function resolveAgent(idOrSession: string) {
  return getAgent(idOrSession) || getAgentBySession(idOrSession)
}

function filePath(dir: string, size?: number): string {
  return path.join(dir, size ? `custom-${size}.webp` : 'custom.webp')
}

/** Decode, re-encode and store; set the registry avatar. */
export async function setAgentAvatar(idOrSession: string, bytes: Buffer): Promise<ServiceResult<{ avatar: string }>> {
  const agent = resolveAgent(idOrSession)
  if (!agent) return agentNotFound(idOrSession)
  const dir = avatarDir(agent.id)
  if (!dir) return invalidRequest('Invalid agent id')

  if (bytes.length === 0) return invalidRequest('The "file" field is empty')
  if (bytes.length > MAX_AVATAR_BYTES) return payloadTooLarge('The picture is larger than 5 MB')
  const kind = sniffImage(bytes)
  if (!kind) return serviceError('invalid_format', 'Only PNG, JPEG, WebP and HEIC/HEIF pictures are accepted', 415)

  // Loaded here, not at import: on a CPU without x86-64-v2 sharp's binary does not load, and a
  // top-level import then failed the whole build (page data collection imports this module).
  let sharp: typeof import('sharp').default
  try {
    sharp = (await import('sharp')).default
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return serviceError('internal_error', 'This server cannot process pictures (the image library does not load on its CPU)', 503, { details: { cause: msg } })
  }

  let full: Buffer
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata()
    if (meta.format !== kind) throw new Error(`content is ${meta.format}, not ${kind}`)
    const side = Math.min(FULL_PX, meta.width || FULL_PX, meta.height || FULL_PX)
    // rotate() applies the EXIF orientation; sharp writes no metadata unless asked, so EXIF/GPS/ICC are dropped
    full = await sharp(bytes, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize(side, side, { fit: 'cover', position: 'centre' })
      .webp({ quality: 85 })
      .toBuffer()
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    if (kind === 'heif') {
      // The prebuilt libvips in sharp has no HEVC decoder (libde265), so iPhone HEIC photos do not decode
      return serviceError('invalid_format', 'This server cannot decode HEIC pictures. Send a JPEG, PNG or WebP instead', 415, { details: { cause: msg } })
    }
    return serviceError('invalid_format', 'The picture could not be decoded', 415, { details: { cause: msg } })
  }

  const outputs: Array<[string, Buffer]> = [[filePath(dir), full]]
  for (const size of AVATAR_SIZES) {
    outputs.push([filePath(dir, size), await sharp(full).resize(size, size).webp({ quality: 82 }).toBuffer()])
  }
  fs.mkdirSync(dir, { recursive: true })
  for (const [file, data] of outputs) {
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, data)
    fs.renameSync(tmp, file)
  }

  const avatar = `/api/agents/${agent.id}/avatar?v=${Date.now()}`
  if (!updateAgent(agent.id, { avatar })) return serviceError('internal_error', 'The picture was saved but the agent could not be updated', 500)
  return { data: { avatar }, status: 200 }
}

/**
 * POST /api/agents/{id}/avatar for the Next route and the headless router. The
 * files must live on the agent's own host, so a remote agent's upload is sent there.
 */
export async function receiveAvatarUpload(
  idOrSession: string,
  body: { formData(): Promise<FormData>; headers?: Headers },
): Promise<ServiceResult<any>> {
  try {
    const declared = Number(body.headers?.get('content-length') || 0)
    if (declared > MAX_AVATAR_BYTES + 64 * 1024) return payloadTooLarge('The picture is larger than 5 MB')
    const file = (await body.formData()).get('file')
    if (!file || typeof file === 'string') return invalidRequest('Send the picture as the multipart field "file"')
    if (file.size > MAX_AVATAR_BYTES) return payloadTooLarge('The picture is larger than 5 MB')

    const agent = resolveAgent(idOrSession)
    const isLocal = !agent?.hostId || isSelf(agent.hostId) || (agent?.hostUrl ? isSelf(agent.hostUrl) : false)
    if (agent && !isLocal && agent.hostUrl) {
      const proxied = new FormData()
      proxied.append('file', file, file.name || 'avatar')
      const res = await fetch(`${agent.hostUrl}/api/agents/${agent.id}/avatar`, {
        method: 'POST', body: proxied, headers: peerAuth(agent.hostUrl), signal: AbortSignal.timeout(60_000),
      })
      return { data: await res.json().catch(() => ({})), status: res.status }
    }
    return await setAgentAvatar(idOrSession, Buffer.from(await file.arrayBuffer()))
  } catch (error) {
    console.error('[Agent Avatar] Error:', error)
    return serviceError('internal_error', error instanceof Error ? error.message : 'Unknown error', 500)
  }
}

/** GET /api/agents/{id}/avatar[?size=128|256][&v=...]: the stored WebP. */
export function readAgentAvatar(idOrSession: string, size: string | null, versioned: boolean): ServiceResult<Buffer> {
  const agent = resolveAgent(idOrSession)
  if (!agent) return agentNotFound(idOrSession)
  const dir = avatarDir(agent.id)
  if (!dir) return invalidRequest('Invalid agent id')
  const px = size ? Number(size) : 0
  if (size && !(AVATAR_SIZES as readonly number[]).includes(px)) return invalidRequest('size must be 128 or 256')
  let data: Buffer
  try { data = fs.readFileSync(filePath(dir, px || undefined)) } catch { return serviceError('not_found', 'This agent has no uploaded avatar', 404) }
  return {
    data,
    status: 200,
    headers: {
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
      // ?v= changes on every upload, so a versioned URL never goes stale
      'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'no-cache',
    },
  }
}
