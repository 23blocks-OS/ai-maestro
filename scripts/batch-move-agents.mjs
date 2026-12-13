#!/usr/bin/env node
/**
 * Move many agents from this host to other hosts, one at a time, through the normal Transfer (move mode):
 * POST /api/agents/{id}/transfer on the local server. No transfer code of its own.
 *
 *   node scripts/batch-move-agents.mjs plan.txt                  # check the plan, print what would happen
 *   node scripts/batch-move-agents.mjs plan.txt --apply          # move, stop at the first failure
 *
 * Options: --apply, --continue-on-error, --hibernate-first (hibernate a running agent first, else it is skipped),
 * --results FILE (default <plan>.results.jsonl), --api URL (default $AIM_BASE or http://localhost:23000).
 *
 * The plan: one agent per line, "<agent name or id> <target host id>"; blank lines and # comments are ignored.
 * Every result is appended to the results file as a JSON line; a re-run with the same plan skips agents it moved.
 * Usage in docs/FEATURE-EXPORT.md, "Moving many agents".
 */
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { fileURLToPath } from 'node:url'

/** JSON over HTTP. No timeout unless given: a transfer packs and sends up to 2 GB, longer than fetch's 5 minutes */
export function request(method, url, body, timeoutMs = 0) {
  return new Promise((resolve) => {
    const u = new URL(url)
    const data = body === undefined ? null : JSON.stringify(body)
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { text += c })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(text) } catch { /* not JSON */ }
        resolve({ status: res.statusCode, json, text })
      })
    })
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error(`no answer in ${timeoutMs / 1000}s`)))
    req.on('error', (e) => resolve({ status: 0, json: null, text: e.message }))
    if (data) req.write(data)
    req.end()
  })
}

const errorOf = (r) => r.json?.error || r.json?.message || r.text || `HTTP ${r.status}`

export function parsePlan(text) {
  const entries = []
  const errors = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/#.*/, '').trim()
    if (!line) return
    const parts = line.split(/\s+/)
    if (parts.length !== 2) errors.push(`line ${i + 1}: expected "<agent> <target host id>", got "${raw.trim()}"`)
    else entries.push({ line: i + 1, agent: parts[0], target: parts[1] })
  })
  return { entries, errors }
}

/** Agents a previous run moved: their plan name, id and name */
export function readMoved(resultsFile) {
  const moved = new Set()
  if (!fs.existsSync(resultsFile)) return moved
  for (const line of fs.readFileSync(resultsFile, 'utf8').split('\n')) {
    let r
    try { r = JSON.parse(line) } catch { continue }
    if (r?.status === 'moved') for (const k of [r.agent, r.agentId, r.name]) if (k) moved.add(k.toLowerCase())
  }
  return moved
}

const nameOf = (a) => a.name || a.alias || ''
const runningSessions = (a) => (a.sessions || []).filter(s => s.status === 'online').map(s => s.index ?? 0)

/**
 * Check the whole plan against this host's agents and hosts and each target's agents.
 * Each entry gets an action: done (moved earlier), move, hibernate (then move), skip (running), or errors.
 */
export async function checkPlan(entries, { api, moved, hibernateFirst }) {
  const errors = []
  const agentsRes = await request('GET', `${api}/api/agents`, undefined, 30000)
  const hostsRes = await request('GET', `${api}/api/hosts`, undefined, 30000)
  if (!Array.isArray(agentsRes.json?.agents)) return { errors: [`cannot list agents at ${api}: ${errorOf(agentsRes)}`] }
  if (!Array.isArray(hostsRes.json?.hosts)) return { errors: [`cannot list hosts at ${api}: ${errorOf(hostsRes)}`] }
  const agents = agentsRes.json.agents.filter(a => !a.deletedAt)
  const hosts = hostsRes.json.hosts

  const targetNames = new Map() // host id -> Set of lowercase names, or an error string
  const namesAt = async (host) => {
    if (!targetNames.has(host.id)) {
      const r = await request('GET', `${host.url.replace(/\/+$/, '')}/api/agents`, undefined, 30000)
      targetNames.set(host.id, Array.isArray(r.json?.agents)
        ? new Set(r.json.agents.map(a => nameOf(a).toLowerCase()))
        : `target host "${host.id}" is not reachable at ${host.url}: ${errorOf(r)}`)
    }
    return targetNames.get(host.id)
  }

  const seen = new Set()
  for (const e of entries) {
    const where = `line ${e.line} (${e.agent})`
    const key = e.agent.toLowerCase()
    const agent = agents.find(a => a.id === e.agent) || agents.find(a => nameOf(a).toLowerCase() === key)
    const ids = [key, agent?.id, nameOf(agent || {}).toLowerCase()].filter(Boolean)
    if (ids.some(k => seen.has(k))) { errors.push(`${where}: listed twice`); continue }
    ids.forEach(k => seen.add(k))
    if (ids.some(k => moved.has(k))) { e.action = 'done'; continue }
    if (!agent) { errors.push(`${where}: no such agent on this host`); continue }
    e.agentId = agent.id
    e.name = nameOf(agent)
    if (agent.deployment?.cloud?.provider === 'remote') { errors.push(`${where}: runs in its own machine and cannot be transferred`); continue }
    const host = hosts.find(h => h.id === e.target)
    if (!host) { errors.push(`${where}: "${e.target}" is not a host in hosts.json`); continue }
    if (host.isSelf) { errors.push(`${where}: "${e.target}" is this host`); continue }
    if (!host.url) { errors.push(`${where}: host "${e.target}" has no URL`); continue }
    const names = await namesAt(host)
    if (typeof names === 'string') { errors.push(`${where}: ${names}`); continue }
    if (names.has(e.name.toLowerCase())) { errors.push(`${where}: "${e.target}" already has an agent named "${e.name}"`); continue }
    e.sessions = runningSessions(agent)
    e.action = !e.sessions.length ? 'move' : hibernateFirst ? 'hibernate' : 'skip'
  }
  return { errors }
}

const LABEL = { done: 'skip (moved earlier)', move: 'move', hibernate: 'hibernate, then move', skip: 'skip (running; use --hibernate-first)' }

export async function main(argv, log = console.log) {
  const flag = (f) => argv.includes(f)
  const value = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined)
  const planFile = argv.find((a, i) => !a.startsWith('--') && !['--results', '--api'].includes(argv[i - 1]))
  if (!planFile) { log('usage: batch-move-agents.mjs <plan> [--apply] [--continue-on-error] [--hibernate-first] [--results FILE] [--api URL]'); return 2 }
  const api = (value('--api') || process.env.AIM_BASE || 'http://localhost:23000').replace(/\/+$/, '')
  const resultsFile = value('--results') || `${planFile}.results.jsonl`
  const apply = flag('--apply')
  const keepGoing = flag('--continue-on-error')

  const { entries, errors: parseErrors } = parsePlan(fs.readFileSync(planFile, 'utf8'))
  const { errors } = parseErrors.length ? { errors: parseErrors } : await checkPlan(entries, { api, moved: readMoved(resultsFile), hibernateFirst: flag('--hibernate-first') })
  if (errors.length) {
    log(`The plan has ${errors.length} problem(s); nothing was moved:`)
    errors.forEach(e => log(`  ${e}`))
    return 1
  }

  if (!apply) {
    for (const e of entries) log(`${e.agent} -> ${e.target}: ${LABEL[e.action]}`)
    log(`Dry run: ${entries.filter(e => e.action === 'move' || e.action === 'hibernate').length} of ${entries.length} would move. Add --apply to move them.`)
    return 0
  }

  const counts = { moved: 0, skipped: 0, failed: 0 }
  const record = (e, status, extra = {}) => {
    counts[status]++
    const r = { at: new Date().toISOString(), agent: e.agent, agentId: e.agentId, name: e.name, target: e.target, status, ...extra }
    fs.appendFileSync(resultsFile, JSON.stringify(r) + '\n')
    log(`${status.padEnd(7)} ${e.agent} -> ${e.target}${extra.reason ? `: ${extra.reason}` : ''}${extra.warning ? `: WARNING ${extra.warning}` : ''}`)
  }
  let stopped = false
  for (const e of entries) {
    if (e.action === 'done') { log(`skipped ${e.agent} -> ${e.target}: moved earlier`); continue }
    if (e.action === 'skip') { record(e, 'skipped', { reason: 'running (hibernate it, or use --hibernate-first)' }); continue }
    let failure = null
    if (e.action === 'hibernate') {
      for (const sessionIndex of e.sessions) {
        const r = await request('POST', `${api}/api/agents/${encodeURIComponent(e.agentId)}/hibernate`, { sessionIndex }, 120000)
        if (r.status < 200 || r.status >= 300) { failure = `hibernate failed: ${errorOf(r)}`; break }
      }
    }
    let warning
    if (!failure) {
      const r = await request('POST', `${api}/api/agents/${encodeURIComponent(e.agentId)}/transfer`, { targetHostId: e.target, mode: 'move' })
      if (r.status >= 200 && r.status < 300 && r.json?.success) {
        warning = r.json.warning
        record(e, 'moved', { newAgentId: r.json.newAgentId, ...(warning ? { warning } : {}) })
      } else failure = errorOf(r)
    }
    if (failure) record(e, 'failed', { reason: failure })
    // A warning means the move did not fully finish (the agent may be on both hosts): look before moving more
    if ((failure || warning) && !keepGoing) { stopped = true; break }
  }
  log(`${counts.moved} moved, ${counts.skipped} skipped, ${counts.failed} failed${stopped ? ' (stopped; fix it and run again, or use --continue-on-error)' : ''}. Results: ${resultsFile}`)
  return counts.failed || stopped ? 1 : 0
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => process.exit(code), (e) => { console.error(e.message); process.exit(1) })
}
