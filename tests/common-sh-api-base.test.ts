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
