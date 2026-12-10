/**
 * B048: an agent created on this host from another computer (aimaestro-agent.sh create with AIMAESTRO_API_BASE)
 * gets its folder and starter files here, where it runs, with this host's home for "~". The same files the CLI
 * writes for a local create (plugin src/scripts/agent-helper.sh create_project_template): keep the two in step.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'

export const PERMISSION_PROFILES = ['full', 'messaging'] as const
export type PermissionProfile = typeof PERMISSION_PROFILES[number]

const AMP = ['amp-inbox', 'amp-read', 'amp-reply', 'amp-send', 'amp-status']
const PERMISSIONS: Record<PermissionProfile, object> = {
  full: { allow: ['Bash(*)', 'Read(*)', 'Write(*)', 'Edit(*)', 'Glob(*)', 'Grep(*)', 'WebFetch(*)', 'WebSearch(*)', 'Task(*)'] },
  messaging: {
    allow: ['Read', 'Glob', 'Grep', ...AMP.map(a => `Bash(${a}.sh:*)`), ...AMP.map(a => `Bash(${a}:*)`)],
    deny: ['Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Task'],
  },
}

const GITIGNORE = `# OS
.DS_Store
Thumbs.db

# Editor
.vscode/
.idea/
*.swp
*.swo

# Dependencies
node_modules/
venv/
.venv/
__pycache__/

# Build
dist/
build/
*.egg-info/

# Logs
*.log
logs/

# Environment
.env
.env.local
`

/** "~" and "~/x" name this host's home: the caller's home on another computer means nothing here */
export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p
}

/** Make a NEW folder for the agent and write its starter files. Refuses a folder that exists, like the CLI */
export function createAgentFolder(input: string, name: string, profile: string = 'full'): { ok: true; dir: string } | { ok: false; error: string } {
  if (!(PERMISSION_PROFILES as readonly string[]).includes(profile)) return { ok: false, error: `permissions is one of ${PERMISSION_PROFILES.join(', ')}` }
  const raw = expandHome(String(input || '').trim())
  if (!path.isAbsolute(raw)) return { ok: false, error: `"${input}" is not a full path: start it with / or ~` }
  const dir = path.resolve(raw)
  const home = path.resolve(os.homedir())
  // The CLI's rule: under the home folder, /opt or /tmp, so a create cannot write starter files anywhere else
  if (![home, '/opt', '/tmp', '/private/tmp'].some(root => dir.startsWith(root + path.sep))) {
    return { ok: false, error: `The folder must be under ${home}, /opt or /tmp on this host` }
  }
  if (fs.existsSync(dir)) return { ok: false, error: `The folder ${dir} already exists on this host: use --force-folder to use it` }
  try {
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify({ permissions: PERMISSIONS[profile as PermissionProfile] }, null, 2) + '\n')
    const today = new Date().toISOString().slice(0, 10)
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), `# CLAUDE.md\n\n## Project Overview\n\n**Agent:** ${name}\n**Created:** ${today}\n\n## Development Commands\n\n\`\`\`bash\n# Add your common commands here\n\`\`\`\n\n## Architecture\n\n<!-- Describe key architecture decisions -->\n\n## Conventions\n\n<!-- Project-specific coding conventions -->\n`)
    fs.writeFileSync(path.join(dir, '.gitignore'), GITIGNORE)
  } catch (err) {
    return { ok: false, error: `Could not create ${dir}: ${(err as Error).message}` }
  }
  try { execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore', timeout: 10_000 }) } catch { /* non-fatal, as in the CLI */ }
  return { ok: true, dir }
}
