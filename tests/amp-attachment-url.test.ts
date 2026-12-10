// B049: the download URL in a message to another host names this host's mesh address, never localhost
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('@/lib/hosts-config', () => ({ getSelfHost: () => ({ id: 'host-a', url: 'http://100.64.0.7:23000/' }) }))
vi.mock('@/lib/amp-auth', () => ({ extractApiKeyFromHeader: () => 'key', getAgentIdFromApiKey: () => 'agent-1' }))
vi.mock('@/lib/amp-attachments', async orig => ({
  ...(await orig<typeof import('@/lib/amp-attachments')>()),
  readRecord: (id: string) => ({ id, owner: 'agent-1', filename: 'a.txt', content_type: 'text/plain', size: 1, digest: 'sha256:x', scan_status: 'clean', uploaded_at: '2026-12-09T00:00:00Z', confirmed_at: '2026-12-09T00:00:00Z' }),
}))

import { getAttachmentStatus } from '@/services/amp-attachments-service'
import { generateAttachmentId } from '@/lib/amp-attachments'

const ID = generateAttachmentId()

afterEach(() => { delete process.env.AIMAESTRO_PUBLIC_URL })

describe('attachment download URL', () => {
  it('uses the mesh URL of this host', () => {
    const r = getAttachmentStatus(ID, 'Bearer key')
    expect(String(r.data!.url)).toMatch(/^http:\/\/100\.64\.0\.7:23000\/api\/v1\/attachments\/att_\d+_[a-f0-9]+\/content\?token=/)
  })
  it('AIMAESTRO_PUBLIC_URL still wins', () => {
    process.env.AIMAESTRO_PUBLIC_URL = 'https://maestro.example.com'
    expect(String(getAttachmentStatus(ID, 'Bearer key').data!.url)).toMatch(/^https:\/\/maestro\.example\.com\/api\/v1\//)
  })
})
