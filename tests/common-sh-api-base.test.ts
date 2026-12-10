import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'child_process'
import path from 'path'
import fs from 'fs'
import os from 'os'

// B047: on a host with an access token, the CLI called its own server by its mesh (Tailscale) URL, which
// counts as a remote caller, and got 401. get_api_base must use loopback when the server answers there.
const common = path.join(__dirname, '../scripts/shell-helpers/common.sh')
const haveJq = (() => { try { execFileSync('jq', ['--version']); return true } catch { return false } })()

let dir = ''
const run = (curlBody: string | null, env: Record<string, string> = {}) => {
  // A fake curl: prints the identity answer, or fails like a server that is down
  fs.writeFileSync(path.join(dir, 'bin', 'curl'), curlBody === null ? '#!/bin/sh\nexit 7\n' : `#!/bin/sh\ncat <<'J'\n${curlBody}\nJ\n`, { mode: 0o755 })
  return execFileSync('bash', ['-c', `source "${common}"; get_api_base`], {
    env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir, ...env },
  }).toString().trim()
}

describe.skipIf(!haveJq)('get_api_base (B047)', () => {
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-base-'))
    fs.mkdirSync(path.join(dir, 'bin'))
    fs.mkdirSync(path.join(dir, '.aimaestro'))
    fs.writeFileSync(path.join(dir, '.aimaestro', 'hosts.json'), JSON.stringify({ hosts: [{ id: 'acme-mini', type: 'local', url: 'http://100.64.0.9:23000', enabled: true }] }))
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('uses loopback when the local server answers there', () => {
    expect(run('{"host":{"id":"acme-mini","url":"http://100.64.0.9:23000"}}')).toBe('http://127.0.0.1:23000')
  })
  it('falls back to the mesh URL from hosts.json when loopback does not answer', () => {
    expect(run(null)).toBe('http://100.64.0.9:23000')
  })
  it('AIMAESTRO_API_BASE still wins', () => {
    expect(run('{"host":{"id":"acme-mini","url":"http://100.64.0.9:23000"}}', { AIMAESTRO_API_BASE: 'http://10.0.0.5:23000' })).toBe('http://10.0.0.5:23000')
  })
})

describe.skipIf(!haveJq || process.platform === 'win32')('curl carries the token of the host it calls (B047)', () => {
  let home = ''
  const TOKEN = 'a"b\\c$d'
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'curl-token-'))
    fs.mkdirSync(path.join(home, 'bin'))
    fs.mkdirSync(path.join(home, '.aimaestro'))
    fs.writeFileSync(path.join(home, '.aimaestro', 'hosts.json'), JSON.stringify({ hosts: [
      { id: 'acme', url: 'http://100.64.0.2:23000/', token: TOKEN }, { id: 'open', url: 'http://100.64.0.3:23000' }, { id: 'off', url: 'http://100.64.0.4:23000', token: 'x', enabled: false }] }))
    // A fake curl: its arguments, then the config file it was given
    fs.writeFileSync(path.join(home, 'bin', 'curl'), '#!/bin/bash\necho "ARGS $*"\n[ "$1" = -K ] && cat "$2"\nexit 0\n', { mode: 0o755 })
  })
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }))
  const call = (...args: string[]) => execFileSync('bash', ['-c', `source "${common}"; curl "$@"`, 'bash', ...args], { env: { PATH: `${path.join(home, 'bin')}:${process.env.PATH}`, HOME: home } }).toString()

  it('for that host only, quoted for the curl config file, and never among the arguments', () => {
    const out = call('-s', 'http://100.64.0.2:23000/api/agents')
    expect(out).toContain('header = "Authorization: Bearer a\\"b\\\\c$d"')
    expect(out.split('\n')[0]).not.toContain('Bearer')
    expect(out).toContain('-s http://100.64.0.2:23000/api/agents')
  })
  it('not for a host without one, a disabled host, loopback, or an address that only starts the same', () => {
    for (const u of ['http://100.64.0.3:23000/api', 'http://100.64.0.4:23000/api', 'http://127.0.0.1:23000/api', 'http://100.64.0.2:23000@evil.example/', 'http://100.64.0.2:230001/']) expect(call(u), u).not.toContain('Bearer')
  })
})
