/**
 * Sessions Service Tests
 *
 * Tests the pure business logic in services/sessions-service.ts.
 * Mocks all lib/ dependencies and runtime integration points.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { resetFixtureCounter } from '../test-utils/fixtures'
import { type ServiceError } from '@/services/service-errors'

// ============================================================================
// Mocks — vi.hoisted() ensures availability before vi.mock() runs
// ============================================================================

const {
  mockRuntime,
  mockAgentRegistry,
  mockHostsConfig,
  mockSessionPersistence,
  mockAmpInboxWriter,
  mockSharedState,
  mockFs,
} = vi.hoisted(() => {
  const mockRuntime = {
    listSessions: vi.fn().mockResolvedValue([]),
    sessionExists: vi.fn().mockResolvedValue(false),
    createSession: vi.fn().mockResolvedValue(undefined),
    killSession: vi.fn().mockResolvedValue(undefined),
    renameSession: vi.fn().mockResolvedValue(undefined),
    sendKeys: vi.fn().mockResolvedValue(undefined),
    cancelCopyMode: vi.fn().mockResolvedValue(undefined),
    setEnvironment: vi.fn().mockResolvedValue(undefined),
    unsetEnvironment: vi.fn().mockResolvedValue(undefined),
  }

  return {
    mockRuntime,
    mockAgentRegistry: {
      getAgent: vi.fn((id: string) => (id ? { id, name: id, program: 'claude' } : null)),
      getAgentBySession: vi.fn(),
      getAgentByName: vi.fn(),
      createAgent: vi.fn(),
      deleteAgentBySession: vi.fn(),
      renameAgentSession: vi.fn(),
      loadAgents: vi.fn().mockReturnValue([]),
      folderOwner: vi.fn().mockReturnValue(null),
      folderTakenMessage: vi.fn((dir: string, owner: { name: string }) => `The folder ${dir} already belongs to agent "${owner.name}".`),
      nameTakenElsewhere: vi.fn(() => null),
    },
    mockHostsConfig: {
      getHosts: vi.fn().mockReturnValue([{ id: 'test-host', name: 'Test Host', url: 'http://localhost:23000' }]),
      getSelfHost: vi.fn().mockReturnValue({ id: 'test-host', name: 'Test Host', url: 'http://localhost:23000' }),
      getSelfHostId: vi.fn().mockReturnValue('test-host'),
      isSelf: vi.fn().mockReturnValue(true),
      getHostById: vi.fn().mockReturnValue(null),
      findHostByAnyIdentifier: vi.fn().mockReturnValue(undefined),
    },
    mockSessionPersistence: {
      persistSession: vi.fn(),
      loadPersistedSessions: vi.fn().mockReturnValue([]),
      unpersistSession: vi.fn().mockReturnValue(true),
    },
    mockAmpInboxWriter: {
      initAgentAMPHome: vi.fn().mockResolvedValue(undefined),
      getAgentAMPDir: vi.fn().mockReturnValue('/tmp/amp/test'),
    },
    mockSharedState: {
      sessionActivity: new Map<string, number>(),
      agentActivity: new Map<string, number>(),
      // Read by lib/session-idle, which sessions-service delegates its
      // busy/idle question to. Omitting it makes isSessionIdle() deref
      // undefined rather than fail a clear assertion.
      hookStatus: new Map<string, { status: string; notificationType?: string; at: number }>(),
      partStatus: new Map<string, Map<string, { status: string; at: number }>>(),
      peerActivity: new Map(),
      broadcastStatusUpdate: vi.fn(),
    },
    mockFs: {
      default: {
        readFileSync: vi.fn().mockReturnValue(JSON.stringify({ version: '0.24.2' })),
        existsSync: vi.fn().mockReturnValue(false),
        readdirSync: vi.fn().mockReturnValue([]),
        mkdirSync: vi.fn(),
        writeFileSync: vi.fn(),
        unlinkSync: vi.fn(),
      },
    },
  }
})

vi.mock('@/lib/agent-runtime', () => ({
  getRuntime: vi.fn().mockReturnValue(mockRuntime),
}))
// restoreSessions re-WAKES rather than opening a bare tmux session, so the
// wake path is what these tests must assert against.
vi.mock('@/services/agents-core-service', () => ({
  wakeAgent: vi.fn(async () => ({ data: { success: true }, status: 200 })),
}))
vi.mock('@/lib/agent-registry', () => mockAgentRegistry)
vi.mock('@/lib/hosts-config', () => mockHostsConfig)
vi.mock('@/lib/session-persistence', () => mockSessionPersistence)
vi.mock('@/lib/amp-inbox-writer', () => mockAmpInboxWriter)
vi.mock('@/services/shared-state', () => mockSharedState)
vi.mock('fs', () => mockFs)
// Folder resolution has its own tests (tests/working-directory.test.ts); here
// it passes a given folder through and gives ~/agents/<name> for none.
const mockResolveWorkingDirectory = vi.hoisted(() => vi.fn((input: string | undefined, name: string) =>
  input === '/missing'
    ? { ok: false, warnings: [], error: 'The folder /missing does not exist.' }
    : { ok: true, cwd: input || `/home/u/agents/${name}`, warnings: [] }))
vi.mock('@/lib/working-directory', () => ({ resolveWorkingDirectory: mockResolveWorkingDirectory }))
vi.mock('child_process', () => ({
  // exec/execFile must be callback-style for promisify to work
  exec: vi.fn((_cmd: string, cb: Function) => cb(null, { stdout: '', stderr: '' })),
  execFile: vi.fn((_file: string, _args: string[], _opts: any, cb: Function) => cb(null, { stdout: '', stderr: '' })),
  execSync: vi.fn().mockReturnValue(''),
}))

// ============================================================================
// Import module under test (after mocks)
// ============================================================================

import {
  listSessions,
  listLocalSessions,
  createSession,
  deleteSession,
  renameSession,
  sendCommand,
  checkIdleStatus,
  listRestorableSessions,
  restoreSessions,
  broadcastActivityUpdate,
  deletePersistedSession,
  getActivity,
} from '@/services/sessions-service'

// ============================================================================
// Setup
// ============================================================================

beforeEach(() => {
  vi.clearAllMocks()
  resetFixtureCounter()
  mockSharedState.sessionActivity.clear()
  mockSharedState.agentActivity.clear()
  mockSharedState.hookStatus.clear()
  // Reset runtime mock defaults
  mockRuntime.listSessions.mockResolvedValue([])
  mockRuntime.sessionExists.mockResolvedValue(false)
  mockRuntime.createSession.mockResolvedValue(undefined)
  mockHostsConfig.getSelfHost.mockReturnValue({ id: 'test-host', name: 'Test Host', url: 'http://localhost:23000' })
  mockHostsConfig.getHosts.mockReturnValue([{ id: 'test-host', name: 'Test Host', url: 'http://localhost:23000' }])
  mockHostsConfig.isSelf.mockReturnValue(true)
  mockAgentRegistry.loadAgents.mockReturnValue([])
})

// ============================================================================
// listSessions
// ============================================================================

describe('listSessions', () => {
  // NOTE: listSessions has a module-level 3s cache that persists across tests.
  // We test caching in a single test. For session data behavior, use listLocalSessions.

  it('returns sessions and caches subsequent calls', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'agent-1', workingDirectory: '/home/test', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const first = await listSessions()
    expect(first.sessions).toHaveLength(1)
    expect(first.sessions[0].name).toBe('agent-1')
    expect(first.sessions[0].hostId).toBe('test-host')

    // Second call within 3s should be cached
    const second = await listSessions()
    expect(second.fromCache).toBe(true)
    expect(second.sessions).toHaveLength(1)
  })
})

// ============================================================================
// listLocalSessions
// ============================================================================

describe('listLocalSessions', () => {
  it('returns local sessions', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'local-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const result = await listLocalSessions()

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0].name).toBe('local-agent')
  })

  it('returns empty when no self host configured', async () => {
    mockHostsConfig.getSelfHost.mockReturnValue(null)

    const result = await listLocalSessions()

    expect(result.sessions).toEqual([])
  })

  it('returns empty when no sessions found', async () => {
    mockRuntime.listSessions.mockResolvedValue([])

    const result = await listLocalSessions()

    expect(result.sessions).toEqual([])
  })

  it('marks session as active when recently active', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'active-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])
    mockSharedState.sessionActivity.set('active-agent', Date.now())

    const result = await listLocalSessions()

    expect(result.sessions[0].status).toBe('active')
  })

  it('marks session as disconnected when no activity recorded', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'quiet-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const result = await listLocalSessions()

    expect(result.sessions[0].status).toBe('disconnected')
  })

  it('marks session as idle when activity is old', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'old-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])
    mockSharedState.sessionActivity.set('old-agent', Date.now() - 10000) // 10s ago > 3s threshold

    const result = await listLocalSessions()

    expect(result.sessions[0].status).toBe('idle')
  })

  it('links agentId from registry', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'known-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])
    mockAgentRegistry.getAgentBySession.mockReturnValue({ id: 'uuid-123' })

    const result = await listLocalSessions()

    expect(result.sessions[0].agentId).toBe('uuid-123')
  })

  it('filters out __call sessions from discovery', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'my-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
      { name: 'my-agent__call', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const result = await listLocalSessions()

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0].name).toBe('my-agent')
  })

  it('lists a remote agent with a fresh heartbeat as a session with a terminal, not standalone', async () => {
    const deployment = { type: 'cloud', cloud: { provider: 'remote', apiUrl: 'http://10.77.0.5:23000' } }
    mockAgentRegistry.loadAgents.mockReturnValue([
      { id: 'far-id', name: 'far', sessions: [], deployment },
      { id: 'gone-id', name: 'gone', sessions: [], deployment },
      { id: 'beat-id', name: 'beat', sessions: [] },
      { id: 'boxed-id', name: 'boxed', sessions: [], deployment: { type: 'cloud', cloud: { provider: 'local-container' } } },
    ])
    for (const id of ['far-id', 'beat-id', 'boxed-id']) mockSharedState.agentActivity.set(id, Date.now() - 5000)

    const { sessions } = await listLocalSessions()
    const byName = (n: string) => sessions.find(s => s.name === n)

    expect(byName('far')).toMatchObject({ id: 'far', agentId: 'far-id', windows: 1 })
    expect(byName('far')!.standalone).toBeUndefined()
    expect(byName('gone')).toBeUndefined()            // no heartbeat: not reachable, not listed
    expect(byName('beat')).toMatchObject({ standalone: true, windows: 0 })  // unchanged
    expect(byName('boxed')).toBeUndefined()           // a container agent is listed by docker, unchanged
  })

  it('returns empty when only __call sessions exist', async () => {
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'orphan__call', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const result = await listLocalSessions()

    expect(result.sessions).toHaveLength(0)
  })
})

// ============================================================================
// createSession
// ============================================================================

describe('createSession', () => {
  describe('on another host', () => {
    const self = { id: 'test-host', name: 'Test Host', url: 'http://localhost:23000' }
    const far = { id: 'far', name: 'Far Away', url: 'http://far:23000' }
    const fetchMock = vi.fn()
    const answer = (status: number, body: unknown) => fetchMock.mockImplementation(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
    beforeEach(() => {
      vi.stubGlobal('fetch', fetchMock)
      fetchMock.mockReset()
      mockRuntime.createSession.mockClear()
      mockHostsConfig.getHosts.mockReturnValue([self, far])
      mockHostsConfig.isSelf.mockImplementation((id: string) => id === 'test-host' || id === 'local')
      mockHostsConfig.getHostById.mockImplementation((id: string) => [self, far].find(h => h.id === id.toLowerCase()))
      mockHostsConfig.findHostByAnyIdentifier.mockImplementation((id: string) => (id === '10.0.0.9' ? far : undefined))
    })
    afterEach(() => {
      vi.unstubAllGlobals()
      mockHostsConfig.getHosts.mockReturnValue([self])
      mockHostsConfig.isSelf.mockReset().mockReturnValue(true)
      mockHostsConfig.getHostById.mockReset().mockReturnValue(null)
      mockHostsConfig.findHostByAnyIdentifier.mockReset()
    })

    it('refuses an unknown host instead of creating the agent here', async () => {
      const result = await createSession({ name: 'my-agent', hostId: 'nowhere' })
      expect(result).toMatchObject({ status: 400, data: { error: 'invalid_field', field: 'hostId' } })
      expect(mockRuntime.createSession).not.toHaveBeenCalled()
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it.each(['far', 'FAR', 'far away', '10.0.0.9'])('knows the host as %s', async (hostId) => {
      answer(200, { success: true, name: 'my-agent' })
      expect((await createSession({ name: 'my-agent', hostId })).status).toBe(200)
      expect(fetchMock.mock.calls[0][0]).toBe('http://far:23000/api/sessions/create')
    })

    it.each(['local', 'test-host', ''])('knows this host as "%s"', async (hostId) => {
      mockRuntime.sessionExists.mockResolvedValue(false)
      mockAgentRegistry.getAgentByName.mockReturnValue(null)
      mockAgentRegistry.createAgent.mockReturnValue({ id: 'new-agent-id', name: 'my-agent' })
      expect((await createSession({ name: 'my-agent', hostId })).status).toBe(200)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(mockRuntime.createSession).toHaveBeenCalled()
    })

    it.each([400, 403, 409])('passes its %i through', async (status) => {
      const body = { error: 'invalid_field', message: 'because' }
      answer(status, body)
      expect(await createSession({ name: 'my-agent', hostId: 'far' })).toEqual({ data: body, status })
    })

    it.each([[401, { error: 'unauthorized' }], [500, { error: 'x' }], [404, '<html>']])('a %i that is not about the request is still a 500', async (status, body) => {
      answer(status, body)
      expect((await createSession({ name: 'my-agent', hostId: 'far' })).status).toBe(500)
    })
  })

  it('creates a local session successfully', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'new-agent-id', name: 'my-agent' })

    const result = await createSession({ name: 'my-agent' })

    expect(result.status).toBe(200)
    expect((result.data as any)?.success).toBe(true)
    expect((result.data as any)?.name).toBe('my-agent')
    expect(mockRuntime.createSession).toHaveBeenCalled()
  })

  it('saves the model access chosen in the wizard on the new Claude Code agent (#65)', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockClear().mockReturnValue({ id: 'new-agent-id', name: 'ops-1' })
    const result = await createSession({ name: 'ops-1', credential: { kind: 'oauth-token', secret: 'ACME_MAX_TOKEN' } })
    expect(result.status).toBe(200)
    expect(mockAgentRegistry.createAgent.mock.calls[0][0].credential).toEqual({ kind: 'oauth-token', secret: 'ACME_MAX_TOKEN' })
  })

  it('drops model access for a tool that is not Claude Code, and refuses a key value', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockClear().mockReturnValue({ id: 'new-agent-id', name: 'cx-1' })
    await createSession({ name: 'cx-1', program: 'codex', credential: { kind: 'api-key', secret: 'ACME_API_KEY' } })
    expect(mockAgentRegistry.createAgent.mock.calls[0][0].credential).toBeUndefined()
    mockAgentRegistry.createAgent.mockClear()
    const bad = await createSession({ name: 'ops-2', credential: { kind: 'api-key', secret: 'sk-ant-abc' } })
    expect(bad.status).toBe(400)
    expect(mockAgentRegistry.createAgent).not.toHaveBeenCalled()
  })

  it('returns 400 when name is missing', async () => {
    const result = await createSession({ name: '' })

    expect(result.status).toBe(400)
    expect((result.data as ServiceError).message).toMatch(/name/i)
  })

  it('returns 400 when name contains invalid characters', async () => {
    const result = await createSession({ name: 'my agent!!' })

    expect(result.status).toBe(400)
    expect((result.data as ServiceError).message).toMatch(/letters.*numbers.*dashes.*underscores/i)
  })

  it('returns 409 when session already exists', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)

    const result = await createSession({ name: 'existing' })

    expect(result.status).toBe(409)
    expect((result.data as ServiceError).message).toMatch(/already exists/i)
  })

  it('returns 409 for a folder another agent owns, before any tmux session starts (#758)', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.folderOwner.mockReturnValueOnce({ id: 'o', name: 'owner' })
    mockRuntime.createSession.mockClear()

    const result = await createSession({ name: 'second', workingDirectory: '/repo' })

    expect(result.status).toBe(409)
    expect((result.data as ServiceError).message).toMatch(/belongs to agent "owner"/)
    expect(mockRuntime.createSession).not.toHaveBeenCalled()
  })

  it('normalizes name to lowercase', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'id', name: 'myagent' })

    await createSession({ name: 'MyAgent' })

    expect(mockRuntime.createSession).toHaveBeenCalledWith('myagent', expect.any(String))
  })

  it('uses provided working directory', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'id', name: 'agent' })

    await createSession({ name: 'agent', workingDirectory: '/custom/path' })

    expect(mockRuntime.createSession).toHaveBeenCalledWith('agent', '/custom/path')
  })

  it('with no folder, the agent gets its own ~/agents/<name>, not the server cwd', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'id', name: 'agent' })

    const r = await createSession({ name: 'agent' })

    expect(mockRuntime.createSession).toHaveBeenCalledWith('agent', '/home/u/agents/agent')
    expect((r.data as any).workingDirectory).toBe('/home/u/agents/agent')
  })

  it('refuses an unusable folder before creating anything', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockRuntime.createSession.mockClear()

    const r = await createSession({ name: 'agent', workingDirectory: '/missing' })

    expect(r.status).toBe(400)
    expect(mockRuntime.createSession).not.toHaveBeenCalled()
  })

  it('registers a new agent when not found in registry', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'new-id', name: 'agent' })

    await createSession({ name: 'agent' })

    expect(mockAgentRegistry.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'agent' })
    )
  })

  it('skips registration when agent exists in registry', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue({ id: 'existing-id', name: 'agent' })

    await createSession({ name: 'agent' })

    expect(mockAgentRegistry.createAgent).not.toHaveBeenCalled()
  })

  it('persists session metadata', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'id', name: 'agent' })

    await createSession({ name: 'agent' })

    expect(mockSessionPersistence.persistSession).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'agent' })
    )
  })

  it('initializes AMP for the session', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'id', name: 'agent' })

    await createSession({ name: 'agent' })

    expect(mockAmpInboxWriter.initAgentAMPHome).toHaveBeenCalled()
  })

  it('accepts valid session names with hyphens and underscores', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)
    mockAgentRegistry.getAgentByName.mockReturnValue(null)
    mockAgentRegistry.createAgent.mockReturnValue({ id: 'id', name: 'my-test_agent' })

    const result = await createSession({ name: 'my-test_agent' })

    expect(result.status).toBe(200)
  })
})

// ============================================================================
// deleteSession
// ============================================================================

describe('deleteSession', () => {
  it('deletes a local tmux session', async () => {
    mockAgentRegistry.getAgentBySession.mockReturnValue(null)
    mockRuntime.sessionExists.mockResolvedValue(true)

    const result = await deleteSession('my-agent')

    expect(result.status).toBe(200)
    expect((result.data as any)?.success).toBe(true)
    expect(mockRuntime.killSession).toHaveBeenCalledWith('my-agent')
  })

  it('returns 404 when session does not exist', async () => {
    mockAgentRegistry.getAgentBySession.mockReturnValue(null)
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await deleteSession('nonexistent')

    expect(result.status).toBe(404)
  })

  it('handles cloud agent deletion without tmux kill', async () => {
    mockAgentRegistry.getAgentBySession.mockReturnValue({
      id: 'cloud-1',
      deployment: { type: 'cloud' },
    })

    const result = await deleteSession('cloud-agent')

    expect(result.status).toBe(200)
    expect((result.data as any)?.type).toBe('cloud')
    expect(mockRuntime.killSession).not.toHaveBeenCalled()
    expect(mockAgentRegistry.deleteAgentBySession).toHaveBeenCalledWith('cloud-agent', true)
  })

  it('removes persisted session and agent registry entry', async () => {
    mockAgentRegistry.getAgentBySession.mockReturnValue(null)
    mockRuntime.sessionExists.mockResolvedValue(true)

    await deleteSession('my-agent')

    expect(mockSessionPersistence.unpersistSession).toHaveBeenCalledWith('my-agent')
    expect(mockAgentRegistry.deleteAgentBySession).toHaveBeenCalledWith('my-agent', true)
  })
})

// ============================================================================
// renameSession
// ============================================================================

describe('renameSession', () => {
  it('renames a local tmux session', async () => {
    mockRuntime.sessionExists
      .mockResolvedValueOnce(true)   // old exists
      .mockResolvedValueOnce(false)  // new doesn't exist
    mockFs.default.existsSync.mockReturnValue(false) // not a cloud agent

    const result = await renameSession('old-name', 'new-name')

    expect(result.status).toBe(200)
    expect((result.data as any)?.oldName).toBe('old-name')
    expect((result.data as any)?.newName).toBe('new-name')
    expect(mockRuntime.renameSession).toHaveBeenCalledWith('old-name', 'new-name')
  })

  it('returns 400 when new name is missing', async () => {
    const result = await renameSession('old', '')

    expect(result.status).toBe(400)
  })

  it('returns 400 when new name has invalid characters', async () => {
    const result = await renameSession('old', 'new name!!')

    expect(result.status).toBe(400)
    expect((result.data as ServiceError).message).toMatch(/letters.*numbers.*dashes.*underscores/i)
  })

  it('returns 404 when old session not found', async () => {
    mockFs.default.existsSync.mockReturnValue(false) // not cloud agent
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await renameSession('nonexistent', 'new-name')

    expect(result.status).toBe(404)
  })

  it('returns 409 when new name already exists', async () => {
    mockFs.default.existsSync.mockReturnValue(false) // not cloud agent
    mockRuntime.sessionExists
      .mockResolvedValueOnce(true)  // old exists
      .mockResolvedValueOnce(true)  // new exists too

    const result = await renameSession('old-name', 'existing-name')

    expect(result.status).toBe(409)
  })

  it('updates agent registry after rename', async () => {
    mockFs.default.existsSync.mockReturnValue(false) // not cloud agent
    mockRuntime.sessionExists
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    await renameSession('old-name', 'new-name')

    expect(mockAgentRegistry.renameAgentSession).toHaveBeenCalledWith('old-name', 'new-name')
  })
})

// ============================================================================
// sendCommand
// ============================================================================

describe('sendCommand', () => {
  it('sends command to idle session', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)
    // No activity = idle

    const result = await sendCommand('my-agent', 'ls -la')

    expect(result.status).toBe(200)
    expect((result.data as any)?.success).toBe(true)
    expect((result.data as any)?.commandSent).toBe('ls -la')
    expect(mockRuntime.sendKeys).toHaveBeenCalledWith('my-agent', 'ls -la', { literal: true, enter: true })
  })

  it('cancels copy mode before sending command', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)

    await sendCommand('my-agent', 'test')

    expect(mockRuntime.cancelCopyMode).toHaveBeenCalledWith('my-agent')
  })

  it('returns 400 when command is missing', async () => {
    const result = await sendCommand('my-agent', '')

    expect(result.status).toBe(400)
    expect((result.data as ServiceError).message).toMatch(/command/i)
  })

  it('returns 404 when session does not exist', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await sendCommand('nonexistent', 'ls')

    expect(result.status).toBe(404)
  })

  it('returns 409 when session is not idle and requireIdle is true', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)
    mockSharedState.sessionActivity.set('busy-agent', Date.now()) // very recent = not idle

    const result = await sendCommand('busy-agent', 'ls')

    expect(result.status).toBe(409)
    expect((result.data as ServiceError).message).toMatch(/not idle/i)
  })

  it('sends command even when busy if requireIdle is false', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)
    mockSharedState.sessionActivity.set('busy-agent', Date.now())

    const result = await sendCommand('busy-agent', 'ls', { requireIdle: false })

    expect(result.status).toBe(200)
    expect((result.data as any)?.success).toBe(true)
  })

  it('respects addNewline option', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)

    await sendCommand('my-agent', 'test', { addNewline: false })

    expect(mockRuntime.sendKeys).toHaveBeenCalledWith('my-agent', 'test', { literal: true, enter: false })
  })

  it('updates activity timestamp after sending command', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)

    await sendCommand('my-agent', 'ls')

    expect(mockSharedState.sessionActivity.get('my-agent')).toBeDefined()
  })
})

// ============================================================================
// checkIdleStatus
// ============================================================================

describe('checkIdleStatus', () => {
  it('returns idle=true when no activity recorded', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)

    const result = await checkIdleStatus('my-agent')

    expect(result.exists).toBe(true)
    expect(result.idle).toBe(true)
    expect(result.lastActivity).toBeNull()
  })

  it('returns idle=false for recently active session', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)
    mockSharedState.sessionActivity.set('my-agent', Date.now())

    const result = await checkIdleStatus('my-agent')

    expect(result.exists).toBe(true)
    expect(result.idle).toBe(false)
    expect(result.lastActivity).toBeDefined()
  })

  it('returns idle=true for session with old activity', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)
    mockSharedState.sessionActivity.set('my-agent', Date.now() - 60000) // 60s ago

    const result = await checkIdleStatus('my-agent')

    expect(result.exists).toBe(true)
    expect(result.idle).toBe(true)
  })

  it('returns exists=false when session not found', async () => {
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await checkIdleStatus('nonexistent')

    expect(result.exists).toBe(false)
    expect(result.idle).toBe(false)
  })

  it('includes idle threshold in response', async () => {
    mockRuntime.sessionExists.mockResolvedValue(true)

    const result = await checkIdleStatus('my-agent')

    expect(result.idleThreshold).toBe(30000) // 30s
  })
})

// ============================================================================
// listRestorableSessions
// ============================================================================

describe('listRestorableSessions', () => {
  it('returns persisted sessions that are not currently active', async () => {
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([
      { id: 'saved-agent', name: 'saved-agent', workingDirectory: '/home' },
      { id: 'active-agent', name: 'active-agent', workingDirectory: '/home' },
    ])
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'active-agent', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const result = await listRestorableSessions()

    expect(result.sessions).toHaveLength(1)
    expect(result.sessions[0].id).toBe('saved-agent')
    expect(result.count).toBe(1)
  })

  it('returns empty when all persisted sessions are active', async () => {
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([
      { id: 'active', name: 'active', workingDirectory: '/home' },
    ])
    mockRuntime.listSessions.mockResolvedValue([
      { name: 'active', workingDirectory: '/home', createdAt: '2025-01-01T00:00:00Z', windows: 1 },
    ])

    const result = await listRestorableSessions()

    expect(result.sessions).toEqual([])
    expect(result.count).toBe(0)
  })

  it('returns all persisted sessions when none are active', async () => {
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([
      { id: 's1', name: 's1', workingDirectory: '/home' },
      { id: 's2', name: 's2', workingDirectory: '/home' },
    ])
    mockRuntime.listSessions.mockResolvedValue([])

    const result = await listRestorableSessions()

    expect(result.sessions).toHaveLength(2)
    expect(result.count).toBe(2)
  })
})

// ============================================================================
// restoreSessions
// ============================================================================

describe('restoreSessions', () => {
  // Restore re-wakes the agent (program and all) instead of opening a bare
  // tmux session — a session with nothing running inside looks healthy in the
  // API while doing nothing, which is worse than staying offline.
  const persisted = (over: Record<string, unknown> = {}) => ({
    id: 's1', name: 's1', workingDirectory: '/home/s1',
    agentId: 'uuid-1', program: 'claude', sessionIndex: 0, ...over,
  })

  it('restores a running session by waking its agent', async () => {
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([persisted()])
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await restoreSessions({ sessionId: 's1' })

    expect(result.status).toBe(200)
    expect((result.data as any)?.results[0]).toEqual({ sessionId: 's1', status: 'restored' })
    expect((result.data as any)?.summary.restored).toBe(1)
  })

  it('restores all persisted sessions when all=true', async () => {
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([
      persisted({ id: 's1', agentId: 'uuid-1' }),
      persisted({ id: 's2', agentId: 'uuid-2' }),
    ])
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await restoreSessions({ all: true })

    expect((result.data as any)?.summary.restored).toBe(2)
    expect((result.data as any)?.summary.total).toBe(2)
  })

  it('skips sessions that are already running', async () => {
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([persisted()])
    mockRuntime.sessionExists.mockResolvedValue(true)

    const result = await restoreSessions({ sessionId: 's1' })

    expect((result.data as any)?.results[0].status).toBe('already_exists')
    expect(mockRuntime.createSession).not.toHaveBeenCalled()
  })

  it('drops a record whose agent no longer exists instead of orphaning a session', async () => {
    // How a 73-entry file accumulated against 8 real sessions: records for
    // deleted agents were never cleaned up. Restoring one would create a
    // session belonging to nothing.
    mockAgentRegistry.getAgent.mockReturnValueOnce(null)
    mockSessionPersistence.loadPersistedSessions.mockReturnValue([persisted({ agentId: 'gone' })])
    mockRuntime.sessionExists.mockResolvedValue(false)

    const result = await restoreSessions({ sessionId: 's1' })

    expect((result.data as any)?.results[0].status).toBe('failed')
    expect(mockSessionPersistence.unpersistSession).toHaveBeenCalledWith('s1')
    expect(mockRuntime.createSession).not.toHaveBeenCalled()
  })
})

// ============================================================================
// deletePersistedSession
// ============================================================================

describe('deletePersistedSession', () => {
  it('deletes a persisted session successfully', () => {
    mockSessionPersistence.unpersistSession.mockReturnValue(true)

    const result = deletePersistedSession('s1')

    expect(result.status).toBe(200)
    expect((result.data as any)?.success).toBe(true)
  })

  it('returns 400 when session ID is missing', () => {
    const result = deletePersistedSession('')

    expect(result.status).toBe(400)
  })

  it('returns 500 when unpersist fails', () => {
    mockSessionPersistence.unpersistSession.mockReturnValue(false)

    const result = deletePersistedSession('s1')

    expect(result.status).toBe(500)
  })
})

// ============================================================================
// getActivity
// ============================================================================

describe('getActivity', () => {
  it('returns activity for sessions with timestamps', async () => {
    mockSharedState.sessionActivity.set('agent-1', Date.now())
    mockAgentRegistry.loadAgents.mockReturnValue([])

    const result = await getActivity()

    expect(result['agent-1']).toBeDefined()
    expect(result['agent-1'].lastActivity).toBeDefined()
  })

  it('an agent stopped after repeated crashes, or stuck at startup, needs you with the reason', async () => {
    const { noteStartup, resetStartupWatch, checkStartups } = await import('@/lib/startup-watch')
    resetStartupWatch()
    mockSharedState.sessionActivity.set('acme-ops', Date.now() - 60_000)
    mockAgentRegistry.loadAgents.mockReturnValue([
      { id: 'a1', name: 'acme-ops', crashFailedAt: '2026-11-20T12:00:00Z' },
      { id: 'a2', name: 'acme-new' },
    ])
    noteStartup('a2', 'acme-new', undefined, 0)
    await checkStartups({ report: () => null, sessionExists: async () => true, capture: async () => 'Select login method:\n ❯ 1. Claude account', now: () => 10 * 60_000 })
    const result = await getActivity()
    expect(result['acme-ops']).toMatchObject({ status: 'waiting' })
    expect(result['acme-ops'].blocked).toContain('stopped after repeated crashes')
    expect(result['acme-ops'].hookStatus).toBeUndefined()
    expect(result['acme-new']).toMatchObject({ status: 'waiting', blocked: 'startup blocked: Select login method:' })
    resetStartupWatch()
  })

  it('returns empty when no activity', async () => {
    mockAgentRegistry.loadAgents.mockReturnValue([])

    const result = await getActivity()

    expect(Object.keys(result)).toHaveLength(0)
  })

  it('detects idle status for old activity', async () => {
    mockSharedState.sessionActivity.set('agent-1', Date.now() - 10000) // 10s ago
    mockAgentRegistry.loadAgents.mockReturnValue([])

    const result = await getActivity()

    expect(result['agent-1'].status).toBe('idle')
  })

  it('detects active status for recent activity', async () => {
    mockSharedState.sessionActivity.set('agent-1', Date.now()) // just now
    mockAgentRegistry.loadAgents.mockReturnValue([])

    const result = await getActivity()

    expect(result['agent-1'].status).toBe('active')
  })
})
