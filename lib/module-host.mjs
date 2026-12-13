/**
 * The host API (docs/SPEC-MODULES.md section 6): the one object a module gets, as `createParts(host)`. A module uses
 * only this, never AI Maestro's files, so the core can change behind it. Version 1 holds what our modules use today.
 *
 * Rules: an added function keeps HOST_API; a removed or changed one bumps it, and the core then serves the old one for
 * a release. tests/module-host.test.ts holds the shape. module-kit/fake-host.mjs is the same shape, for modules' tests.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { buildJarvisDeps } from './jarvis-deps.mjs'

export const HOST_API = 1
const APP_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')


/**
 * The host object for one module. `ctx` comes from server.mjs: getAgent, resolveJsonlPath, terminalSessions (the
 * services an agent type's parts need), and `modules` (name -> services of the modules already created).
 */
export async function buildHostApi(record, ctx) {
  // Loaded once, so the lookups a module makes in a hot path are plain calls
  const [registry, hostsConfig, { findInMesh }, { cerebellumOf }, speech] = await Promise.all([
    import('./agent-registry.ts'), import('./hosts-config-server.mjs'), import('./owning-host.ts'), import('./agent-brain.mjs'), import('./speech.mjs')])
  const { name, manifest } = record
  const declared = new Set([...(manifest.requires?.secrets || []), ...(manifest.optional?.secrets || [])])
  const tag = `[${name}]`
  const agentParts = ctx.getAgent ? buildJarvisDeps({ getAgent: ctx.getAgent, resolveJsonlPath: ctx.resolveJsonlPath, terminalSessions: ctx.terminalSessions }) : null
  const dataDir = path.join(ctx.modulesDir || path.join(os.homedir(), '.aimaestro', 'modules'), name, 'data')

  return {
    apiVersion: HOST_API,
    name,
    /** The module's own folder for what it keeps; made on first use */
    dataDir: () => { fs.mkdirSync(dataDir, { recursive: true }); return dataDir },
    /** AI Maestro's checkout (read only). Prefer host.ui: a module that builds AI Maestro's files breaks when they move */
    appDir: APP_DIR,
    log: {
      info: (...a) => console.log(tag, ...a),
      warn: (...a) => console.warn(tag, ...a),
      error: (...a) => console.error(tag, ...a),
    },
    hosts: {
      selfId: () => hostsConfig.getSelfHostId(),
      self: () => hostsConfig.getSelfHost(),
      isSelf: (id) => hostsConfig.isSelf(id),
      get: (id) => hostsConfig.getHostById(id),
      list: () => hostsConfig.getHosts(),
    },
    agents: {
      get: (id) => registry.getAgent(id),
      getByName: (n) => registry.getAgentByName(n),
      list: () => registry.loadAgents(),
      create: (req) => registry.createAgent(req),
      /** An agent of any host on the mesh: { hostId, agent } or null */
      findInMesh: (match) => findInMesh(match),
      /** Agents of connected peers, each with its hostId */
      ofPeers: async () => {
        const { peerAgents } = await import('../services/shared-state.ts')
        return [...peerAgents].filter(([, c]) => c.connected).flatMap(([hostId, c]) => Object.values(c.items).map(a => ({ ...a, hostId })))
      },
      cerebellumOf: (agent) => cerebellumOf(agent),
      defaultDirectory: async (agentName) => (await import('./working-directory.ts')).defaultAgentDirectory(agentName),
      /** Hold an agent's other work (a meeting); the shared wake path asks these */
      registerHolds: async (holds) => (await import('./agent-holds.ts')).registerAgentHolds(holds),
      runWakeChain: async (...a) => (await import('./wake-chain.ts')).runWakeChain(...a),
      avatarLoopPath: async (agentId, state) => (await import('./avatar-loops.ts')).avatarLoopPath(agentId, state),
      /** The agent's own MCP servers: this module replaces only its own entries (owner module:<name>). Throws the reason */
      setMcpServers: async (agentId, servers) => {
        // A module sends only vault entries it declared, the same rule as secrets.get
        const undeclared = (Array.isArray(servers) ? servers : []).map(s => s?.auth?.bearerSecret).find(n => n !== undefined && !declared.has(n))
        if (undeclared !== undefined) throw new Error(`${name} did not declare the secret ${undeclared} in aimaestro-module.json`)
        const r = (await import('../services/agent-mcp-service.ts')).setAgentMcp(agentId, { servers }, `module:${name}`)
        if (r.status !== 200) throw new Error(r.data?.message || `could not set the MCP servers of ${agentId}`)
        return r.data.servers.filter(s => s.owner === `module:${name}`)
      },
      /** This module's MCP servers on the agent ([] when none), or null when the agent is not here */
      getMcpServers: async (agentId) => {
        const r = (await import('../services/agent-mcp-service.ts')).getAgentMcp(agentId)
        return r.status === 200 ? r.data.servers.filter(s => s.owner === `module:${name}`) : null
      },
    },
    /** A line in an agent's chat (its speaking log), live to anyone with the chat open */
    chat: { append: (agentId, entry) => agentParts ? agentParts.log(agentId, entry) : undefined },
    /** The fast side of agents (the module that provides agent-type parts); false when none takes it */
    speaking: { handle: (agent, event) => !!globalThis._speakingSides?.handle(agent, event) },
    voice: {
      /** WAV file paths, one per sentence part, in the agent's voice */
      speakWith: (text, voice) => speech.speakWith(text, voice),
      hearingLanguage: (voice) => speech.hearingLanguage(voice),
    },
    canvas: {
      list: async (agentId) => (await import('../services/agents-canvas-service.ts')).listCanvasFiles(agentId),
      get: async (agentId, file) => (await import('../services/agents-canvas-service.ts')).getCanvasFile(agentId, file),
    },
    memory: { recall: async (agentId, opts) => (await import('../services/agents-memory-service.ts')).recallMemories(agentId, opts) },
    /** Vault values, only for names the manifest declared */
    secrets: {
      get: async (secretName) => {
        if (!declared.has(secretName)) throw new Error(`${name} did not declare the secret ${secretName} in aimaestro-module.json`)
        return (await import('./secret-vault.mjs')).getSecret(secretName)
      },
      /**
       * Store a vault value under a name the manifest declared (an MCP gateway token for a local agent, say). Returns
       * nothing: the value is never logged or given back. Storing grants nothing to an agent: sending it to one is
       * agents.setMcpServers, which runs the secret.grant check.
       */
      set: async (secretName, value) => {
        if (!declared.has(secretName)) throw new Error(`${name} did not declare the secret ${secretName} in aimaestro-module.json`)
        await (await import('./secret-vault.mjs')).setSecret(secretName, value)
        console.log(tag, `stored the secret ${secretName}`)
      },
    },
    capabilities: { canRun: async (cap) => (await import('./host-capabilities.ts')).canRun(cap) },
    mesh: { feed: async (feed) => (await import('../services/mesh-feeds-service.ts')).meshFeedView(feed) },
    /** Another module's services, or null when it is not loaded here */
    modules: { get: (other) => ctx.modules?.get(other)?.services ?? null },
    /** Pieces of AI Maestro's own UI for pages a module serves */
    ui: {
      /** The live agent face as one browser script: window.AIMaestroFace.mountFace(el, { src, readLevel, activity, alt }) */
      faceScript: async () => (await import('./face-script.mjs')).faceScript(),
    },
    /** For a module that provides agent-type parts: the services those parts need (devices, voice, the agent's env) */
    ...(manifest.provides?.agentTypeParts?.length ? { agentParts } : {}),
  }
}
