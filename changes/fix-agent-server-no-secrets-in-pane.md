### Security
- **A remote or Docker agent's program no longer sees the agent server's credentials** — the agent server started
  tmux with its own environment, so Claude, Codex or a shell in the pane had `AGENT_TOKEN`, `AIMAESTRO_HOST_TOKEN`
  and `AMP_API_KEY`, and after a token rotation it kept the old values. tmux and the terminal clients now start
  without them, and at startup the agent server removes them from a tmux server that already runs. Paths such as
  `AGENT_TOKEN_FILE` stay, and so does `GITHUB_TOKEN` (the agent's own git credential).
