/**
 * The files AI Maestro may read for an agent: its own folder, and conversation files.
 * A path in a request is only ever a choice inside these, never the thing to read
 * (docs/design/agent-creation-and-member-access.md, section 4).
 */
import fs from 'fs'
import path from 'path'
import { getAgent } from '@/lib/agent-registry'
import { isRemoteDeployment } from '@/lib/agent-runtime-kind.mjs'

const real = (p: string): string | null => { try { return fs.realpathSync(p) } catch { return null } }
const within = (root: string, p: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

/** The files whose real place is inside `root`: a link that points out of it is left out */
export function filesInside(root: string, files: string[]): string[] {
  const top = real(root)
  return top ? files.filter(f => { const r = real(path.resolve(root, f)); return r !== null && within(top, r) }) : []
}

/** The folder to index for an agent: its own, or `asked` when that is a folder inside it */
export function agentFolder(agentId: string, asked?: unknown): { dir: string } | { error: string } {
  const agent = getAgent(agentId)
  if (!agent) return { error: 'Unknown agent' }
  if (isRemoteDeployment(agent)) return { error: 'This agent works on its own machine: its files are not on this computer' }
  const own = agent.workingDirectory || agent.sessions?.[0]?.workingDirectory || agent.preferences?.defaultWorkingDirectory
  if (!own) return { error: 'The agent has no folder' }
  if (asked === undefined || asked === null || asked === '') return { dir: own }
  if (typeof asked !== 'string' || !path.isAbsolute(asked)) return { error: 'projectPath must be an absolute path' }
  return filesInside(own, [asked]).length ? { dir: asked } : { error: "Only the agent's own folder can be indexed" }
}

/**
 * True for a conversation file of an agent program.
 * shortcut: judged by its real name and folder (Claude Code projects, Codex, Copilot and Grok sessions), because their
 * homes can be moved per agent. Tie it to the agent's own homes if a secret is ever kept in such a file.
 */
export function isConversationFile(file: unknown): file is string {
  const r = typeof file === 'string' && path.isAbsolute(file) ? real(file) : null
  return r !== null && r.endsWith('.jsonl') && /[\\/](projects|sessions|session-state)[\\/]/.test(r)
}
