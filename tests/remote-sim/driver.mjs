#!/usr/bin/env node
// Remote-agent simulation driver. AI Maestro (headless) runs in container aim-sim-maestro, a remote agent's machine
// in aim-sim-agent-1, both on the private network aim-sim-net. This script talks to AI Maestro on 127.0.0.1:23900
// and looks inside the agent's machine with `docker exec`. It never touches the host's tmux or AI Maestro.
//
//   node tests/remote-sim/driver.mjs            setup, then every scenario
//   node tests/remote-sim/driver.mjs s2 s6      setup (or reuse out/state.json), then those scenarios
//
// Results: tests/remote-sim/out/results.json and out/report.md (one row per scenario, with evidence).
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.join(HERE, 'out')
const MAESTRO = process.env.SIM_MAESTRO_URL || 'http://127.0.0.1:23900'
const MAESTRO_IN_NET = 'http://10.239.0.10:23000'
const AGENT_IP = '10.239.0.20'
const AGENT_C = 'aim-sim-agent-1'
const MAESTRO_C = 'aim-sim-maestro'
const NAME = process.env.SIM_AGENT_NAME || 'sim-remote-1'
fs.mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
const t0 = now()
const log = (...a) => console.log(`[${((now() - t0) / 1000).toFixed(0).padStart(4)}s]`, ...a)
const sha = (v) => 'sha256:' + crypto.createHash('sha256').update(v).digest('hex').slice(0, 12)

// ── AI Maestro API ──
async function api(method, p, body, headers = {}) {
  const res = await fetch(MAESTRO + p, {
    method, headers: { 'content-type': 'application/json', ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90_000),
  })
  let json = null
  try { json = await res.json() } catch { /* not json */ }
  return { status: res.status, json }
}
async function agentRecord(id) {
  const r = await api('GET', '/api/agents')
  const a = (r.json?.agents || []).find((x) => x.id === id)
  return a ? { session: a.session?.status ?? null, cloud: a.deployment?.cloud?.status ?? null, rotation: a.deployment?.cloud?.rotation ?? null, remoteState: a.remoteState?.state ?? null } : null
}
async function activityOf() {
  const r = await api('GET', '/api/sessions/activity')
  return r.json?.activity?.[NAME] ?? null
}

// ── The agent's machine ──
function dx(cmd, { input, user, container = AGENT_C, allowFail = false } = {}) {
  try {
    return execFileSync('docker', ['exec', ...(input !== undefined ? ['-i'] : []), ...(user ? ['-u', user] : []), container, 'bash', '-c', cmd],
      { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 })
  } catch (err) {
    if (allowFail) return String(err.stdout || '') + String(err.stderr || '')
    throw err
  }
}
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000 }).trim()
const launches = () => dx('cat /tmp/sim-out/launches.jsonl 2>/dev/null || true').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const typed = () => dx('cat /tmp/sim-out/typed.jsonl 2>/dev/null || true').split('\n').filter(Boolean).map((l) => JSON.parse(l))
// The running fake programs (the node process each fake exec's into)
const fakes = () => dx("ps -eo pid=,args= | grep '[f]ake-program.js' || true").split('\n').filter(Boolean).map((l) => l.trim())
const capture = (lines = 40) => dx(`tmux capture-pane -p -J -t ${NAME}:0.0 -S -${lines} 2>&1 || true`)
const paneCmd = () => dx(`tmux display-message -p -t ${NAME}:0.0 '#{pane_current_command}' 2>&1 || true`).trim()
const killFake = () => dx("pkill -f '[f]ake-program.js' || true")
const setVariant = (v) => dx(`echo ${v} > ~/sim-variant`)
const agentServerPid = () => dx("pgrep -f '^node /app/agent-server.js' || true").trim()
const restartAgentServer = () => dx("pkill -f '^node /app/agent-server.js' || true")
const agentLogs = () => docker('logs', AGENT_C)
const maestroLogsSince = (since) => execFileSync('docker', ['logs', '--since', since, MAESTRO_C], { encoding: 'utf8' }) + ''

async function waitFor(fn, { timeout = 90_000, every = 1000 } = {}) {
  const start = now()
  for (;;) {
    const v = await fn()
    if (v) return { value: v, ms: now() - start }
    if (now() - start > timeout) return { value: null, ms: now() - start }
    await sleep(every)
  }
}

// ── WebSockets through AI Maestro (Node's own WebSocket client) ──
function openWs(query, { holdMs = 6000, send = [] } = {}) {
  return new Promise((resolve) => {
    const frames = []
    let closed = null, opened = false
    const ws = new WebSocket(`${MAESTRO.replace(/^http/, 'ws')}/term?${query}`)
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => { opened = true; for (const f of send) setTimeout(() => ws.send(JSON.stringify(f.frame)), f.at || 0) }
    ws.onmessage = (e) => frames.push(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8'))
    ws.onclose = (e) => { closed = { code: e.code, reason: e.reason } }
    ws.onerror = () => {}
    setTimeout(() => { try { ws.close() } catch { /* gone */ } ; setTimeout(() => resolve({ opened, closed, frames }), 300) }, holdMs)
  })
}
const jsonFrames = (frames) => frames.flatMap((f) => { try { const j = JSON.parse(f); return j && typeof j === 'object' ? [j] : [] } catch { return [] } })

// ── Setup ──
const stateFile = path.join(OUT, 'state.json')
function writeSimEnv(id, tokens, amp, gen) {
  const env = [
    `AGENT_ID=${id}`, `TMUX_SESSION_NAME=${NAME}`, `AGENT_TOKEN=${tokens.AGENT_TOKEN}`,
    `AIMAESTRO_HOST_URL=${MAESTRO_IN_NET}`, `AIMAESTRO_HOST_TOKEN=${tokens.AIMAESTRO_HOST_TOKEN}`,
    `AMP_API_KEY=${tokens.AMP_API_KEY}`, 'AMP_PRIVATE_KEY_FILE=/home/claude/.amp-priv.pem', 'AMP_PUBLIC_KEY_FILE=/home/claude/.amp-pub.pem',
    `AMP_AGENT_ADDRESS=${amp}`, `AMP_AGENT_ID=${id}`, `SIM_GEN=${gen}`,
  ].join('\n') + '\n'
  dx('umask 077; cat > ~/sim.env.tmp && mv ~/sim.env.tmp ~/sim.env', { input: env })
}
async function setup() {
  if (fs.existsSync(stateFile)) {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    if (await agentRecord(s.id)) { log(`reusing agent ${s.id}`); return s }
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const pub = publicKey.export({ type: 'spki', format: 'pem' })
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' })
  const createdAt = now()
  const r = await api('POST', '/api/agents', {
    name: NAME, program: 'claude', workingDirectory: '/workspace',
    deployment: { cloud: { provider: 'remote', apiUrl: `http://${AGENT_IP}:23000`, ampPublicKey: pub } },
  })
  if (r.status !== 201) throw new Error(`create: HTTP ${r.status} ${JSON.stringify(r.json)}`)
  const id = r.json.agent.id
  const tokens = r.json.remoteTokens
  dx('umask 077; cat > ~/.amp-priv.pem', { input: priv })
  dx('cat > ~/.amp-pub.pem', { input: pub })
  writeSimEnv(id, tokens, r.json.amp.address, 1)
  const s = { id, address: r.json.amp.address, tokens: Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, v])), createdAt, createStatus: r.status, cloud: r.json.agent.deployment.cloud }
  fs.writeFileSync(stateFile, JSON.stringify(s, null, 2), { mode: 0o600 })
  return s
}

// ── Results ──
const results = []
function record(id, title, { steps, expected, observed, pass, evidence, data }) {
  const row = { id, title, steps, expected, observed, result: pass === null ? 'N/A' : pass ? 'PASS' : 'FAIL', evidence, data }
  results.push(row)
  log(`${id} ${row.result}: ${evidence}`)
  fs.writeFileSync(path.join(OUT, `result-${id}.json`), JSON.stringify(row, null, 2))
}
async function wake(id, body = {}) { return api('POST', `/api/agents/${id}/wake`, body) }
async function hibernate(id) { return api('POST', `/api/agents/${id}/hibernate`, {}) }
async function ensureRunning(S) {
  setVariant('A')
  if (fakes().length === 1) return
  // A wake before the machine's first beat fails (ECONNREFUSED): a scenario run first would then measure nothing
  await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000, every: 2000 })
  await hibernate(S.id)
  const w = await wake(S.id)
  if (!(await waitFor(() => fakes().length === 1, { timeout: 15_000 })).value) throw new Error(`ensureRunning: no program after wake (HTTP ${w.status} ${JSON.stringify(w.json).slice(0, 200)})`)
}
async function nextBeat(fromMs = now()) {
  // The agent server beats every 60 s; the maestro's in-memory heartbeat time is not exposed, so wait for the agent's AMP pull
  // log line or 65 s, whichever comes first
  await sleep(65_000 - Math.min(0, now() - fromMs))
}

// ── Scenarios ──
const scenarios = {}

scenarios.s1 = async (S) => {
  const seen = await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000 })
  const before = await activityOf()
  await ensureRunning(S)
  // The machine's report rides the next beat (60 s)
  const act = await waitFor(async () => { const a = await activityOf(); return a?.status ? a : null }, { timeout: 75_000, every: 3000 })
  const rec = await agentRecord(S.id)
  record('s1', 'Create a remote agent; container with the tokens; heartbeat; visible', {
    steps: 'POST /api/agents (provider remote, ampPublicKey) -> start container with remoteTokens -> poll GET /api/agents and /api/sessions/activity',
    expected: 'create 201 with 3 tokens once; session online after the first beat; an activity entry once a program runs',
    observed: `create ${S.createStatus}; online after ${(seen.ms / 1000).toFixed(0)} s; activity before a program: ${JSON.stringify(before)}; after wake: ${JSON.stringify(act.value)}; record ${JSON.stringify(rec)}`,
    pass: S.createStatus === 201 && !!seen.value && !!act.value,
    evidence: `online in ${(seen.ms / 1000).toFixed(0)} s; activity=${act.value ? act.value.status + ' (remote.state ' + act.value.remote?.state + ')' : 'none'}; with no program the feed has no entry (report signed_out)`,
  })
}

scenarios.s2 = async (S) => {
  setVariant('A')
  const rows = []
  for (let i = 1; i <= 20; i++) {
    const h = await hibernate(S.id)
    const goneAfter = await waitFor(() => fakes().length === 0 && !dx(`tmux has-session -t =${NAME} 2>/dev/null && echo y || true`).trim(), { timeout: 10_000, every: 200 })
    const nBefore = launches().length
    const w = await wake(S.id)
    const up = await waitFor(() => (fakes().length === 1 && launches().length === nBefore + 1) ? true : null, { timeout: 15_000, every: 250 })
    rows.push({ i, hibernate: h.status, sessionGone: !!goneAfter.value, wake: w.status, programStarted: w.json?.programStarted ?? null, alreadyRunning: w.json?.alreadyRunning ?? false, fakeUpMs: up.ms, fakes: fakes().length, newLaunches: launches().length - nBefore })
  }
  const ok = rows.filter((r) => r.wake === 200 && r.programStarted === true && r.fakes === 1 && r.newLaunches === 1)
  // After the last wake: how long AI Maestro reads the woken agent offline (hibernate drops its heartbeat time)
  const online = await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 75_000, every: 1000 })
  record('s2', 'Wake claude into a NEW session 20 times, hibernate between (#1104)', {
    steps: '20 x (POST hibernate -> session gone -> POST wake -> fake running, one new launch record)',
    expected: 'programStarted true and exactly one fake running every time',
    observed: JSON.stringify(rows),
    pass: ok.length === 20,
    evidence: `${ok.length}/20 started with one fake; slowest fake start ${Math.max(...rows.map((r) => r.fakeUpMs))} ms; after the last wake it read offline for ${(online.ms / 1000).toFixed(0)} s (until its next beat)`,
    data: { rows, offlineAfterWakeMs: online.ms },
  })
}

scenarios.s3 = async (S) => {
  // A wake reaches the machine only once it beats (a fresh run starts here, before s1)
  await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000, every: 2000 })
  setVariant('A')
  const patch = await api('PATCH', `/api/agents/${S.id}`, { model: 'sonnet', permissionMode: 'trustEdits', programArgs: '--verbose --add-dir /tmp' })
  await hibernate(S.id)
  const n = launches().length
  const w = await wake(S.id)
  await waitFor(() => launches().length > n, { timeout: 15_000 })
  const rec = launches().length > n ? launches().at(-1) : null
  // What a local wake builds for the same settings: launchParts (lib/launch-command.ts, F159), inside the maestro container
  const local = dx(`cd /app && node_modules/.bin/tsx -e '
    const { launchParts, buildLaunchCommand } = require("./lib/launch-command.ts")
    const input = { command: "claude", kind: "claude", agentName: ${JSON.stringify(NAME)}, model: "sonnet", permissionMode: "trustEdits", programArgs: "--verbose --add-dir /tmp", shell: "posix" }
    console.log(JSON.stringify({ parts: launchParts({ ...input, remote: true }), line: buildLaunchCommand(input) }))
  '`, { container: MAESTRO_C, allowFail: true }).trim()
  let expect = null
  try { expect = JSON.parse(local.split('\n').at(-1)) } catch { /* reported below */ }
  const pane = capture(60)
  const typedLine = (pane.match(/^.*env -u CI .*claude.*$/m) || [''])[0]
  const observed = `PATCH ${patch.status}; wake ${w.status} ${JSON.stringify(w.json).slice(0, 300)}; typed: ${JSON.stringify(typedLine)}; launch: ${JSON.stringify(rec ? { argv: rec.argv, env: rec.env } : null)}; local: ${local.slice(0, 600)}`
  if (!rec || !expect) {
    return record('s3', 'What the remote program receives vs a local wake (F159)', {
      steps: 'PATCH settings -> hibernate -> wake -> launch record', expected: 'one launch record', observed, pass: false,
      evidence: !rec ? `no launch record: wake HTTP ${w.status} ${JSON.stringify(w.json).slice(0, 200)}; pane: ${JSON.stringify(pane.trim().split('\n').slice(-4))}` : `local launchParts failed: ${local.slice(0, 200)}`,
      data: { wake: w.json, pane, local },
    })
  }
  const want = expect.parts.argv.slice(1)
  const argvSame = JSON.stringify(rec.argv) === JSON.stringify(want)
  const identity = { AMP_DIR: rec.env.AMP_DIR, AIM_AGENT_NAME: rec.env.AIM_AGENT_NAME, AIM_AGENT_ID: rec.env.AIM_AGENT_ID }
  const identityOk = !!identity.AMP_DIR && identity.AIM_AGENT_NAME === NAME && identity.AIM_AGENT_ID === S.id
  const switchOk = Object.entries(expect.parts.env).every(([k, v]) => rec.env[k] === v) && rec.env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN === '1'
  const secrets = ['AGENT_TOKEN', 'AIMAESTRO_HOST_TOKEN', 'AMP_API_KEY'].filter((k) => rec.envNames.includes(k))
  const unwanted = rec.envNames.filter((k) => k === 'CI' || k === 'CLAUDECODE' || /^OTEL_|TELEMETRY/.test(k))
  const launcher = /aim-launch|aim-secret|OTEL_|TELEMETRY/.test(typedLine)
  const fails = [
    !argvSame && `argv ${JSON.stringify(rec.argv)} != local ${JSON.stringify(want)}`,
    !identityOk && `identity ${JSON.stringify(identity)}`,
    !switchOk && `switch env ${JSON.stringify({ CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: rec.env.CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN })}`,
    secrets.length && `secrets in env: ${secrets.join(',')}`,
    unwanted.length && `unwanted env: ${unwanted.join(',')}`,
    launcher && 'launcher/telemetry on the start line',
  ].filter(Boolean)
  record('s3', 'What the remote program receives vs a local wake (F159)', {
    steps: 'PATCH model=sonnet, permissionMode=trustEdits, programArgs="--verbose --add-dir /tmp" -> hibernate -> wake -> fake records argv + env; launchParts in the maestro for the same settings',
    expected: 'argv = launchParts(remote).argv.slice(1); env has AMP_DIR, AIM_AGENT_NAME=<name>, AIM_AGENT_ID=<id>, CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1; no AGENT_TOKEN/AIMAESTRO_HOST_TOKEN/AMP_API_KEY, no CI/CLAUDECODE, no OTEL/telemetry; no credential launcher on the start line',
    observed,
    pass: fails.length === 0,
    evidence: fails.length ? fails.join('; ') : `argv ${JSON.stringify(rec.argv)} = local; identity ${JSON.stringify(identity)}; CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1; no secrets, no CI, no telemetry, no launcher; typed ${JSON.stringify(typedLine.slice(0, 220))}`,
    data: { rec, expect, typedLine, secrets, unwanted },
  })
  await api('PATCH', `/api/agents/${S.id}`, { model: '', permissionMode: 'supervised', programArgs: '' })
}

scenarios.s4 = async (S) => {
  await ensureRunning(S)
  await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000, every: 2000 })
  const fakeBefore = fakes()
  const nLaunch = launches().length
  // 4a: pause without deregister
  docker('pause', AGENT_C)
  const pausedAt = now()
  const term = openWs(`name=${NAME}`, { holdMs: 12_000, send: [{ at: 200, frame: { type: 'resize', cols: 100, rows: 30 } }] })
  const chat = openWs(`name=${NAME}&chatOnly=1`, { holdMs: 12_000, send: [{ at: 300, frame: { type: 'chat:requestHistory' } }] })
  const [tr, cr] = await Promise.all([term, chat])
  const samples = []
  let offlineAfter = null
  while (now() - pausedAt < 200_000) {
    const r = await agentRecord(S.id)
    samples.push({ s: Math.round((now() - pausedAt) / 1000), ...r })
    if (r.session !== 'online') { offlineAfter = Math.round((now() - pausedAt) / 1000); break }
    await sleep(10_000)
  }
  docker('unpause', AGENT_C)
  await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000, every: 2000 })
  // 4b: deregister, then pause
  const dr = await api('POST', `/api/agents/${S.id}/deregister`, {})
  const atOnce = await agentRecord(S.id)
  docker('pause', AGENT_C)
  const wp0 = now()
  const wakePaused = await wake(S.id)
  const wakePausedMs = now() - wp0
  const afterWakePaused = await agentRecord(S.id)
  docker('unpause', AGENT_C)
  await sleep(65_000) // one beat after the resume: does it read running again by itself?
  const afterBeat = await agentRecord(S.id)
  const w = await wake(S.id)
  await sleep(3000)
  const afterWake = await agentRecord(S.id)
  const fakeAfter = fakes()
  const pane = capture(30)
  const startLines = (pane.match(/(?:unset CI && |env -u CI [^\n]*?)claude/g) || []).length
  record('s4a', 'docker pause without deregister', {
    steps: 'docker pause -> open /term and /term?chatOnly=1 through AI Maestro -> sample GET /api/agents every 10 s',
    expected: 'reads running until the 120 s heartbeat window ends; terminals fail cleanly',
    observed: `offline after ${offlineAfter} s; samples ${JSON.stringify(samples)}; /term: opened=${tr.opened} close=${JSON.stringify(tr.closed)} frames=${JSON.stringify(tr.frames.slice(0, 5)).slice(0, 400)}; chatOnly: opened=${cr.opened} close=${JSON.stringify(cr.closed)} frames=${JSON.stringify(cr.frames.slice(0, 3)).slice(0, 400)}`,
    pass: offlineAfter !== null && offlineAfter <= 130,
    evidence: `still "online" ${offlineAfter ?? '>200'} s after the pause; plain /term ${tr.closed ? 'closed ' + tr.closed.code + ' ' + tr.closed.reason : 'hung open with ' + tr.frames.length + ' frames in 12 s'}; chatOnly ${cr.closed ? 'closed ' + cr.closed.code : 'stayed open'} with frames ${jsonFrames(cr.frames).map((f) => f.type).join(',') || 'none'}`,
    data: { samples, tr, cr },
  })
  record('s4b', 'deregister, pause, wake while paused, resume, wake', {
    steps: 'POST deregister -> pause -> POST wake (paused) -> unpause -> wait one beat -> POST wake -> processes + capture-pane',
    expected: 'hibernated at once; wake while paused fails and stays stopped; after resume it stays hibernated until wake; wake answers alreadyRunning and starts no second program',
    observed: `deregister ${dr.status} -> ${JSON.stringify(atOnce)}; wake paused: ${wakePaused.status} in ${wakePausedMs} ms ${JSON.stringify(wakePaused.json).slice(0, 200)} -> ${JSON.stringify(afterWakePaused)}; after beat ${JSON.stringify(afterBeat)}; wake ${w.status} ${JSON.stringify(w.json).slice(0, 200)} -> ${JSON.stringify(afterWake)}; fakes before ${JSON.stringify(fakeBefore)} after ${JSON.stringify(fakeAfter)}; new launches ${launches().length - nLaunch}; start lines in pane ${startLines}`,
    pass: dr.status === 200 && atOnce.session !== 'online' && atOnce.cloud === 'stopped' && wakePaused.status >= 400 && afterWakePaused.cloud === 'stopped'
      && afterBeat.session !== 'online' && w.json?.alreadyRunning === true && fakeAfter.length === 1 && fakeAfter[0] === fakeBefore[0] && launches().length === nLaunch,
    evidence: `deregister -> session=${atOnce.session} cloud=${atOnce.cloud}; wake paused -> HTTP ${wakePaused.status} after ${(wakePausedMs / 1000).toFixed(1)} s, cloud=${afterWakePaused.cloud}; after resume+beat session=${afterBeat.session}; wake -> alreadyRunning=${w.json?.alreadyRunning}, same fake pid=${fakeAfter[0] === fakeBefore[0]}, new launches=${launches().length - nLaunch}`,
    data: { dr: dr.json, atOnce, wakePaused: wakePaused.json, afterBeat, wake: w.json, afterWake, pane },
  })
}

scenarios.s5 = async (S) => {
  await ensureRunning(S)
  const fakeBefore = fakes()
  const rot = await api('POST', `/api/agents/${S.id}/rotate-tokens`, {})
  if (rot.status !== 200) return record('s5', 'Token rotation + agent-server restart', { steps: 'rotate', expected: '200', observed: JSON.stringify(rot), pass: false, evidence: `rotate HTTP ${rot.status}` })
  const during = await agentRecord(S.id)
  const newTokens = { ...rot.json.remoteTokens, AMP_API_KEY: S.tokens.AMP_API_KEY }
  const since = new Date().toISOString()
  writeSimEnv(S.id, newTokens, S.address, 2)
  const oldPid = agentServerPid()
  restartAgentServer()
  const back = await waitFor(() => { const p = agentServerPid(); return p && p !== oldPid ? p : null }, { timeout: 20_000 })
  const ended = await waitFor(() => /rotation ended/.test(maestroLogsSince(since)), { timeout: 70_000, every: 2000 })
  const after = await agentRecord(S.id)
  const fakeAfterRestart = fakes()
  // Does the maestro now present the new AGENT_TOKEN? A status call through a wake answers it
  const w = await wake(S.id)
  // A program started after the restart, in the SAME pane (F157 restart): its shell is older than the restart
  const n1 = launches().length
  killFake()
  const restarted = await waitFor(() => launches().length > n1, { timeout: 100_000, every: 2000 })
  const samePane = launches().at(-1)
  // ...and in a NEW session after hibernate + wake (a new tmux server or not?)
  await hibernate(S.id)
  const n2 = launches().length
  await wake(S.id)
  await waitFor(() => launches().length > n2, { timeout: 15_000 })
  const newSess = launches().at(-1)
  const which = (rec) => rec ? (rec.env.AGENT_TOKEN === sha(newTokens.AGENT_TOKEN) ? 'new' : rec.env.AGENT_TOKEN === sha(S.tokens.AGENT_TOKEN) ? 'old' : rec.env.AGENT_TOKEN ? 'other' : 'absent') + ` (SIM_GEN=${rec.env.SIM_GEN ?? '-'})` : 'no launch'
  const tmuxEnv = dx('tmux show-environment -g 2>/dev/null | grep -E "^(SIM_GEN|AGENT_TOKEN)=" | sed -E "s/=(.*)/=<set>/" || true').trim()
  record('s5', 'Token rotation (F154) then restart only the agent server', {
    steps: 'POST rotate-tokens -> write new tokens to the machine -> kill agent-server only (loop restarts it) -> heartbeat -> wake; kill the fake (F157 restart in same pane) ; hibernate+wake (new session)',
    expected: 'heartbeat with the new token ends the rotation; program keeps running; a program started after the restart sees the new values',
    observed: `rotate 200, rotation ${JSON.stringify(during?.rotation)}; agent-server ${oldPid} -> ${back.value}; "rotation ended" in maestro log after ${(ended.ms / 1000).toFixed(0)} s: ${!!ended.value}; record after ${JSON.stringify(after)}; fake kept running: ${fakeAfterRestart[0] === fakeBefore[0]}; wake after restart ${w.status} ${JSON.stringify(w.json).slice(0, 120)}; same-pane restart env: ${which(samePane)} (restarted=${!!restarted.value}); new-session env: ${which(newSess)}; tmux global env: ${tmuxEnv}`,
    pass: !!ended.value && fakeAfterRestart[0] === fakeBefore[0] && w.status === 200 && !!newSess && which(newSess).startsWith('absent'), // since #1115 the program never gets the agent server's tokens
    evidence: `rotation ended on first beat=${!!ended.value}; program survived=${fakeAfterRestart[0] === fakeBefore[0]}; program env after restart: same pane ${which(samePane)}, new session ${which(newSess)}`,
    data: { during, after, samePane, newSess, tmuxEnv },
  })
  S.tokens = newTokens
  fs.writeFileSync(stateFile, JSON.stringify(S, null, 2), { mode: 0o600 })
}

scenarios.s6 = async (S) => {
  const out = {}
  // 6a: variant A exits -> restarted, with the same line as wake
  await ensureRunning(S)
  // The program part of the line (a wake into a new session has no `cd`: tmux made the session in that folder)
  const prog = (l) => (l.match(/(?:unset CI && |env -u CI )[^\n]*?(?=claude@|$)/) || [''])[0].trim()
  const wakeLine = prog((capture(80).match(/^.*(?:unset CI && |env -u CI ).*claude.*$/m) || [''])[0])
  let n = launches().length
  let k = now()
  killFake()
  let r = await waitFor(() => launches().length > n, { timeout: 100_000, every: 1000 })
  const restartFull = (capture(20).match(/^.*(?:unset CI && |env -u CI ).*claude.*$/gm) || []).at(-1) || ''
  const restartLine = prog(restartFull)
  out.a = { restartedAfterS: r.value ? Math.round(r.ms / 1000) : null, wakeLine, restartLine, restartFull }
  // second exit: the next back-off step
  await waitFor(() => fakes().length === 1, { timeout: 10_000 })
  n = launches().length
  killFake()
  r = await waitFor(() => launches().length > n, { timeout: 160_000, every: 1000 })
  out.a.secondRestartAfterS = r.value ? Math.round(r.ms / 1000) : null

  // 6a': the plain line after three quick exits counts any quick exit: a program a person quit within 5 s counts too
  out.a.lineAfterQuickKills = /is not connected for this agent/.test(capture(60))

  // 6b: variant B from a fresh wake: exits at once. Expect three tries, then one plain line, no fast loop
  setVariant('B')
  await hibernate(S.id)
  n = launches().length
  k = now()
  await wake(S.id)
  const lineSeen = await waitFor(() => /is not connected for this agent/.test(capture(40)), { timeout: 420_000, every: 3000 })
  await sleep(40_000)
  const tries = launches().slice(n)
  out.b = { lineAfterS: lineSeen.value ? Math.round(lineSeen.ms / 1000) : null, tries: tries.length, triesAt: tries.map((x) => Math.round((Date.parse(x.at) - k) / 1000)), lineCount: (capture(80).match(/is not connected for this agent/g) || []).length }

  // 6c: hibernate stops it
  await hibernate(S.id)
  n = launches().length
  await sleep(70_000)
  out.c = { launchesAfterHibernate: launches().length - n, desiredFile: dx('test -f ~/.aimaestro/agent-program.json && echo present || echo absent').trim() }

  // 6d: survives an agent-server restart
  setVariant('A')
  await wake(S.id)
  await waitFor(() => fakes().length === 1, { timeout: 15_000 })
  restartAgentServer()
  await sleep(3000)
  n = launches().length
  killFake()
  r = await waitFor(() => launches().length > n, { timeout: 100_000, every: 1000 })
  out.d = { restartedAfterServerRestartS: r.value ? Math.round(r.ms / 1000) : null }

  record('s6', 'F157 program restarts', {
    steps: '6a kill fake A -> restart; 6b variant B -> 3 tries + plain line; 6c hibernate -> no restart; 6d restart agent-server -> still restarts',
    expected: 'restart ~5 s then 30 s with the wake line; B: one line after 3 quick exits; hibernate stops; survives restart; never types over a person',
    observed: JSON.stringify(out).slice(0, 3000),
    pass: out.a.restartedAfterS !== null && out.a.restartLine === out.a.wakeLine && out.b.tries <= 4 && out.b.lineCount === 1 && out.c.launchesAfterHibernate === 0 && out.d.restartedAfterServerRestartS !== null,
    evidence: `exit->restart ${out.a.restartedAfterS} s then ${out.a.secondRestartAfterS} s, same line=${out.a.restartLine === out.a.wakeLine}; B: ${out.b.tries} tries at ${out.b.triesAt.join('/')} s, line x${out.b.lineCount}; hibernate: ${out.c.launchesAfterHibernate} restarts; after server restart: ${out.d.restartedAfterServerRestartS} s`,
    data: out,
  })
}

// 6e: the review's blocker. A person quits the program and types in the shell (no Enter yet). F157 sees a person only
// as input on its own /term socket or as another attached tmux client, so the person is simulated as exactly that:
//   client       a real tmux client (script(1) gives `tmux attach` a pty, keys go in through that pty) stays attached
//   client-left  the same, but the person detaches ~8 s after typing (after the watcher's 5 s look), half a line left
//   client-gone  the person attaches, says a whole line to the program, detaches, then the program exits: a restart is right
//   ws           an input frame on the terminal WebSocket through AI Maestro (the dashboard)
// (`tmux send-keys` from a shell is a program, not a person: the design cannot see it and is not meant to.)
const PERSON_FIFO = '/tmp/sim-person.fifo'
const personAttach = () => {
  docker('exec', '-d', AGENT_C, 'bash', '-c', `[ -p ${PERSON_FIFO} ] || mkfifo ${PERSON_FIFO}; exec 3<>${PERSON_FIFO}; TERM=xterm-256color exec script -q -c "stty cols 120 rows 30; tmux attach -t =${NAME}" /dev/null <&3 >/dev/null 2>&1`)
  return waitFor(() => dx(`tmux list-clients -t =${NAME} -F '#{client_pid}' 2>/dev/null || true`).trim(), { timeout: 5000, every: 200 })
}
const personKeys = (text) => dx(`cat > ${PERSON_FIFO}`, { input: text })
const personDetach = async () => { personKeys('\x02d'); await waitFor(() => !dx(`tmux list-clients -t =${NAME} 2>/dev/null || true`).trim(), { timeout: 5000, every: 200 }); dx("pkill -f '^script -q -c stty' || true") }
async function personCase(S, how) {
  setVariant('A')
  await ensureRunning(S)
  const n = launches().length
  const partial = `git commit -m "half typed ${how}`
  const expectRestart = how === 'client-gone'
  let wsP = null
  if (how === 'ws') {
    // The person has the terminal open: keystrokes reach the pane through the agent server's /term
    wsP = openWs(`name=${NAME}`, { holdMs: 8000, send: [{ at: 300, frame: { type: 'resize', cols: 120, rows: 30 } }, { at: 2500, frame: { type: 'input', data: partial } }] })
    await sleep(1500)
  }
  if (how === 'client-gone') { await personAttach(); personKeys(`hello from ${how}\r`); await sleep(1000); await personDetach() }
  killFake()
  await waitFor(() => /bash|sh/.test(paneCmd()), { timeout: 5000, every: 200 })
  if (how === 'client' || how === 'client-left') { await personAttach(); personKeys(partial) }
  if (how === 'client-left') { await sleep(8000); await personDetach() }
  if (wsP) await wsP
  const typedAt = now()
  const clients = dx(`tmux list-clients -t =${NAME} -F '#{client_pid} #{client_tty}' 2>/dev/null || true`).trim()
  // Typed over: a new launch, or the start line glued to the person's text (an open quote leaves bash at its > prompt)
  const over = () => launches().length > n || /half typed.*(?:unset CI|env -u CI)/.test(capture(12))
  const r = await waitFor(over, { timeout: expectRestart ? 60_000 : 150_000, every: 1000 })
  await sleep(1500)
  const pane = capture(12)
  const line = pane.split('\n').filter((l) => l.includes('half typed')).join(' | ')
  if (how === 'client') await personDetach()
  return { how, expectRestart, clientsAfterTyping: clients, typedOver: !expectRestart && !!r.value, restarted: launches().length > n, afterS: r.value ? Math.round((now() - typedAt) / 1000) : null, line, pane }
}
scenarios.s6e = async (S) => {
  const cases = []
  for (const how of (process.env.SIM_PERSON_WAYS || 'client,client-left,client-gone,ws').split(',')) cases.push(await personCase(S, how))
  const ok = (c) => c.expectRestart ? c.restarted && !/half typed/.test(c.line) : !c.typedOver
  record('s6e', 'F157: a person typing at the shell after the program exits', {
    steps: 'program runs -> kill it -> a person types a partial command, no Enter: through an attached tmux client (stays / detaches after 8 s) or an input frame on /term through AI Maestro -> wait 150 s; and a person who attached, talked to the program and detached before the exit',
    expected: 'the watcher never types into a shell a person is using (held until the next wake, also after the person detaches); a person who left before the exit does not stop the restart',
    observed: JSON.stringify(cases.map(({ pane, ...c }) => c)),
    pass: cases.every(ok),
    evidence: cases.map((c) => `${c.how}: ${c.expectRestart ? (c.restarted ? 'restarted after ' + c.afterS + ' s' : 'NOT restarted in 60 s') : c.typedOver ? 'TYPED OVER after ' + c.afterS + ' s, line became ' + JSON.stringify(c.line.slice(0, 140)) : 'left alone (150 s)'}`).join('; '),
    data: cases,
  })
}

async function ampSender() {
  if (fs.existsSync(path.join(OUT, 'sender.json'))) return JSON.parse(fs.readFileSync(path.join(OUT, 'sender.json'), 'utf8'))
  const { publicKey } = crypto.generateKeyPairSync('ed25519')
  const r = await api('POST', '/api/v1/register', { tenant: 'acme', name: 'sim-sender', public_key: publicKey.export({ type: 'spki', format: 'pem' }), key_algorithm: 'Ed25519' })
  if (!r.json?.api_key) throw new Error(`sender register: ${r.status} ${JSON.stringify(r.json)}`)
  const s = { apiKey: r.json.api_key, address: r.json.address }
  fs.writeFileSync(path.join(OUT, 'sender.json'), JSON.stringify(s), { mode: 0o600 })
  return s
}
async function sendAmp(sender, to, subject) {
  return api('POST', '/api/v1/route', { to, subject, priority: 'normal', payload: { type: 'notification', message: `body of ${subject}` } }, { Authorization: `Bearer ${sender.apiKey}` })
}
const inboxCount = (subject) => Number(dx(`grep -rl -- ${JSON.stringify(subject)} ~/.agent-messaging 2>/dev/null | grep /inbox/ | wc -l`).trim())
const noticeCount = (subject) => typed().filter((t) => t.line.includes(subject)).length

scenarios.s7 = async (S) => {
  await ensureRunning(S)
  const sender = await ampSender()
  const tag = Date.now().toString(36)
  const m1 = `sim-run-${tag}`
  const s1 = await sendAmp(sender, S.address, m1)
  const t1 = now()
  const d1 = await waitFor(() => noticeCount(m1) > 0, { timeout: 80_000, every: 2000 })
  // paused + deregistered
  await api('POST', `/api/agents/${S.id}/deregister`, {})
  docker('pause', AGENT_C)
  const m2 = `sim-paused-${tag}`
  const s2 = await sendAmp(sender, S.address, m2)
  await sleep(70_000)
  docker('unpause', AGENT_C)
  const t2 = now()
  const d2 = await waitFor(() => noticeCount(m2) > 0, { timeout: 80_000, every: 2000 })
  const w = await wake(S.id)
  const m3 = `sim-resumed-${tag}`
  const s3 = await sendAmp(sender, S.address, m3)
  const d3 = await waitFor(() => noticeCount(m3) > 0, { timeout: 80_000, every: 2000 })
  await sleep(65_000) // one more pull: nothing comes twice
  const counts = [m1, m2, m3].map((m) => ({ m, route: null, inbox: inboxCount(m), notices: noticeCount(m) }))
  ;[s1, s2, s3].forEach((s, i) => { counts[i].route = `${s.status} ${s.json?.status || s.json?.error || ''}` })
  record('s7', 'AMP message: running, paused+deregistered, after resume+wake', {
    steps: 'register a sender; route m1 while running; deregister+pause; route m2; unpause; wake; route m3; one more pull',
    expected: 'each delivered to the inbox once and notified once, at the next pull (<= 60 s) after the machine is up',
    observed: `m1 after ${(d1.ms / 1000).toFixed(0)} s; m2 ${(d2.ms / 1000).toFixed(0)} s after unpause; m3 after ${(d3.ms / 1000).toFixed(0)} s; wake ${w.status} alreadyRunning=${w.json?.alreadyRunning}; ${JSON.stringify(counts)}`,
    pass: counts.every((c) => c.inbox === 1 && c.notices === 1),
    evidence: `delivery delay m1 ${(d1.ms / 1000).toFixed(0)} s, m2 ${(d2.ms / 1000).toFixed(0)} s after resume, m3 ${(d3.ms / 1000).toFixed(0)} s; inbox/notice counts ${counts.map((c) => c.inbox + '/' + c.notices).join(', ')}`,
    data: counts,
  })
}

// A chat socket the driver talks to step by step: send a frame, wait for a frame that matches
function chatSocket(query) {
  const frames = []
  const ws = new WebSocket(`${MAESTRO.replace(/^http/, 'ws')}/term?${query}`)
  const opened = new Promise((resolve) => { ws.onopen = () => resolve(true); ws.onerror = () => resolve(false) })
  ws.onmessage = (e) => { try { const j = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString('utf8')); if (j && typeof j === 'object') frames.push({ at: now(), ...j }) } catch { /* terminal bytes */ } }
  const next = async (pred, timeout, from = 0) => (await waitFor(() => frames.slice(from).find(pred), { timeout, every: 100 })).value || null
  return { frames, opened, next, send: (f) => ws.send(JSON.stringify(f)), close: () => { try { ws.close() } catch { /* gone */ } } }
}
const framesText = (f) => JSON.stringify(f)
const newestTranscriptPath = () => dx("ls -t ~/.claude/projects/-workspace/*.jsonl 2>/dev/null | head -1").trim()

scenarios.s8 = async (S) => {
  await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000, every: 2000 })
  await ensureRunning(S)
  const file = newestTranscriptPath()
  const tag = Date.now().toString(36)
  const out = {}
  const c = chatSocket(`name=${NAME}&chatOnly=1`)
  out.opened = await c.opened
  // 1. history: the fake's transcript lines
  c.send({ type: 'chat:requestHistory' })
  const hist = await c.next((f) => f.type === 'chat:history', 15_000)
  const histText = framesText(hist?.data?.messages ?? [])
  out.history = { count: hist?.data?.messages?.length ?? null, file: hist?.data?.conversationFile ?? null, hasHello: histText.includes('sim: hello from the simulation'), hasReady: /sim: ready, pid/.test(histText) }
  // 2. live: a line appended to the transcript reaches the socket as chat:messages
  const live = `sim-live-${tag}`
  let mark = c.frames.length
  const lineJson = JSON.stringify({ parentUuid: null, isSidechain: false, userType: 'external', cwd: '/workspace', sessionId: path.basename(file, '.jsonl'), version: '2.1.0', gitBranch: '', type: 'assistant', requestId: 'req_simlive', uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), message: { id: 'msg_simlive', type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: live }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } })
  const appendedAt = now()
  dx(`cat >> ${JSON.stringify(file)}`, { input: lineJson + '\n' })
  const liveFrame = await c.next((f) => f.type === 'chat:messages' && framesText(f.data).includes(live), 10_000, mark)
  out.live = { ms: liveFrame ? liveFrame.at - appendedAt : null }
  // 3. send: typed in the remote pane, confirmed, and in the transcript (the fake writes it) back as chat:messages
  const text = `chat-probe-${tag}`
  const nTyped = typed().length
  mark = c.frames.length
  c.send({ type: 'chat:send', message: text })
  const sent = await c.next((f) => (f.type === 'chat:sent' || f.type === 'chat:sendFailed' || f.type === 'chat:error'), 30_000, mark)
  const echoed = await c.next((f) => f.type === 'chat:messages' && framesText(f.data).includes(`sim: got \\"${text}\\"`), 10_000, mark)
  out.send = { answer: sent?.type ?? null, error: sent?.error, arrived: typed().slice(nTyped).filter((t) => t.line.includes(text)).length, echoed: !!echoed }
  // 4. card: a permission menu in the pane -> chat:hookState with its options; answering presses the key in the pane
  mark = c.frames.length
  const nAns = Number(dx('cat /tmp/sim-out/answers.jsonl 2>/dev/null | wc -l').trim())
  const askedAt = now()
  dx('echo "ls /workspace" > ~/sim-ask')
  const card = await c.next((f) => f.type === 'chat:hookState' && f.data?.options?.some((o) => o.key === '1'), 15_000, mark)
  out.card = { ms: card ? card.at - askedAt : null, options: card?.data?.options?.map((o) => `${o.key}:${o.label}`) ?? null, source: card?.data?.source ?? null }
  if (card) {
    mark = c.frames.length
    c.send({ type: 'chat:permissionResponse', key: '1' })
    const ans = await c.next((f) => f.type === 'chat:permissionAnswered' || f.type === 'chat:error', 10_000, mark)
    await waitFor(() => Number(dx('cat /tmp/sim-out/answers.jsonl 2>/dev/null | wc -l').trim()) > nAns, { timeout: 5000, every: 250 })
    const answers = dx('cat /tmp/sim-out/answers.jsonl 2>/dev/null || true').split('\n').filter(Boolean).slice(nAns).map((l) => JSON.parse(l))
    out.answer = { frame: ans?.type ?? null, error: ans?.error, keysPressed: answers.map((a) => a.key) }
  }
  // 5. deregistered: chat:send is refused at once with the stopped message, nothing typed
  const dr = await api('POST', `/api/agents/${S.id}/deregister`, {})
  const stoppedText = `chat-stopped-${tag}`
  const nTyped2 = typed().length
  mark = c.frames.length
  const sentAt = now()
  c.send({ type: 'chat:send', message: stoppedText })
  const refused = await c.next((f) => f.type === 'chat:sendFailed' || f.type === 'chat:error' || f.type === 'chat:sent', 30_000, mark)
  await sleep(1500)
  out.stopped = { deregister: dr.status, frame: refused?.type ?? null, error: refused?.error ?? null, ms: refused ? refused.at - sentAt : null, typed: typed().slice(nTyped2).filter((t) => t.line.includes(stoppedText)).length }
  c.close()
  await wake(S.id) // back in service for the scenarios after this one
  const checks = {
    history: out.history.hasHello && out.history.hasReady,
    live: out.live.ms !== null && out.live.ms <= 5500,
    send: out.send.answer === 'chat:sent' && out.send.arrived === 1,
    card: !!out.card.options,
    answer: !!out.answer && out.answer.frame === 'chat:permissionAnswered' && out.answer.keysPressed.join() === '1',
    stopped: out.stopped.frame !== 'chat:sent' && /is stopped\. Wake it/.test(out.stopped.error || '') && out.stopped.ms !== null && out.stopped.ms < 2000 && out.stopped.typed === 0,
  }
  record('s8', 'Chat for a remote agent (F160): history, live lines, send, card, deregistered', {
    steps: 'fake claude writes ~/.claude/projects/-workspace/<uuid>.jsonl -> /term?chatOnly=1: chat:requestHistory; append a line; chat:send; ~/sim-ask shows a permission menu, chat:permissionResponse 1; POST deregister, chat:send',
    expected: 'history has the transcript lines; the appended line arrives as chat:messages within ~5 s; the send is typed once and chat:sent; the menu shows as a card and the answer presses 1 in the pane; while deregistered chat:send is refused at once with "is stopped. Wake it"',
    observed: JSON.stringify(out),
    pass: Object.values(checks).every(Boolean),
    evidence: `history ${out.history.count} messages (transcript lines ${checks.history ? 'present' : 'MISSING'}); live line after ${out.live.ms} ms; send -> ${out.send.answer}${out.send.error ? ' ' + out.send.error : ''}, typed ${out.send.arrived}x, echoed=${out.send.echoed}; card ${out.card.options ? 'after ' + out.card.ms + ' ms ' + JSON.stringify(out.card.options) : 'NONE'}; answer ${out.answer ? out.answer.frame + ', keys pressed ' + JSON.stringify(out.answer.keysPressed) : '-'}; deregistered send -> ${out.stopped.frame} in ${out.stopped.ms} ms ${JSON.stringify(out.stopped.error)}, typed ${out.stopped.typed}x; failed: ${Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(',') || 'none'}`,
    data: { out, checks, frames: c.frames.slice(0, 40).map((f) => framesText(f).slice(0, 400)) },
  })
}

scenarios.s9 = async (S) => {
  await ensureRunning(S)
  const winBefore = dx(`tmux display-message -p -t =${NAME}: '#{window_width}x#{window_height}'`).trim()
  const clientsBefore = dx(`tmux list-clients -t =${NAME} -F '#{client_pid} #{client_width}x#{client_height} #{client_flags}' 2>/dev/null || true`).trim()
  let clientsDuring = ''
  const p = openWs(`name=${NAME}&noResize=1&cols=50&rows=15`, { holdMs: 6000, send: [{ at: 500, frame: { type: 'resize', cols: 40, rows: 10 } }] })
  await sleep(3000)
  clientsDuring = dx(`tmux list-clients -t =${NAME} -F '#{client_pid} #{client_width}x#{client_height} #{client_flags}' 2>/dev/null || true`).trim()
  const winDuring = dx(`tmux display-message -p -t =${NAME}: '#{window_width}x#{window_height}'`).trim()
  const r = await p
  const winAfter = dx(`tmux display-message -p -t =${NAME}: '#{window_width}x#{window_height}'`).trim()
  // AI Maestro's own proxy frames (status, connected) come first; the agent server's first frame is the one to check
  const first = jsonFrames(r.frames).find((f) => f.type !== 'status' && f.type !== 'connected')
  const own = /ignore-size/.test(clientsDuring)
  record('s9', 'F156 /term?noResize=1 through AI Maestro', {
    steps: 'open /term?name=<agent>&noResize=1&cols=50&rows=15, send resize 40x10, list tmux clients and window size in the machine',
    expected: 'first frame fixed-size at the window size; an own ignore-size client; window size unchanged',
    observed: `first frames ${JSON.stringify(jsonFrames(r.frames).slice(0, 3))}; window ${winBefore} -> ${winDuring} -> ${winAfter}; clients before ${JSON.stringify(clientsBefore)} during ${JSON.stringify(clientsDuring)}; close ${JSON.stringify(r.closed)}`,
    pass: first?.type === 'fixed-size' && own && winBefore === winDuring && winDuring === winAfter,
    evidence: `first frame ${JSON.stringify(first)}; own ignore-size client=${own}; window ${winBefore} -> ${winDuring} -> ${winAfter}`,
    data: { frames: r.frames.slice(0, 5), clientsDuring },
  })
}

scenarios.s10 = async (S) => {
  await ensureRunning(S)
  await waitFor(async () => (await agentRecord(S.id))?.session === 'online', { timeout: 90_000, every: 2000 })
  docker('stop', '-t', '2', AGENT_C)
  const st = now()
  const samples = []
  let off = null
  while (now() - st < 200_000) {
    const r = await agentRecord(S.id)
    const a = await activityOf()
    samples.push({ s: Math.round((now() - st) / 1000), session: r.session, activity: a?.status ?? null })
    if (r.session !== 'online' && off === null) off = Math.round((now() - st) / 1000)
    if (off !== null && !a) break
    await sleep(5000)
  }
  const actGone = samples.find((x) => !x.activity)?.s ?? null
  docker('start', AGENT_C)
  record('s10', 'docker stop without deregister: time to offline', {
    steps: 'docker stop -> sample GET /api/agents and activity every 5 s',
    expected: 'offline within the 120 s heartbeat window (+ up to one 60 s beat already counted)',
    observed: JSON.stringify(samples),
    pass: off !== null && off <= 125,
    evidence: `session offline after ${off} s; activity entry gone after ${actGone} s`,
    data: samples,
  })
}

// ── Main ──
// Every scenario's latest result in out/ (a partial re-run keeps the others)
function report() {
  const order = Object.keys(scenarios).flatMap((k) => k === 's4' ? ['s4a', 's4b'] : [k])
  const all = fs.readdirSync(OUT).filter((f) => /^result-.*\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')))
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  const rows = all.map((r) => `| ${r.id} | ${r.title} | ${r.result} | ${String(r.evidence).replace(/\|/g, '\\|')} |`)
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(all, null, 2))
  fs.writeFileSync(path.join(OUT, 'report.md'), `| # | Scenario | Result | Evidence |\n|---|---|---|---|\n${rows.join('\n')}\n`)
}

if (process.argv[2] === 'report') { report(); process.exit(0) }
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios)
const S = await setup()
log(`agent ${S.id} (${S.address})`)
for (const id of wanted) {
  if (!scenarios[id]) { console.error(`unknown scenario ${id}`); continue }
  log(`── ${id}`)
  try { await scenarios[id](S) } catch (err) {
    record(id, 'error', { steps: '', expected: '', observed: String(err.stack || err), pass: false, evidence: `driver error: ${err.message}` })
    try { docker('unpause', AGENT_C) } catch { /* not paused */ }
  }
  report()
}
report()
log('done; see tests/remote-sim/out/report.md')
