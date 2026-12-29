/**
 * Resolving an agent's configured `program` to the command that actually runs.
 *
 * Two things were wrong with the ladder this replaces.
 *
 * 1. It was a closed whitelist of names, so `program` could never point at a
 *    wrapper script. An agent that reads untrusted external mail and must run
 *    inside `sandbox-exec` had no way to say so. The workaround in the field was
 *    to wake with `startProgram:false` and launch the wrapped program by hand —
 *    which works right up until the next ordinary wake starts the program
 *    UNSANDBOXED, with nothing to warn anyone. A detector was built because a
 *    preventer could not be.
 *
 * 2. Its fallback was `return 'claude'`. Any value it did not recognise silently
 *    became plain Claude Code. That is the worst possible default for the case
 *    above: the one configuration that must not launch bare is exactly the one
 *    an unrecognised name produced.
 *
 * So: wrappers are first-class, and an unresolvable program is an error that
 * refuses to launch rather than a guess that launches the wrong thing.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { PERMISSION_MODE_TO_CLI, type AgentPermissionMode } from '@/types/agent'

import { matchProgramName, isNoProgramName, looksLikeProgramPath, type ProgramKind } from '@/lib/program-names'
export type { ProgramKind } from '@/lib/program-names'

export interface ResolvedProgram {
  /** Shell-ready command to launch, or null if it could not be resolved. */
  command: string | null
  /**
   * What the command behaves like. Drives claude-specific flags
   * (--permission-mode, telemetry env, --channels), which a wrapper around
   * Claude Code still wants.
   */
  kind: ProgramKind | null
  /** Why it could not be resolved. Present iff command is null. */
  error?: string
}

/** Characters that would let a `program` value break out of the launch command. */
const SHELL_METACHARACTERS = /[;&|`$(){}<>\n\r'"\\*?[\]!#~]/

function expandHome(p: string): string {
  return p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p
}

/** Scripts the owner allows as a program, from the server's environment only: no API can add one */
function allowedPrograms(): string[] {
  return (process.env.AIMAESTRO_ALLOWED_PROGRAMS || '').split(path.delimiter).map(p => expandHome(p.trim())).filter(Boolean)
}

/**
 * Resolve a wrapper path.
 *
 * Deliberately strict: it must be an absolute (or ~-rooted) path to a file that
 * exists and is executable, with no shell metacharacters. `program` is written
 * into a shell command line, so anything looser is a command-injection hole,
 * and a wrapper that is missing or non-executable must fail loudly here rather
 * than at wake time inside a tmux pane nobody is watching.
 */
function resolveWrapper(program: string): ResolvedProgram {
  if (SHELL_METACHARACTERS.test(program)) {
    return { command: null, kind: null, error: `program path contains shell metacharacters: ${program}` }
  }
  if (/\s/.test(program)) {
    return { command: null, kind: null, error: `program path contains whitespace: ${program}` }
  }
  if (program.startsWith('./')) {
    return {
      command: null,
      kind: null,
      error: `program path must be absolute (or ~/-rooted); relative paths depend on the launch cwd: ${program}`,
    }
  }

  const resolved = expandHome(program)
  if (!allowedPrograms().includes(resolved)) {
    return { command: null, kind: null, error: `program path is not on this computer's list (AIMAESTRO_ALLOWED_PROGRAMS): ${resolved}` }
  }
  try {
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) {
      return { command: null, kind: null, error: `program path is not a file: ${resolved}` }
    }
    fs.accessSync(resolved, fs.constants.X_OK)
  } catch {
    return { command: null, kind: null, error: `program path is missing or not executable: ${resolved}` }
  }

  // A wrapper around Claude Code still wants Claude's flags. Naming is the
  // signal, matching how the bare names below are matched: call it
  // `claude-sandboxed.sh` and it is treated as claude.
  const base = path.basename(resolved).toLowerCase()
  const kind: ProgramKind = base.includes('claude') ? 'claude' : 'wrapper'
  return { command: resolved, kind }
}

/**
 * Resolve `program` to a launchable command.
 *
 * Returns `{ command: null, error }` for anything unresolvable. Callers must
 * NOT substitute a default — that was the old bug.
 */
export function resolveProgramCommand(program: string): ResolvedProgram {
  const p = (program || '').trim()
  if (!p) return { command: null, kind: null, error: 'no program configured' }

  if (looksLikeProgramPath(p)) return resolveWrapper(p)

  const matched = matchProgramName(p)
  if (matched) return matched

  return {
    command: null,
    kind: null,
    error:
      `unrecognised program "${p}". Use a known name (claude, codex, cursor, gemini, ` +
      `opencode, openclaw, grok, pi, copilot).`,
  }
}

/** Why an agent may not be given this program, or null. Nothing given means the default, Claude Code */
export function programProblem(program: unknown): string | null {
  if (program === undefined || program === null || program === '') return null
  if (typeof program !== 'string') return 'program must be the name of a known program'
  if (isNoProgramName(program)) return 'an agent needs a program: a plain terminal is not an agent'
  if (!looksLikeProgramPath(program.trim()) && !/^[\w .-]{1,60}$/.test(program)) return 'program must be the name of a known program'
  return resolveProgramCommand(program).error ?? null
}

/** True for the two values that mean "give me a shell, launch nothing". */
export function isNoProgram(program: string): boolean {
  return isNoProgramName(program)
}

// Grok Build and Copilot CLI permission flags live in lib/launch-options (browser-safe, shared with the wake dialog).
export { grokPermissionFlags, copilotPermissionFlags } from '@/lib/launch-options'
