// The running fake program: a prompt-like line, and every line typed into it logged (to see what reaches the pane)
const fs = require('fs')
const prog = process.argv[2]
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
