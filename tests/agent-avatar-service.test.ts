/**
 * Uploaded agent avatars (services/agent-avatar-service.ts): only real PNG,
 * JPEG and WebP (HEIC when the host can decode it) get in, at most 5 MB, and
 * only re-encoded WebP without metadata comes out, at 1024/256/128 px.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import sharp from 'sharp'

const AGENT = { id: 'agent-abc123', name: 'acme-dev' }
const updateAgent = vi.fn((_id: string, _u: { avatar?: string }) => AGENT)

vi.mock('@/lib/agent-registry', () => ({
  getAgent: (id: string) => (id === AGENT.id ? AGENT : null),
  getAgentBySession: (name: string) => (name === AGENT.name ? AGENT : null),
  updateAgent: (id: string, u: { avatar?: string }) => updateAgent(id, u),
}))
vi.mock('@/lib/hosts-config', () => ({ isSelf: () => true }))
vi.mock('@/lib/host-sync', () => ({ peerAuth: () => ({}) }))

const { setAgentAvatar, readAgentAvatar, receiveAvatarUpload, sniffImage } = await import('@/services/agent-avatar-service')

let home: string
let homeSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-'))
  homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home)
  updateAgent.mockClear()
})
afterEach(() => {
  homeSpy.mockRestore()
  fs.rmSync(home, { recursive: true, force: true })
})

const avatarDir = () => path.join(home, '.aimaestro', 'agents', AGENT.id, 'avatar')

// 800x600 with EXIF (incl. GPS-ish fields) so we can prove it is stripped and cropped to a square
const photo = (fmt: 'png' | 'jpeg' | 'webp') =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 40, b: 40 } } })
    .withExif({ IFD0: { Artist: 'Someone', Copyright: 'secret' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '4/1 36/1 0/1' } })
    .toFormat(fmt)
    .toBuffer()

describe('accepting a picture', () => {
  it.each(['png', 'jpeg', 'webp'] as const)('re-encodes a %s to square WebP at 3 sizes, no EXIF', async fmt => {
    const input = await photo(fmt)
    expect((await sharp(input).metadata()).exif).toBeDefined()

    const before = Date.now()
    const r = await setAgentAvatar(AGENT.id, input)
    expect(r.status).toBe(200)
    const avatar = (r.data as { avatar: string }).avatar
    expect(avatar).toMatch(new RegExp(`^/api/agents/${AGENT.id}/avatar\\?v=\\d+$`))
    expect(Number(avatar.split('v=')[1])).toBeGreaterThanOrEqual(before)
    expect(updateAgent).toHaveBeenCalledWith(AGENT.id, { avatar })

    for (const [file, px] of [['custom.webp', 600], ['custom-256.webp', 256], ['custom-128.webp', 128]] as const) {
      const out = fs.readFileSync(path.join(avatarDir(), file))
      expect(out.equals(input)).toBe(false)
      const meta = await sharp(out).metadata()
      expect([meta.format, meta.width, meta.height]).toEqual(['webp', px, px])
      expect(meta.exif).toBeUndefined()
      expect(meta.icc).toBeUndefined()
    }
  })

  it('caps the full copy at 1024 px and finds the agent by session name', async () => {
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#336699' } }).png().toBuffer()
    expect((await setAgentAvatar(AGENT.name, big)).status).toBe(200)
    const meta = await sharp(path.join(avatarDir(), 'custom.webp')).metadata()
    expect([meta.width, meta.height]).toEqual([1024, 1024])
  })

  it('takes the multipart field "file"', async () => {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(await photo('jpeg'))]), 'me.jpg')
    const r = await receiveAvatarUpload(AGENT.id, new Response(form))
    expect(r.status).toBe(200)
    const missing = await receiveAvatarUpload(AGENT.id, new Response(new FormData()))
    expect(missing.status).toBe(400)
  })
})

describe('refusing', () => {
  it.each([
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ['text', Buffer.from('hello, I am an image/png, honest')],
    ['PNG magic then junk', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not really')])],
  ])('%s with 415', async (_n, bytes) => {
    const r = await setAgentAvatar(AGENT.id, bytes)
    expect(r.status).toBe(415)
    expect(updateAgent).not.toHaveBeenCalled()
    expect(fs.existsSync(avatarDir())).toBe(false)
  })

  it('GIF with 415, whatever it is called', async () => {
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).gif().toBuffer()
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(gif)], { type: 'image/png' }), 'me.png')
    expect((await receiveAvatarUpload(AGENT.id, new Response(form))).status).toBe(415)
  })

  it('more than 5 MB with 413', async () => {
    const big = Buffer.concat([await photo('png'), Buffer.alloc(5 * 1024 * 1024)])
    expect((await setAgentAvatar(AGENT.id, big)).status).toBe(413)
  })

  it('an unknown agent or a path-like id with 404', async () => {
    const png = await photo('png')
    expect((await setAgentAvatar('../../etc', png)).status).toBe(404)
    expect((await setAgentAvatar('nobody', png)).status).toBe(404)
  })

  it('HEIC that cannot be decoded with a clear 415', async () => {
    const fake = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(64)])
    expect(sniffImage(fake)).toBe('heif')
    const r = await setAgentAvatar(AGENT.id, fake)
    expect(r.status).toBe(415)
  })
})

describe('serving', () => {
  it('serves the full copy and the small ones as WebP with nosniff', async () => {
    await setAgentAvatar(AGENT.id, await photo('png'))
    const full = readAgentAvatar(AGENT.id, null, true)
    expect(full.headers).toMatchObject({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable' })
    const small = readAgentAvatar(AGENT.id, '128', false)
    expect((await sharp(small.data as Buffer).metadata()).width).toBe(128)
    expect(small.headers?.['Cache-Control']).toBe('no-cache')
    expect(readAgentAvatar(AGENT.id, '64', true).status).toBe(400)
  })

  it('404s when nothing was uploaded', () => {
    expect(readAgentAvatar(AGENT.id, null, true).status).toBe(404)
  })
})
