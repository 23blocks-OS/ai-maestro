// B048: a create from another computer makes the folder on the host where the agent runs
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { createAgentFolder, expandHome } from '@/lib/agent-folder'

let home = ''
const realHome = process.env.HOME
beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aim-home-'))); process.env.HOME = home })
afterEach(() => { process.env.HOME = realHome; fs.rmSync(home, { recursive: true, force: true }) })

describe('createAgentFolder', () => {
  it('expands ~ with this host\'s home and writes the CLI\'s starter files', () => {
    const r = createAgentFolder('~/agents/checker', 'checker', 'messaging')
    expect(r).toEqual({ ok: true, dir: path.join(home, 'agents', 'checker') })
    const dir = path.join(home, 'agents', 'checker')
    expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toContain('**Agent:** checker')
    expect(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')).toContain('.env.local')
    const perms = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8')).permissions
    expect(perms.deny).toContain('Write')
    expect(perms.allow).toContain('Bash(amp-send.sh:*)')
  })

  it('refuses an existing folder, a relative path, a path outside home, /opt or /tmp, and an unknown profile', () => {
    fs.mkdirSync(path.join(home, 'taken'))
    expect(createAgentFolder('~/taken', 'a').ok).toBe(false)
    expect(createAgentFolder('agents/a', 'a').ok).toBe(false)
    expect(createAgentFolder('/etc/a', 'a').ok).toBe(false)
    expect(createAgentFolder(home, 'a').ok).toBe(false)
    expect(createAgentFolder('~/x', 'a', 'root').ok).toBe(false)
    expect(fs.existsSync(path.join(home, 'x'))).toBe(false)
  })

  it('expandHome leaves other paths alone', () => {
    expect(expandHome('~')).toBe(home)
    expect(expandHome('/srv/~x')).toBe('/srv/~x')
  })
})
