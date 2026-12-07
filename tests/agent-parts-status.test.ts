// One agent, several parts (main session, a voice part): the agent shows the most pressing state of any part
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

const agents = [{ id: 'a1', name: 'acme-bot', workingDirectory: '/repos/acme' }]
vi.mock('@/lib/agent-registry', () => ({
  loadAgents: () => agents,
  getAgent: (id: string) => agents.find((a) => a.id === id) || null,
}))
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-'))
process.env.HOME = tmpHome
vi.spyOn(os, 'homedir').mockReturnValue(tmpHome)

const { hookStatus, partStatus, sessionActivity } = await import('@/services/shared-state')
const { getActivity, reportPartStatus, PART_STATUS_TTL_MS } = await import('@/services/sessions-service')
const statusOf = async () => (await getActivity({ localOnly: true }))['acme-bot']?.status

beforeEach(() => { hookStatus.clear(); partStatus.clear(); sessionActivity.clear() })

describe('an agent made of parts', () => {
  it('is Working while its voice part talks, though its main session is Ready', async () => {
    hookStatus.set('acme-bot', { status: 'idle', at: Date.now() })
    expect(await statusOf()).toBe('idle')
    expect(reportPartStatus('a1', 'voice', 'active').status).toBe(200)
    expect(await statusOf()).toBe('active')
    reportPartStatus('a1', 'voice', 'idle')
    expect(await statusOf()).toBe('idle')
  })

  it('Needs you from the main session wins over a working part', async () => {
    hookStatus.set('acme-bot', { status: 'permission_request', at: Date.now() })
    reportPartStatus('a1', 'voice', 'active')
    expect(await statusOf()).toBe('waiting')
  })

  it('a part that never said it stopped is forgotten after its TTL', async () => {
    reportPartStatus('a1', 'voice', 'active')
    partStatus.get('a1')!.get('voice')!.at = Date.now() - PART_STATUS_TTL_MS - 1
    expect(await statusOf()).toBeUndefined()
  })

  it('refuses an unknown agent or status', () => {
    expect(reportPartStatus('nobody', 'voice', 'active').status).toBe(404)
    expect(reportPartStatus('a1', 'voice', 'dancing' as any).status).toBe(400)
  })
})
