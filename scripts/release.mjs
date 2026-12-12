#!/usr/bin/env node
/**
 * Cut a release: bump the version once and move the changes/ notes of every merged PR into CHANGELOG.md.
 * PRs carry a changes/<branch>.md note and no version, so they never conflict and can merge in parallel.
 *   node scripts/release.mjs patch|minor|major|X.Y.Z
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ORDER = ['Added', 'Changed', 'Fixed', 'Removed', 'Security']

/** Merge notes ("### Heading" + lines) into one CHANGELOG section body, headings in Keep a Changelog order */
export function foldNotes(notes) {
  const by = new Map()
  for (const note of notes) {
    let heading = 'Changed'
    for (const line of note.split('\n')) {
      const h = line.match(/^###\s+(.+?)\s*$/)
      if (h) { heading = h[1]; continue }
      if (!line.trim()) continue // notes are bullet lists; blank lines would split them
      if (!by.has(heading)) by.set(heading, [])
      by.get(heading).push(line)
    }
  }
  const rank = (h) => (ORDER.indexOf(h) + 1) || ORDER.length + 1
  return [...by].sort(([a], [b]) => rank(a) - rank(b))
    .map(([h, lines]) => `### ${h}\n${lines.join('\n').replace(/\n+$/, '')}`).join('\n\n')
}

/** CHANGELOG text with the new version's section before the newest one */
export function addRelease(changelog, version, date, body) {
  const at = changelog.search(/^## \[/m)
  const section = `## [${version}] - ${date}\n\n${body}\n\n`
  return at < 0 ? `${changelog.replace(/\n*$/, '\n\n')}${section}` : changelog.slice(0, at) + section + changelog.slice(at)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dir = path.join(root, 'changes')
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.md') && f !== 'README.md').sort()
  if (!files.length) { console.error('Nothing to release: changes/ has no notes.'); process.exit(1) }
  const level = process.argv[2]
  if (!level) { console.error('Usage: node scripts/release.mjs patch|minor|major|X.Y.Z'); process.exit(1) }
  execFileSync(path.join(root, 'scripts', 'bump-version.sh'), [level], { stdio: 'inherit' })
  // A warning, never a stop: the agent-container tmux pin should follow the newest tmux release
  if (spawnSync(process.execPath, [path.join(root, 'scripts', 'check-tmux-latest.mjs'), '--strict'], { stdio: 'inherit' }).status !== 0) {
    console.warn('WARNING: agent-container/Dockerfile pins an older tmux than the newest release (see above).')
  }
  const version = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8')).version
  const body = foldNotes(files.map(f => fs.readFileSync(path.join(dir, f), 'utf8')))
  const p = path.join(root, 'CHANGELOG.md')
  fs.writeFileSync(p, addRelease(fs.readFileSync(p, 'utf8'), version, new Date().toISOString().slice(0, 10), body))
  for (const f of files) fs.rmSync(path.join(dir, f))
  console.log(`\n${version}: ${files.length} notes moved into CHANGELOG.md. Next: commit "Release v${version}", PR, merge on green CI, then\n  gh release create v${version} --target <merge sha>`)
}
