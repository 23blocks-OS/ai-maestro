import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { credentialEnv, SECRET_VAR, loginReachable, headlessTokenFileAllowed } from '@/lib/agent-credential-env.mjs'
import { checkHeadlessTokenFile } from '@/services/doctor-checks'

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf-8')

describe('one credential mapping for every launch (lib/agent-credential-env.mjs)', () => {
  it('maps each kind to its variables, with the launcher marks and no value in the ref', () => {
    expect(credentialEnv({ kind: 'oauth-token', secret: 'ACME' }, ' t-1\n')).toEqual({ AIM_CREDENTIAL_VIA: 'oauth-token', AIM_CREDENTIAL_REF: 'ACME', CLAUDE_CODE_OAUTH_TOKEN: 't-1' })
    expect(credentialEnv({ kind: 'api-key', secret: 'K' }, 'sk')).toMatchObject({ ANTHROPIC_API_KEY: 'sk' })
    expect(credentialEnv({ kind: 'gateway', secret: 'G', baseUrl: 'https://gw.example.com', model: 'm' }, 'g')).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'g', ANTHROPIC_BASE_URL: 'https://gw.example.com', ANTHROPIC_MODEL: 'm' })
    expect(credentialEnv({ kind: 'config-dir', dir: '/x' })).toEqual({ AIM_CREDENTIAL_VIA: 'config-dir', AIM_CREDENTIAL_REF: '/x', CLAUDE_CONFIG_DIR: '/x' })
    expect(credentialEnv({ kind: 'oauth-token', secret: 'E' }, '  ')).toBeNull()
    expect(credentialEnv({ kind: 'gateway', secret: 'G' }, 'g')).toBeNull()
    expect(credentialEnv({ kind: 'host-login' })).toBeNull()
  })

  it('the terminal launchers set the same variable per kind', () => {
    const sh = read('scripts/aim-launch.sh')
    const win = read('scripts/windows/aim-launch.mjs')
    for (const [kind, v] of Object.entries(SECRET_VAR)) {
      expect(sh).toMatch(new RegExp(`${kind}\\)[^\\n]*var=${v}`))
      expect(win).toContain(v)
    }
    for (const src of [sh, win]) for (const v of ['AIM_CREDENTIAL_VIA', 'AIM_CREDENTIAL_REF', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'install-hooks.sh', 'sync-agent-skills.sh']) expect(src).toContain(v)
  })

  it('the login is in reach only in the macOS login session, or with a credentials file elsewhere', () => {
    expect(loginReachable({ platform: 'darwin', managerName: 'Aqua' })).toBe(true)
    expect(loginReachable({ platform: 'darwin', managerName: 'System' })).toBe(false)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
    expect(loginReachable({ platform: 'linux', home })).toBe(false)
    fs.mkdirSync(path.join(home, '.claude'))
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}')
    expect(loginReachable({ platform: 'linux', home })).toBe(true)
    expect(headlessTokenFileAllowed({}, () => true)).toBe(false)
    expect(headlessTokenFileAllowed({ AIMAESTRO_USE_TOKEN_FILE: '1' }, () => true)).toBe(true)
    expect(headlessTokenFileAllowed({}, () => false)).toBe(true)
  })

  it('the doctor warns about a leftover token file only when the login is in reach', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tok-')), 'claude-oauth-token')
    expect(checkHeadlessTokenFile(true, file).status).toBe('pass')
    fs.writeFileSync(file, 'x')
    const warn = checkHeadlessTokenFile(true, file)
    expect(warn.status).toBe('warn')
    expect(warn.hint).toContain(`rm ${file}`)
    expect(checkHeadlessTokenFile(false, file).status).toBe('pass')
  })
})
