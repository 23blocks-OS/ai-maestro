### Added
- **An agent can have its own MCP servers** — a new `mcp` field on the agent record (name, URL and the vault NAME of
  its token, never a value), written through `GET`/`PUT`/`DELETE /api/agents/<id>/mcp` (owner `api`) or by a module
  with `host.agents.setMcpServers` (owner `module:<name>`); each writer replaces only its own entries. At program
  start AI Maestro renders the list for Claude Code (`--mcp-config` with a 0600 file under
  `~/.aimaestro/agents/<id>/mcp/`, no `--strict-mcp-config`) and Codex (`-c mcp_servers.<name>...`). The token
  reaches the program only in its environment: through `aim-secret exec` for local agents, and for remote agents from
  a token file on the agent's machine (`~/.aimaestro/mcp-tokens/<server name>`, `AIMAESTRO_MCP_TOKEN_DIR`), read by
  the start line. A server whose token is missing is left out, because Claude Code would send the literal
  `Bearer ${VAR}`. Design: `docs/design/per-agent-mcp-config.md`. Not yet: the restart when the list changes, and the
  agent card line.

### Changed
- **`aim-launch.sh` runs the exact words it was given** — it re-quotes each word before `bash -c`, takes
  `--use AIM_MCP_<NAME>=<vault name>` before the kind, and has a kind `none` for a program with MCP tokens but no
  credential.
