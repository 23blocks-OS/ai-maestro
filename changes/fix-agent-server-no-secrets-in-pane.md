### Security
- **A remote or Docker agent's program no longer inherits the agent server's credentials in its environment** —
  the agent server started tmux with its own environment, so Claude, Codex or a shell in the pane had
  `AGENT_TOKEN`, `AIMAESTRO_HOST_TOKEN` and `AMP_API_KEY` (in env dumps, child tools and logs), and after a token
  rotation it kept the old values. tmux and the terminal clients now start without them, and at startup the agent
  server removes them from a tmux server that already runs; a pane that already exists keeps them until its next
  wake. This is defense in depth, not isolation: the pane runs as the same user as the agent server. Paths such as
  `AGENT_TOKEN_FILE` stay, and so does `GITHUB_TOKEN` (the agent's own git credential). The Claude Code hook in a
  remote agent no longer sends its own heartbeat; its state still reaches AI Maestro with the agent server's
  minute heartbeat (up to a minute later).
