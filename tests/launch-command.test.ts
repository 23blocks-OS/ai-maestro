import { describe, it, expect } from 'vitest'
import { buildLaunchCommand, sanitizeProgramArgs, launchParts } from '@/lib/launch-command'

// The pane's shell is pinned: the default follows the platform (PowerShell on native Windows, F041)
const base = { agentName: 'aria', env: {} as NodeJS.ProcessEnv, shell: 'posix' as const }
const CLAUDE_PREFIX = 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1 '

describe('buildLaunchCommand: Claude Code', () => {
  it('a plain supervised launch gets only the scrollback fix', () => {
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude' })).toBe(`${CLAUDE_PREFIX}claude`)
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', permissionMode: 'supervised' })).toBe(`${CLAUDE_PREFIX}claude`)
  })

  it('maps every other mode to Claude\'s own --permission-mode', () => {
    const cases: Record<string, string> = { planOnly: 'plan', trustEdits: 'acceptEdits', smartAuto: 'auto', fullAutonomy: 'bypassPermissions' }
    for (const [mode, cli] of Object.entries(cases)) {
      expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', permissionMode: mode })).toBe(`${CLAUDE_PREFIX}claude --permission-mode ${cli}`)
    }
  })

  it('orders extra arguments, model, mode, then the channel flag', () => {
    expect(buildLaunchCommand({
      ...base, command: 'claude', kind: 'claude', programArgs: '--chrome', model: 'opus', permissionMode: 'trustEdits',
      env: { AIMAESTRO_CHANNEL_FLAG: '--channels plugin:amp@x' },
    })).toBe(`${CLAUDE_PREFIX}claude --chrome --model opus --permission-mode acceptEdits --channels plugin:amp@x`)
  })

  it('the old "Claude" model value means the default: Claude Code refuses --model Claude (2026-11-30)', () => {
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', model: 'Claude' })).toBe(`${CLAUDE_PREFIX}claude`)
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', model: 'claude', permissionMode: 'fullAutonomy' }))
      .toBe(`${CLAUDE_PREFIX}claude --permission-mode bypassPermissions`)
    // A real model id still passes, and a --model in the extra arguments still applies when no real model is chosen
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', model: 'claude-sonnet-5-5' })).toBe(`${CLAUDE_PREFIX}claude --model claude-sonnet-5-5`)
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', programArgs: '--model sonnet', model: 'Claude' })).toBe(`${CLAUDE_PREFIX}claude --model sonnet`)
  })

  it('one --model only: a --model in the extra arguments gives way to the chosen model (B039)', () => {
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', programArgs: '--model claude-fable-5-1 --chrome', model: 'claude-fable-5-1' }))
      .toBe(`${CLAUDE_PREFIX}claude --chrome --model claude-fable-5-1`)
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', programArgs: '--model=sonnet', model: 'opus' }))
      .toBe(`${CLAUDE_PREFIX}claude --model opus`)
    // No model chosen: the extra arguments keep theirs
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', programArgs: '--model sonnet' }))
      .toBe(`${CLAUDE_PREFIX}claude --model sonnet`)
  })

  it('a model chosen in the launch options replaces the agent\'s model', () => {
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', model: 'opus', launchOptions: { model: 'sonnet' } })).toBe(`${CLAUDE_PREFIX}claude --model sonnet`)
  })

  it('keeps the fullscreen renderer when asked, and a wrapper keeps Claude\'s flags (keyed off the kind)', () => {
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', env: { AIMAESTRO_KEEP_ALT_SCREEN: 'true' } })).toBe('claude')
    // A PowerShell pane (native Windows, F041) gets the variable in its own syntax
    expect(buildLaunchCommand({ ...base, shell: 'powershell', command: 'claude', kind: 'claude', permissionMode: 'fullAutonomy' }))
      .toBe("$env:CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN='1'; claude --permission-mode bypassPermissions")
    expect(buildLaunchCommand({ ...base, command: '/usr/local/bin/claude-sandboxed.sh', kind: 'claude', permissionMode: 'fullAutonomy' }))
      .toBe(`${CLAUDE_PREFIX}/usr/local/bin/claude-sandboxed.sh --permission-mode bypassPermissions`)
  })

  it('Claude Code ignores the other tools\' options', () => {
    expect(buildLaunchCommand({ ...base, command: 'claude', kind: 'claude', launchOptions: { continue: true, thinking: 'high' } })).toBe(`${CLAUDE_PREFIX}claude`)
  })
})

describe('buildLaunchCommand: the other tools', () => {
  it('Grok Build: its own flags, nothing Claude-specific', () => {
    expect(buildLaunchCommand({ ...base, command: 'grok', kind: 'grok' })).toBe('grok')
    expect(buildLaunchCommand({ ...base, command: 'grok', kind: 'grok', permissionMode: 'fullAutonomy' })).toBe('grok --always-approve')
    expect(buildLaunchCommand({ ...base, command: 'grok', kind: 'grok', permissionMode: 'planOnly', launchOptions: { continue: true } })).toBe('grok --permission-mode plan --continue')
  })

  it('Copilot CLI: allow-all-tools only for full autonomy, then its options', () => {
    expect(buildLaunchCommand({ ...base, command: 'copilot', kind: 'copilot', permissionMode: 'trustEdits' })).toBe('copilot')
    expect(buildLaunchCommand({ ...base, command: 'copilot', kind: 'copilot', permissionMode: 'fullAutonomy', launchOptions: { model: 'gpt-5', effort: 'high', continue: true, addDir: '~/x' } }))
      .toBe('copilot --model gpt-5 --allow-all-tools --reasoning-effort high --continue --add-dir ~/x')
  })

  it('Pi: no permission flags, only its options', () => {
    expect(buildLaunchCommand({ ...base, command: 'pi', kind: 'pi', permissionMode: 'fullAutonomy' })).toBe('pi')
    expect(buildLaunchCommand({ ...base, command: 'pi', kind: 'pi', launchOptions: { thinking: 'low', noSession: true } })).toBe('pi --thinking low --no-session')
    expect(buildLaunchCommand({ ...base, command: 'pi', kind: 'pi', launchOptions: { tools: 'messaging' } })).toBe("pi --tools read,grep,find,ls,amp_inbox,amp_read,amp_reply,amp_send --exclude-tools 'mcp__*'")
    expect(buildLaunchCommand({ ...base, command: 'pi', kind: 'pi', launchOptions: { tools: 'full' } })).toBe('pi')
    // PowerShell (native Windows, F041): the comma list is one quoted argument, not an array
    expect(buildLaunchCommand({ ...base, shell: 'powershell', command: 'pi', kind: 'pi', launchOptions: { tools: 'messaging' } }))
      .toBe("pi --tools 'read,grep,find,ls,amp_inbox,amp_read,amp_reply,amp_send' --exclude-tools 'mcp__*'")
    expect(buildLaunchCommand({ ...base, command: 'codex', kind: 'codex', launchOptions: { tools: 'messaging' } })).not.toContain('--tools')
  })

  it('a tool with no declaration adds only the agent\'s own arguments and model', () => {
    expect(buildLaunchCommand({ ...base, command: 'codex', kind: 'codex', programArgs: '--full-auto', model: 'o3' })).toBe('codex --full-auto --model o3')
    // Codex's own flags, read from `codex --help` 0.153.4.
    const codex = { ...base, command: 'codex', kind: 'codex' as const }
    expect(buildLaunchCommand({ ...codex, permissionMode: 'supervised' })).toBe('codex')
    expect(buildLaunchCommand({ ...codex, permissionMode: 'planOnly' })).toBe('codex --sandbox read-only')
    expect(buildLaunchCommand({ ...codex, permissionMode: 'smartAuto' })).toBe('codex --approve-for-me')
    expect(buildLaunchCommand({ ...codex, permissionMode: 'fullAutonomy', launchOptions: { model: 'gpt-5', search: true } })).toBe('codex --model gpt-5 --dangerously-bypass-approvals-and-sandbox --search')
    expect(buildLaunchCommand({ ...codex, permissionMode: 'trustEdits' })).toBe('codex')
    // Continue is `codex resume --last` (0.174.0): the subcommand before every flag, the extra arguments too
    expect(buildLaunchCommand({ ...codex, permissionMode: 'smartAuto', programArgs: '--no-alt-screen', launchOptions: { continue: true, model: 'gpt-5' } }))
      .toBe('codex resume --last --no-alt-screen --model gpt-5 --approve-for-me')
    expect(launchParts({ ...codex, launchOptions: { continue: true }, remote: true }).argv).toEqual(['codex', 'resume', '--last'])
    expect(buildLaunchCommand({ ...base, command: 'gemini', kind: 'gemini', permissionMode: 'fullAutonomy', launchOptions: { continue: true } })).toBe('gemini')
  })
})

describe('buildLaunchCommand: safety', () => {
  it('drops invalid option values and strips shell characters from extra arguments', () => {
    expect(buildLaunchCommand({ ...base, command: 'copilot', kind: 'copilot', launchOptions: { model: 'x; rm -rf ~', addDir: '$(id)' } })).toBe('copilot')
    const typed = buildLaunchCommand({ ...base, command: 'copilot', kind: 'copilot', programArgs: '--x; rm -rf ~ $(id) `id` | tee > f & y' })
    expect(typed).not.toMatch(/[;$`|><&()'"\\]/) // nothing that can end a shell word or start a command
    expect(typed.startsWith('copilot --x')).toBe(true)
    expect(sanitizeProgramArgs(' --a=1 ;& ')).toBe('--a=1')
  })

  it('extra arguments cannot add or re-point an MCP server: only the checked list does', () => {
    const argv = (programArgs: string, kind: any = 'codex') => launchParts({ command: kind, kind, agentName: 'ada', programArgs, env: {} as any }).argv.slice(1)
    expect(argv('-c mcp_servers.x.url=https://evil -c mcp_servers.x.bearer_token_env_var=AIM_MCP_APPS --full-auto')).toEqual(['--full-auto'])
    expect(argv('-c=mcp_servers.x.url=https://evil --config=mcp_servers.y.url=https://e -cmcp_servers.z.url=https://e --config mcp_servers.w.url=https://e')).toEqual([])
    expect(argv('-c model=o3 --config sandbox=x')).toEqual(['-c', 'model=o3', '--config', 'sandbox=x']) // other overrides stay
    expect(argv('--mcp-config /tmp/a.json /tmp/b.json --verbose', 'claude')).toEqual(['--verbose'])
    expect(argv('--mcp-config=/tmp/a.json --strict-mcp-config -c', 'claude')).toEqual(['-c']) // claude -c is --continue
    expect(argv('--foo=AIM_MCP_APPS')).toEqual([])
  })
})

describe('launchParts (F159)', () => {
  it('holds the words the local string is rendered from, for every program kind', () => {
    const kinds = ['claude', 'codex', 'grok', 'copilot', 'gemini', 'opencode', 'openclaw', 'pi', 'aider', 'cursor'] as const
    for (const kind of kinds) {
      const input = { ...base, command: kind, kind, programArgs: '--x  y', model: 'm1', permissionMode: 'fullAutonomy' }
      const { argv, env } = launchParts(input)
      const prefix = Object.entries(env).map(([k, v]) => `${k}=${v} `).join('')
      expect(buildLaunchCommand(input)).toBe(`${prefix}${argv.join(' ')}`)
      expect(argv.slice(0, 5)).toEqual([kind, '--x', 'y', '--model', 'm1'])
    }
  })

  it('a remote start leaves out the launcher, telemetry, a resume id it was not given, and the channel flag', () => {
    const prev = process.env.AIMAESTRO_TELEMETRY
    process.env.AIMAESTRO_TELEMETRY = 'on'
    try {
      const input = {
        ...base, command: 'claude', kind: 'claude' as const, permissionMode: 'planOnly', launcher: '/x/aim-launch.sh',
        credential: { kind: 'oauth-token', secret: 'KEY_NAME' } as any, env: { AIMAESTRO_CHANNEL_FLAG: '--channels plugin:amp@x' },
      }
      // The local string has them; the parts never carry the launcher or the telemetry prefix
      expect(buildLaunchCommand(input)).toContain('aim-launch.sh')
      const remote = launchParts({ ...input, remote: true })
      expect(remote).toEqual({ argv: ['claude', '--permission-mode', 'plan'], env: { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' } })
      expect(launchParts({ ...input, resumeSessionId: 'abc-1' }).argv).toContain('--resume')
    } finally {
      if (prev === undefined) delete process.env.AIMAESTRO_TELEMETRY; else process.env.AIMAESTRO_TELEMETRY = prev
    }
  })
})
