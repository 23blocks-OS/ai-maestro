/**
 * The host API v1 (lib/module-host.mjs): its shape is the contract with every module. A change to these keys goes
 * with a HOST_API bump (docs/SPEC-MODULES.md section 6). module-kit/fake-host.mjs must keep the same shape.
 */
import { describe, it, expect } from 'vitest'
import { buildHostApi, HOST_API } from '@/lib/module-host.mjs'
import { fakeHost } from '@/module-kit/fake-host.mjs'

const shape = (o: any): any => Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? shape(v) : typeof v]))
const record = (provides = {}) => ({ name: 'acme', manifest: { module: 1, name: 'acme', version: '1.0.0', entry: 'index.mjs', requires: { hostApi: 1, secrets: ['ACME_KEY'] }, provides } })

describe('host API v1', () => {
  it('has the documented groups, and agent-type parts only for a module that provides them', async () => {
    const host = await buildHostApi(record(), { modules: new Map() })
    expect(HOST_API).toBe(1)
    expect(Object.keys(host).sort()).toEqual(['agents', 'apiVersion', 'appDir', 'canvas', 'capabilities', 'chat', 'dataDir', 'hosts', 'log', 'memory', 'mesh', 'modules', 'name', 'secrets', 'speaking', 'ui', 'voice'])
    const parts = await buildHostApi(record({ agentTypeParts: ['jarvis'] }), { modules: new Map(), getAgent: () => null, resolveJsonlPath: () => null, terminalSessions: new Map() })
    expect(typeof parts.agentParts.say).toBe('function')
  })

  it('gives a secret only when the manifest declared it, and another module\'s services by name', async () => {
    const host = await buildHostApi(record(), { modules: new Map([['brain', { services: { search: () => 1 } }]]) })
    await expect(host.secrets.get('OTHER_KEY')).rejects.toThrow(/did not declare the secret OTHER_KEY/)
    // ...and sends only a declared vault entry as an MCP server's token
    await expect(host.agents.setMcpServers('a1', [{ name: 'apps', url: 'https://g.example/', auth: { bearerSecret: 'OTHER_KEY' } }])).rejects.toThrow(/did not declare the secret OTHER_KEY/)
    const fake = fakeHost({ name: 'acme', agents: [{ id: 'a1', name: 'dev' }], secrets: { ACME_KEY: 'k' } })
    await expect(fake.agents.setMcpServers('a1', [{ name: 'apps', url: 'https://g.example/', auth: { bearerSecret: 'OTHER_KEY' } }])).rejects.toThrow(/did not declare/)
    expect(await fake.agents.setMcpServers('a1', [{ name: 'apps', url: 'https://g.example/', auth: { bearerSecret: 'ACME_KEY' } }])).toHaveLength(1)
    // ...and stores a value only under a declared name, giving nothing back
    await expect(host.secrets.set('OTHER_KEY', 'value-123456')).rejects.toThrow(/did not declare the secret OTHER_KEY/)
    await expect(fake.secrets.set('OTHER_KEY', 'value-123456')).rejects.toThrow(/did not declare/)
    expect(await fake.secrets.set('ACME_KEY', 'value-123456')).toBeUndefined()
    expect(await fake.secrets.get('ACME_KEY')).toBe('value-123456')
    expect(host.modules.get('brain').search()).toBe(1)
    expect(host.modules.get('missing')).toBeNull()
  })

  it('the fake host for module tests has the same shape', async () => {
    const real = await buildHostApi(record(), { modules: new Map() })
    expect(shape(fakeHost({ name: 'acme' }))).toEqual(shape(real))
  })
})
