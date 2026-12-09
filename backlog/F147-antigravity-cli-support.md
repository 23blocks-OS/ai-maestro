# F147 — Antigravity CLI (`agy`) as a first-class agent program

**Status:** Todo (needs a Google login or Gemini API key on a test host)
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09, after Google's Gemini agent expansion post: "do we need to install a gemini cli (antigravity) or similar to make those agents first class citizens of the ai maestro ecosystem?"

## Description

Google replaced Gemini CLI with **Antigravity CLI** (`agy`) on 2026-05-19, and since 2026-06-18 Gemini CLI no longer serves personal accounts (free, AI Pro, Ultra); it works only with paid Gemini API keys and enterprise licenses. AI Maestro supports Gemini CLI (launch, hooks, Docker setup) but has nothing for `agy`.

`agy` fits AI Maestro like Codex and Grok: a terminal TUI, hooks, a headless mode, MCP, AGENTS.md/GEMINI.md, skills.

Facts gathered 2026-12-09 from antigravity.google docs (not yet verified by running it):
- Install: `curl -fsSL https://antigravity.google/cli/install.sh | bash`; binary `agy`.
- Auth: Google OAuth (keyring; over SSH a URL and pasted code), a Google Cloud project, an API key (`"modelProvider":"gemini"` in settings plus `GEMINI_API_KEY`), or ADC (`AGY_ADC_AUTH=true`). Settings in `~/.gemini/antigravity-cli/settings.json`.
- Hooks: `~/.gemini/config/hooks.json` (global) or `.agents/hooks.json` (not the CLI settings.json). Events SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation, Stop. Input camelCase: `conversationId`, `transcriptPath`, `cwd`, `hookEventName`; Stop has `fullyIdle`, `terminationReason`. Output `injectSteps:[{systemMessage|userMessage}]`; Stop answers `{decision:"continue", reason}`.
- Headless: `agy -p`, `--output-format text|json|stream-json`, `-c` / `--conversation <id>`.
- MCP: `~/.gemini/config/mcp_config.json` or `.agents/mcp_config.json`. Skills: `~/.gemini/skills/`, `.agents/skills/`.
- Conversations: SQLite under `~/.gemini/antigravity-cli`; hook `transcriptPath` is `brain/<conversationId>/.system_generated/logs/transcript.jsonl` (format not seen yet).

## Why It's Needed

Personal Google users can no longer run Gemini CLI, so AI Maestro's Gemini support points at a tool most people cannot use. Google's agents are now `agy`; supporting it keeps Google's models in the fleet next to Claude Code, Codex and Grok.

## Implementation Plan

1. **Program entry (S).** `antigravity` (command `agy`, own kind) in `lib/program-names.ts`, `lib/program-choices.ts`, `lib/tool-readiness.ts` with the installer. Relabel Gemini CLI "API key and enterprise only".
2. **Hooks (S–M).** Edit only `scripts/claude-hooks/ai-maestro-hook.cjs`, then `scripts/sync-plugin-hook.sh`.
   - `detectAgent` must recognise agy **before** the Grok check (agy sends `hookEventName`, which today would classify it as Grok and answer Stop with `{decision:'block'}`; agy expects `continue`).
   - Session id from `conversationId`. Context via `injectSteps:[{systemMessage}]`.
   - `install-hooks.sh` writes `~/.gemini/config/hooks.json`.
   - Result: Working / Ready status and AMP wake.
3. **Skills (S).** Install the plugin skills into `~/.gemini/skills/`. AGENTS.md is read natively.
4. **Transcript reader (M–L).** `lib/transcript-antigravity.mjs` from real fixture files of an `agy` run (transcript.jsonl if usable, else the SQLite store or `stream-json`); wire into chat view, status, memory indexing (like copilot).
5. **Approval cards (M).** agy's request-review screen in `lib/pane-approval.mjs`, or PreToolUse `decision:"ask"`.
6. **Docker image** gets `agy` (with F035/remote agents in mind).
7. Tests at each step; a test agent on a second host (multi-host).

Risks: quota complaints are frequent; open source status unknown.

Related: F036 (Pi and OpenClaw), F038 (Copilot), F136 (OSC 7501 status).
