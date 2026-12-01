import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'

// The updater builds into .next-build and swaps it in only when the build passed,
// so a failed build never replaces the .next the running server reads.
const script = fs.readFileSync(path.join(__dirname, '..', 'update-aimaestro.sh'), 'utf-8')
const swap = script.split('\n').find(l => l.includes('mv .next-build .next'))!.trim()

describe('update-aimaestro.sh builds aside', () => {
  it('builds into the side folder', () => {
    expect(script).toMatch(/AIM_NEXT_DIST_DIR=\.next-build yarn build/)
    expect(fs.readFileSync(path.join(__dirname, '..', 'next.config.js'), 'utf-8')).toMatch(/distDir: process\.env\.AIM_NEXT_DIST_DIR \|\| '\.next'/)
  })

  it('swaps the new build in and removes the old one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-swap-'))
    fs.mkdirSync(path.join(dir, '.next')); fs.writeFileSync(path.join(dir, '.next', 'old'), '')
    fs.mkdirSync(path.join(dir, '.next-build')); fs.writeFileSync(path.join(dir, '.next-build', 'new'), '')
    execFileSync('bash', ['-c', swap], { cwd: dir })
    expect(fs.readdirSync(path.join(dir, '.next'))).toEqual(['new'])
    expect(fs.existsSync(path.join(dir, '.next-build'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.next.prev'))).toBe(false)
  })

  it('works on a first install with no .next yet', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aim-swap-'))
    fs.mkdirSync(path.join(dir, '.next-build'))
    execFileSync('bash', ['-c', swap], { cwd: dir })
    expect(fs.existsSync(path.join(dir, '.next'))).toBe(true)
  })

  it('drops a failed build and keeps the running one', () => {
    expect(script).toMatch(/build_rc=\$\?\n\s+rm -rf \.next-build/)
  })
})
