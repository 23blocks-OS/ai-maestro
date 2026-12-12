// The running fake program: a prompt-like line, and every line typed into it logged (to see what reaches the pane)
const fs = require('fs')
const prog = process.argv[2]
// Like the Claude Code hook: a state file saying the program waits at its prompt, so the agent server reports 'idle' (F151)
try {
  const dir = require('path').join(process.env.HOME, '.aimaestro', 'chat-state')
  fs.mkdirSync(dir, { recursive: true })
  const name = require('crypto').createHash('sha256').update(process.cwd()).digest('hex').slice(0, 16)
  fs.writeFileSync(require('path').join(dir, name + '.json'), JSON.stringify({ pid: process.pid, status: 'idle', updatedAt: new Date().toISOString(), cwd: process.cwd() }))
} catch {}
process.stdout.write(`\n${prog} (simulated) ready. pid ${process.pid}\n> `)
let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.search(/[\r\n]/)) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line) continue
    fs.appendFileSync('/tmp/sim-out/typed.jsonl', JSON.stringify({ at: new Date().toISOString(), pid: process.pid, line }) + '\n')
    process.stdout.write(`\n[got] ${line}\n> `)
  }
})
process.stdin.resume()
setInterval(() => {}, 1 << 30)
