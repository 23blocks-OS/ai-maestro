#!/usr/bin/env node
/**
 * Is our tmux the newest release? Prints the newest tmux release (GitHub), the version agent-container/Dockerfile
 * pins (ARG TMUX_VERSION) and the local `tmux -V`. scripts/release.mjs runs it so every release says when the pin is
 * behind; update-aimaestro.sh runs it so every host says where it stands.
 *   node scripts/check-tmux-latest.mjs [--strict]   (--strict: exit 1 when the pin is behind the newest release)
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/** -1, 0 or 1 for tmux versions like 3.8, 3.8a, 3.10, next-3.9 (numbers compare as numbers, then the letter) */
export function compareTmux(a, b) {
  const parse = (v) => {
    const m = String(v).trim().replace(/^tmux\s+/, '').replace(/^next-/, '').match(/^(\d+)\.(\d+)([a-z]*)/)
    return m ? [Number(m[1]), Number(m[2]), m[3]] : [0, 0, '']
  }
  const [x, y] = [parse(a), parse(b)]
  for (let i = 0; i < 2; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return x[2] === y[2] ? 0 : x[2] < y[2] ? -1 : 1
}

/** The ARG TMUX_VERSION default in a Dockerfile's text, or null */
export function readPin(dockerfile) {
  return dockerfile.match(/^\s*ARG\s+TMUX_VERSION=(\S+)/m)?.[1] ?? null
}

async function latestRelease() {
  try {
    const res = await fetch('https://api.github.com/repos/tmux/tmux/releases/latest', {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'check-tmux-latest' },
      signal: AbortSignal.timeout(5000),
    })
    return res.ok ? (await res.json()).tag_name : null
  } catch { return null } // offline or rate-limited: say so, do not fail
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const pin = readPin(fs.readFileSync(path.join(root, 'agent-container', 'Dockerfile'), 'utf8'))
  let local = null
  try { local = execFileSync('tmux', ['-V'], { encoding: 'utf8', timeout: 3000 }).trim().replace(/^tmux\s+/, '') } catch { /* no tmux here */ }
  const latest = await latestRelease()
  const mark = (v) => (!v || !latest ? '' : compareTmux(v, latest) < 0 ? `  (behind ${latest})` : '')
  console.log(`tmux newest release: ${latest || 'unknown (GitHub not reachable)'}`)
  console.log(`tmux agent-container pin: ${pin || 'none found'}${mark(pin)}`)
  console.log(`tmux on this machine: ${local || 'not installed'}${mark(local)}`)
  if (pin && latest && compareTmux(pin, latest) < 0) {
    console.log(`Update ARG TMUX_VERSION and TMUX_SHA256 in agent-container/Dockerfile to ${latest}.`)
    if (process.argv.includes('--strict')) process.exit(1)
  }
}
