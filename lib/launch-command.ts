/**
 * The command that starts an agent's program, built in ONE place for waking an agent and for creating one.
 *
 * Creating an agent used to launch a bare `claude` (no permission mode, no channels, no scrollback fix, no
 * telemetry) while a later wake built the full command, so a new agent behaved differently until its first
 * wake. Both now call this. Pure apart from reading the environment, which is passed in so tests can pin it.
 */
import { PERMISSION_MODE_TO_CLI, type AgentPermissionMode } from '@/types/agent'
import type { ProgramKind } from '@/lib/program-names'
import { sanitizeLaunchOptions, launchOptionArgs, grokPermissionFlags, copilotPermissionFlags, codexPermissionFlags } from '@/lib/launch-options'
import { claudeSessionNameFlag } from '@/lib/claude-session-name'
import { claudeTelemetryEnvPrefix } from '@/lib/claude-telemetry'
import { credentialLaunchPrefix, credentialLaunchPrefixPowerShell } from '@/lib/agent-credential'
import type { AgentCredential } from '@/types/agent'
import { commandWords, envPrefix, paneShell, type PaneShell } from '@/lib/pane-shell'

/** Arguments typed by a person (the agent's "extra arguments"): only characters that cannot end a shell word. */
export function sanitizeProgramArgs(args: string): string {
  return args.replace(/[^a-zA-Z0-9\s\-_.=/:,~@]/g, '').trim()
}

export interface LaunchCommandInput {
  /** The resolved start command (`claude`, `grok`, a wrapper path...). */
  command: string
  kind: ProgramKind | null
  agentName: string
  /** The agent's extra arguments (sanitised here). */
  programArgs?: string
  /** The agent's stored model; a model among the launch options replaces it. */
  model?: string
  permissionMode?: AgentPermissionMode | string | null
  /** The tool's declared launch choices (lib/launch-options); validated here. */
  launchOptions?: unknown
  /** Claude Code: resume this conversation (the agent's own, checked by the caller) */
  resumeSessionId?: string
  /** Which account or key the agent uses (#65); applied by `launcher` (scripts/aim-launch.sh). Claude Code only. */
  credential?: AgentCredential | null
  launcher?: string
  env?: NodeJS.ProcessEnv
  /** The pane's shell (lib/pane-shell); PowerShell on native Windows. Defaults to this platform's. */
  shell?: PaneShell
}

/** The model a start uses: one chosen among the launch options, else the agent's stored one. */
export function launchModel(kind: ProgramKind | null, launchOptions: unknown, stored?: string): string | undefined {
  const options = sanitizeLaunchOptions(kind, launchOptions)
  const chosen = typeof options.model === 'string' ? options.model : stored
  // Older agent records hold "Claude" as their model, the product's name and not a model; Claude Code now refuses
  // `--model Claude` ("There's an issue with the selected model"), so it means "the tool's own default"
  return chosen && chosen.trim().toLowerCase() !== 'claude' ? chosen : undefined
}

/**
 * What a streaming (Agent SDK) start uses, from the same settings the terminal start reads: the model (launch
 * options, the stored model, else a --model in the extra arguments) and the permission mode. A stream ran on the
 * default model and the "default" permission mode whatever the agent was set to.
 */
export function streamLaunchSettings(agent: { model?: string; launchOptions?: unknown; programArgs?: string; permissionMode?: string | null } | null | undefined): { model?: string; permissionMode: string } {
  const fromArgs = agent?.programArgs?.match(/(?:^|\s)--model(?:=|\s+)(\S+)/)?.[1]
  const model = launchModel('claude', agent?.launchOptions, agent?.model) ?? launchModel('claude', undefined, fromArgs)
  const permissionMode = PERMISSION_MODE_TO_CLI[(agent?.permissionMode || 'supervised') as AgentPermissionMode] || 'default'
  return { ...(model && { model }), permissionMode }
}

export function buildLaunchCommand(input: LaunchCommandInput): string {
  const env = input.env ?? process.env
  const shell = input.shell ?? paneShell()
  const kind = input.kind
  let full = input.command

  const options = sanitizeLaunchOptions(kind, input.launchOptions)
  const model = launchModel(kind, input.launchOptions, input.model)

  if (input.programArgs) {
    let args = sanitizeProgramArgs(input.programArgs)
    // One --model only (B039): when the model is chosen, a --model in the extra arguments would be a second, silent winner
    if (args && model) args = args.replace(/(^|\s)--model(=|\s+)\S+/g, ' ').replace(/\s+/g, ' ').trim()
    if (args) full = `${full} ${args}`
  }

  if (model) full = `${full} --model ${model}`

  // Grok Build, Copilot CLI and Codex have their own permission flags. None of the Claude-only additions below apply.
  if (kind === 'grok') {
    const flags = grokPermissionFlags(input.permissionMode)
    if (flags) full = `${full} ${flags}`
  }
  if (kind === 'copilot') {
    const flags = copilotPermissionFlags(input.permissionMode)
    if (flags) full = `${full} ${flags}`
  }

  if (kind === 'codex') {
    const flags = codexPermissionFlags(input.permissionMode)
    if (flags) full = `${full} ${flags}`
  }

  // The tool's declared choices (continue, effort, extra folder...). Claude Code has only the model.
  if (kind !== 'claude') {
    const args = launchOptionArgs(kind, options)
    if (args.length > 0) full = `${full} ${args.join(' ')}`
  }

  // Keyed off the resolved KIND, not the literal command, so a wrapper named claude-sandboxed.sh still gets
  // Claude Code's flags: losing --permission-mode on a sandboxed agent would be a silent downgrade.
  if (kind === 'claude') {
    const mode = (input.permissionMode || 'supervised') as AgentPermissionMode
    if (mode !== 'supervised') {
      const cli = PERMISSION_MODE_TO_CLI[mode]
      if (cli) full = `${full} --permission-mode ${cli}`
    }

    if (input.resumeSessionId && /^[A-Za-z0-9-]+$/.test(input.resumeSessionId)) full = `${full} --resume ${input.resumeSessionId}`

    // Claude Code's native session name (opt-in via AIMAESTRO_SESSION_NAME).
    full = `${full}${claudeSessionNameFlag(input.agentName, 'claude')}`

    // Channels: reliable idle-agent wake via MCP turn-injection. Off until AIMAESTRO_CHANNEL_FLAG is set.
    if (env.AIMAESTRO_CHANNEL_FLAG) full = `${full} ${env.AIMAESTRO_CHANNEL_FLAG}`
  }

  // The words so far are written for POSIX; PowerShell needs some of them quoted (F041)
  full = commandWords(shell, full)

  if (kind === 'claude') {
    // Inline renderer so terminal SCROLLBACK works (the fullscreen renderer keeps no tmux history).
    let prefix = ''
    if (env.AIMAESTRO_KEEP_ALT_SCREEN !== 'true') {
      prefix = shell === 'powershell' ? envPrefix(shell, { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' }) : 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1 '
    }

    // Opt-in OTLP telemetry env prefix (off by default).
    prefix = `${claudeTelemetryEnvPrefix('claude', shell)}${prefix}`

    if (shell === 'powershell') {
      // PowerShell (native Windows, F041): the variables are set first, then scripts/windows/aim-launch.mjs reads the
      // secret from the vault and runs the program with all of them
      full = `${prefix}${input.launcher ? credentialLaunchPrefixPowerShell(input.credential, input.launcher) : ''}${full}`
    } else {
      full = `${prefix}${full}`
      // The credential profile goes outermost: the launcher reads the secret from the vault and runs all of the above
      if (input.launcher) full = `${credentialLaunchPrefix(input.credential, input.launcher)}${full}`
    }
  }

  return full
}
