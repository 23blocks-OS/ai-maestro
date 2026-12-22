/** A file given in the chat to a remote agent lands on its machine, and the agent is told the path there. */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const m = vi.hoisted(() => ({ upload: vi.fn(), send: vi.fn() }))
vi.mock('@/lib/agent-registry', async (orig) => ({
  ...(await orig<any>()),
  getAgent: (id: string) => ({ id, name: 'bob', deployment: { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.0.0.5:9000' } } }),
}))
vi.mock('@/lib/remote-agent-client', async (orig) => ({ ...(await orig<any>()), remoteClientFor: () => ({ upload: m.upload }) }))
vi.mock('@/services/agents-chat-service', () => ({ sendChatMessage: m.send }))

import { uploadFilesToAgent } from '@/services/agents-upload-service'
import { RemoteAgentError } from '@/lib/remote-agent-client'

const txt = (filename: string) => ({ filename, contentType: 'text/plain', bytes: Buffer.from('hello') })
beforeEach(() => {
  m.upload.mockReset().mockImplementation(async (name: string) => ({ path: `/home/agent/.aimaestro/uploads/a/${name}` }))
  m.send.mockReset().mockResolvedValue({ data: { success: true }, status: 200 })
})

describe('files for a remote agent', () => {
  it('saves them on its machine and names those paths', async () => {
    const r = await uploadFilesToAgent('a', [txt('a.txt'), txt('b.txt')])
    expect((r.data as any).files.map((f: any) => f.path)).toEqual(['/home/agent/.aimaestro/uploads/a/a.txt', '/home/agent/.aimaestro/uploads/a/b.txt'])
    expect(m.upload.mock.calls[0][1].toString()).toBe('hello')
    expect(m.send.mock.calls[0][1]).toContain('/home/agent/.aimaestro/uploads/a/b.txt')
  })

  it('sends nothing when one file is refused', async () => {
    const exe = { filename: 'x.txt', contentType: 'text/plain', bytes: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]) }
    expect((await uploadFilesToAgent('a', [txt('a.txt'), exe])).status).toBe(400)
    expect(m.upload).not.toHaveBeenCalled()
  })

  it('tells the person, not the agent, when the machine is too old, down, or answers a bad path', async () => {
    m.upload.mockRejectedValueOnce(new RemoteAgentError('x', 'http', 404))
    const old = await uploadFilesToAgent('a', [txt('a.txt')])
    expect(old.status).toBe(503)
    expect(JSON.stringify(old)).toContain('must be updated')
    m.upload.mockRejectedValueOnce(new RemoteAgentError('x', 'network'))
    expect((await uploadFilesToAgent('a', [txt('a.txt')])).status).toBe(503)
    m.upload.mockResolvedValueOnce({ path: '/x"\nrm -rf' })
    expect((await uploadFilesToAgent('a', [txt('a.txt')])).status).toBe(503)
    expect(m.send).not.toHaveBeenCalled()
  })
})
