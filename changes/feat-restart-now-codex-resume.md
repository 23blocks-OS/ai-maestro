### Added
- **"Restart now" on the agent profile** — when the agent's MCP servers changed and wait for a restart (automatic for
  Claude Code, by hand for other programs), the profile shows the notice with a Restart now button and an inline
  confirm. `POST /api/agents/[id]/restart` (also on headless, proxied to the agent's host) stops the program and
  starts it again in the same conversation, and refuses with the reason, stopping nothing, while a question,
  permission menu or approval is open, a turn is running or there is unsent text.

### Fixed
- **Codex agents start a new conversation after a restart** — a restart (MCP, crash, credential fallback), local or
  remote, now starts Codex with `codex resume --last` (its folder's last conversation, a new one when there is none).
  The wake dialog offers "Continue the last session" for Codex too.
