/**
 * A fake host API v1 for a module's own tests (docs/SPEC-MODULES.md section 9). Same shape as lib/module-host.mjs
 * (tests/module-host.test.ts checks it); everything lives in memory and can be set through `opts`.
 *
 *   import { fakeHost } from 'ai-maestro/module-kit/fake-host.mjs'
 *   const host = fakeHost({ name: 'acme-notes', agents: [{ id: 'a1', name: 'dev' }], secrets: { ACME_KEY: 'k' } })
 *   const parts = await createParts(host)
 *   host.logged  // every host.log line, as [level, ...args]
 *   host.said    // every chat line and speech request
 */
import fs from 'fs'
import os from 'os'
import path from 'path'

export const HOST_API = 1

export function fakeHost(opts = {}) {
  const name = opts.name || 'test-module'
  const agents = [...(opts.agents || [])]
  const hosts = opts.hosts || [{ id: 'self', name: 'self', url: 'http://localhost:23000' }]
  const selfId = opts.selfId || hosts[0].id
  const secrets = opts.secrets || {}
  const modules = opts.modules || {}
  const capabilities = opts.capabilities || {}
  const feeds = opts.feeds || {}
  const canvas = opts.canvas || {} // agentId -> { file: content }
  const logged = []
  const said = []
  let dir = null
  const host = {
    apiVersion: HOST_API,
    name,
    dataDir: () => { dir ??= fs.mkdtempSync(path.join(os.tmpdir(), `${name}-data-`)); return dir },
    appDir: opts.appDir || process.cwd(),
    log: { info: (...a) => logged.push(['info', ...a]), warn: (...a) => logged.push(['warn', ...a]), error: (...a) => logged.push(['error', ...a]) },
    hosts: {
      selfId: () => selfId,
      self: () => hosts.find(h => h.id === selfId),
      isSelf: (id) => id === selfId,
      get: (id) => hosts.find(h => h.id === id),
      list: () => hosts,
    },
    agents: {
      get: (id) => agents.find(a => a.id === id) || null,
      getByName: (n) => agents.find(a => a.name === n) || null,
      list: () => agents,
      create: (req) => { const a = { id: `agent-${agents.length + 1}`, ...req }; agents.push(a); return a },
      findInMesh: (match) => { const a = (opts.peerAgents || []).find(match); return a ? { hostId: a.hostId, agent: a } : null },
      ofPeers: async () => opts.peerAgents || [],
      cerebellumOf: (a) => a?.type === 'jarvis' ? (a.brain?.cerebellum || false) : false,
      defaultDirectory: async (n) => path.join(os.tmpdir(), 'agents', n),
      registerHolds: async (holds) => { host.holds = holds },
      runWakeChain: async () => ({ status: 'sent' }),
      avatarLoopPath: async () => null,
      setMcpServers: async (agentId, servers) => {
        const a = agents.find(x => x.id === agentId)
        if (!a) throw new Error(`no agent ${agentId}`)
        const undeclared = servers.map(s => s?.auth?.bearerSecret).find(n => n !== undefined && !(n in secrets))
        if (undeclared !== undefined) throw new Error(`${name} did not declare the secret ${undeclared} in aimaestro-module.json`)
        const owner = `module:${name}`
        a.mcp = { servers: [...(a.mcp?.servers || []).filter(s => s.owner !== owner), ...servers.map(s => ({ ...s, owner }))] }
        return a.mcp.servers.filter(s => s.owner === owner)
      },
      getMcpServers: async (agentId) => { const a = agents.find(x => x.id === agentId); return a ? (a.mcp?.servers || []).filter(s => s.owner === `module:${name}`) : null },
    },
    chat: { append: (agentId, entry) => { said.push({ chat: agentId, ...entry }); return entry } },
    speaking: { handle: (agent, event) => { said.push({ speaking: agent?.id, ...event }); return !!opts.speakingTakes } },
    voice: {
      speakWith: async function* (text) { said.push({ speak: text }) },
      hearingLanguage: (voice) => voice?.hearingLanguage || 'en',
    },
    canvas: {
      list: async (agentId) => ({ data: { files: Object.keys(canvas[agentId] || {}).map(p => ({ path: p })) }, status: 200 }),
      get: async (agentId, file) => canvas[agentId]?.[file] !== undefined ? { data: { content: canvas[agentId][file] }, status: 200 } : { data: { error: 'not found' }, status: 404 },
    },
    memory: { recall: async () => ({ data: { memories: opts.memories || [] }, status: 200 }) },
    // The names in opts.secrets are the declared ones (a declared name not stored yet: give it null)
    secrets: {
      get: async (k) => secrets[k] ?? null,
      set: async (k, v) => {
        if (!(k in secrets)) throw new Error(`${name} did not declare the secret ${k} in aimaestro-module.json`)
        if (typeof v !== 'string' || v.length < 6) throw new Error('a secret must be at least 6 characters')
        secrets[k] = v
      },
    },
    capabilities: { canRun: async (c) => capabilities[c] || { can: true, why: 'fake host' } },
    mesh: { feed: async (f) => ({ data: { self: feeds[f] ?? null, peers: [], unreachable: [], absent: [] }, status: 200 }) },
    modules: { get: (other) => modules[other] ?? null },
    ui: { faceScript: async () => Buffer.from(opts.faceScript ?? 'window.AIMaestroFace={mountFace(){return{unmount(){}}}}') },
    logged,
    said,
  }
  // logged and said are for the test, not part of the host API's shape
  Object.defineProperty(host, 'logged', { enumerable: false })
  Object.defineProperty(host, 'said', { enumerable: false })
  return host
}
