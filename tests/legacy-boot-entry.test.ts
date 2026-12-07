/**
 * A 2025 system-level boot entry (com.aimaestro.pm2) starts pm2 before anyone logs in. AI Maestro then cannot read the
 * Keychain, so after a restart every vault secret looks missing (2026-11-30). The doctor and the updater say how to remove it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { checkLegacyBootEntry } from '@/services/doctor-checks'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-'))
const plist = path.join(dir, 'com.aimaestro.pm2.plist')

describe('legacy boot entry', () => {
  it('passes when the entry is absent, or off macOS', () => {
    expect(checkLegacyBootEntry('darwin', plist).status).toBe('pass')
    fs.writeFileSync(plist, '<plist/>')
    expect(checkLegacyBootEntry('linux', plist).status).toBe('pass')
  })

  it('warns on macOS when it is there, with the command that removes it', () => {
    fs.writeFileSync(plist, '<plist/>')
    const c = checkLegacyBootEntry('darwin', plist)
    expect(c.status).toBe('warn')
    expect(c.hint).toContain(`sudo launchctl bootout system/com.aimaestro.pm2; sudo rm ${plist}`)
  })

  it('the updater prints the same warning (its block, run on its own)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'update-aimaestro.sh'), 'utf8')
    const block = src.slice(src.indexOf('LEGACY_BOOT_PLIST='), src.indexOf('# Report accumulated warnings'))
    const script = `print_warning() { echo "WARN $1"; }\nVERIFICATION_WARNINGS=false\nuname() { echo Darwin; }\n${block}\necho "flag=$VERIFICATION_WARNINGS"`
    fs.writeFileSync(plist, '<plist/>')
    const out = execFileSync('/bin/bash', ['-c', script], { env: { ...process.env, AIM_LEGACY_BOOT_PLIST: plist }, encoding: 'utf8' })
    expect(out).toContain('WARN An old boot entry')
    expect(out).toContain(`sudo rm ${plist}`)
    expect(out).toContain('flag=true')
    fs.rmSync(plist)
    expect(execFileSync('/bin/bash', ['-c', script], { env: { ...process.env, AIM_LEGACY_BOOT_PLIST: plist }, encoding: 'utf8' })).toBe('flag=false\n')
  })
})
