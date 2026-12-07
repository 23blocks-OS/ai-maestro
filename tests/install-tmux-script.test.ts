// scripts/install-tmux.sh --check: which tmux versions need an update (a fake tmux on PATH; nothing is installed)
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const check = (version: string) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'faketmux-'))
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\necho "tmux ${version}"\n`, { mode: 0o755 })
  return spawnSync('bash', ['scripts/install-tmux.sh', '--check'], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }).status
}

describe('install-tmux.sh --check', () => {
  it('older than 3.8 needs an update; 3.8, 3.10 and a development build do not', () => {
    for (const v of ['3.4', '3.5a', '3.6a']) expect(check(v), v).toBe(1)
    for (const v of ['3.8', '3.8a', '3.10', 'next-3.9']) expect(check(v), v).toBe(0)
  })
})
