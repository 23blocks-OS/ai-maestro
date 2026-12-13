### Added
- **A Claude Code agent restarts by itself to load changed MCP servers** — when an agent's own MCP servers change
  while it runs, AI Maestro restarts it in the same conversation at an idle moment: only when it has been Ready for 2
  minutes, nobody typed at its terminal for 10 minutes, no approval is open and its pane shows no running turn,
  permission menu, question or unsent text, checked again under the pane lock right before the stop. Other programs
  show "restart the agent to apply". A restart that stopped the agent but could not start it again sends a needs-you
  notice and shows on the card. Quick changes make one restart; an offline or hibernated agent picks up the servers at its next wake.
  A company sets its own times on its organization (`mcpRestart` in `PATCH /api/orgs/<id>`). Remote agents restart
  too (stop and start on their machine, continuing the conversation).
- **The agent card shows the MCP state** — an icon with "MCP token missing", "token is for another URL", "agent
  server too old", "program cannot take per-agent servers" or "MCP servers changed: restarts when idle", from what
  the agent's last start reported.
- **`host.secrets.set` for modules** — a module can store a vault value under a secret name its manifest declares;
  the value is never logged or given back.
