# F159 — A remote wake starts the program with the agent's settings and identity

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-11

## Description

A remote wake sends only `{ program, args: [], cwd }` to the agent server (`services/agents-core-service.ts` ~2363, `client.wake`). The agent server types `unset CI && <program>` (`agent-container/agent-server.js` `POST /api/wake` ~699). The remote-agent simulation (PR #1111, `tests/remote-sim`, scenario s3) recorded the program's argv and env and showed what is lost against a local wake:

- No settings: `buildLaunchCommand` (`lib/launch-command.ts`) adds the agent's extra arguments, `--model`, `--permission-mode` (and the Grok, Copilot, Codex permission flags), the tool's launch options, `--resume` for "continue the last conversation", and for Claude Code the fixed additions (`CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN=1`, the optional session name and channel flag). None of these reach a remote program, so an agent set to a model or to a permission mode runs on the tool's defaults.
- No identity: a local wake sets `AMP_DIR`, `AIM_AGENT_NAME`, `AIM_AGENT_ID` and unsets `CLAUDECODE` (~2675). A remote program has none of them, so the hook and the AMP scripts cannot tell which agent they are.

## Decisions

1. **Same rules, one builder.** Split `buildLaunchCommand` into `launchParts(input) → { env, argv }` and the string form that renders from it. Local wakes keep the string; the remote wake sends `argv.slice(1)` as `args` (the agent server already takes an array of single-line strings and `shellQuote`s each one). No second copy of the rules.
2. **What crosses the wire** (`POST /api/wake` body): `program`, `args`, `cwd`, and `env` limited to a fixed list of tool switches that are never secret (`CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN` today). Not sent:
   - The credential launcher (`scripts/aim-launch.sh`, the host vault). It reads secrets on the AI Maestro host; the remote machine has its own credential, placed by its platform.
   - The OTLP telemetry prefix: its endpoint and headers can carry a key.
   - A `--resume <id>`: the conversation list is the machine's, not ours. Send `continue: true` and the agent server adds Claude Code's `--continue` (latest conversation in `cwd`) itself.
3. **Identity is the agent server's own.** It sets `AMP_DIR`, `AIM_AGENT_NAME`, `AIM_AGENT_ID` from its config (`cfg.agentId`, `cfg.ampDir`, `agent-server.js` ~210) and unsets `CLAUDECODE` and `CI` on the typed line. AI Maestro does not send them, so a wrong caller cannot make an agent speak as another.
4. **No secrets in env, ever.** The agent server refuses any `env` name outside its list (400, with the name). A separate fix removes the agent server's own tokens from the pane's env; this item must not add a path back.
5. **Validation on the agent server:** program from `matchProgramName` as today; `args` single-line, at most 64 items and 4 KB in all; each one `shellQuote`d. No flag allowlist: the bearer that can wake can already type into the pane (`/api/input`), so a list would add upkeep and no safety (open question 2).
6. **F157:** the saved command (`desiredProgram`) stores the full body (program, args, env names, continue), so a restart runs the same program with the same settings. A restart uses `continue`, never a fixed resume id.

## Backward compatibility

- An older agent server already accepts `args`, so model, permission mode and extra arguments work on it at once.
- It ignores `env` and `continue`, and it does not set identity. `GET /api/status` adds `features: ['wake-env', 'wake-identity']`; AI Maestro logs once per agent when an agent server lacks them, and the wake still succeeds.

## Why It's Needed

A remote agent must behave like the same agent on a local host. Today its configured model and permission mode are silently dropped, and its hook and messaging tools do not know who they are.

## Business Case

Platforms run fleets of remote agents for people who set a model and a permission mode in the page and expect them to hold. A silent downgrade (for example, from a restricted mode to the default) is a trust and safety problem.

## Implementation Plan

1. `lib/launch-command.ts`: `launchParts`, and `buildLaunchCommand` rendered from it (the existing tests must pass unchanged).
2. `services/agents-core-service.ts` remote branch: build the parts with `shell: 'posix'`, no `launcher`, no `resumeSessionId`; send `args`, allowed `env`, `continue`.
3. `agent-container/agent-server.js` `/api/wake`: the env list, the identity line, `--continue`, the size limits, `features` in `/api/status`.
4. Tests: `launchParts` against `buildLaunchCommand` for every program kind; agent-server unit tests for refused env names, refused oversized args and the identity line; remote-sim s3 checks the recorded argv has `--model` and `--permission-mode`, the env has the three identity names, and no secret hash appears.

## Risks

- A flag the remote program's version does not know stops it at start. F157 restarts it with the same flag; the signed-out line does not cover this, so the status report must show the exit reason (open question 3).
- The env list goes stale when Claude Code adds a switch. It lives in one place, beside the builder.

## Open questions for Juan

1. Credential profiles (#65) on remote machines: keep them the platform's job, or send the profile name and let the agent server pick a credential it holds?
2. Is a flag allowlist on the agent server wanted anyway, for a platform that gives its wake token to a third party?
3. When a program exits at once after a wake, should the wake answer say so (wait a few seconds and check the pane) rather than `started: true`?
