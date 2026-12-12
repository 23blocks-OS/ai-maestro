// The running fake program: a prompt-like line, and every line typed into it logged (to see what reaches the pane)
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const prog = process.argv[2]
const stateDir = path.join(process.env.HOME, '.aimaestro', 'chat-state')
const stateFile = path.join(stateDir, crypto.createHash('sha256').update(process.cwd()).digest('hex').slice(0, 16) + '.json')
// Like the Claude Code hook: a state file saying what the program waits for, so the agent server reports it (F151, F160)
function writeState(extra) {
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(stateFile, JSON.stringify({ pid: process.pid, status: 'idle', updatedAt: new Date().toISOString(), cwd: process.cwd(), ...extra }))
  } catch {}
}
writeState()

// Like Claude Code: a new conversation per start, ~/.claude/projects/<cwd, every non-alphanumeric as ->/<uuid>.jsonl,
// in Claude Code's own line shape (lib/chat-transcript.mjs parses it)
const sessionId = crypto.randomUUID()
const transcript = prog === 'claude' ? path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl') : null
let parentUuid = null
function line(type, message) {
  const uuid = crypto.randomUUID()
  const rec = { parentUuid, isSidechain: false, userType: 'external', cwd: process.cwd(), sessionId, version: '2.1.0', gitBranch: '', type, message, uuid, timestamp: new Date().toISOString() }
  if (type === 'assistant') rec.requestId = 'req_sim' + uuid.slice(0, 8)
  parentUuid = uuid
  return JSON.stringify(rec) + '\n'
}
const userLine = (text) => line('user', { role: 'user', content: text })
const assistantLine = (text) => line('assistant', {
  id: 'msg_sim' + crypto.randomBytes(6).toString('hex'), type: 'message', role: 'assistant', model: 'claude-sonnet-4-5',
  content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 12, output_tokens: 8 },
})
if (transcript) {
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  fs.appendFileSync(transcript, userLine('sim: hello from the simulation') + assistantLine(`sim: ready, pid ${process.pid}`))
}

process.stdout.write(`\n${prog} (simulated) ready. pid ${process.pid}\n> `)
let buf = ''
let menu = false
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  // A permission menu takes one key, as Claude Code's does (raw mode only while it shows)
  if (menu) {
    const key = d[0]
    if (!/[1-3]/.test(key)) return
    menu = false
    process.stdin.setRawMode?.(false)
    fs.appendFileSync('/tmp/sim-out/answers.jsonl', JSON.stringify({ at: new Date().toISOString(), pid: process.pid, key }) + '\n')
    writeState()
    process.stdout.write(`\n[answered] ${key}\n> `)
    return
  }
  buf += d
  let i
  while ((i = buf.search(/[\r\n]/)) >= 0) {
    const text = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!text) continue
    fs.appendFileSync('/tmp/sim-out/typed.jsonl', JSON.stringify({ at: new Date().toISOString(), pid: process.pid, line: text }) + '\n')
    if (transcript) fs.appendFileSync(transcript, userLine(text) + assistantLine(`sim: got "${text}"`))
    process.stdout.write(`\n[got] ${text}\n> `)
  }
})
process.stdin.resume()

// ~/sim-ask (written by the driver) shows a Claude Code permission menu and writes the state its permission prompt hook writes
setInterval(() => {
  const ask = path.join(process.env.HOME, 'sim-ask')
  if (menu || !fs.existsSync(ask)) return
  const cmd = fs.readFileSync(ask, 'utf8').trim() || 'ls /workspace'
  fs.rmSync(ask, { force: true })
  menu = true
  process.stdin.setRawMode?.(true)
  writeState({ status: 'waiting_for_input', message: 'Claude needs your permission to use Bash', notificationType: 'permission_prompt' })
  process.stdout.write([
    '', '', ' Bash command', '', `   ${cmd}`, '   List files', '',
    ' Do you want to proceed?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for ls commands in /workspace", '   3. No, and tell Claude what to do differently (esc)', '',
    ' esc to cancel', '',
  ].join('\n'))
}, 300)
