### Changed
- **CI runs the remote-agent server's tests** — the `agent-container/` suites (`node --test`, including the tmux tests
  on a private tmux server) now run in CI on Node 22 and 24. Before, they ran only by hand.

### Fixed
- **Flaky agent-container tmux test** — right after a session starts, tmux reports the pane's command as its own forked
  process until the shell has started, so `/api/status` said `running: true` for a few milliseconds. The test read the
  status at once and sometimes failed. It now waits for the shell. Other tmux polls that gave up after 1 to 3 s now wait
  up to about 10 s, and still stop as soon as the condition is met.
- **Agent-container terminal tests no longer hang** — when the server closed the socket (a `node-pty` built for another
  Node version cannot start a terminal), the B058 and F156 tests waited until the 30 s timeout. They now fail at once
  with the close reason.
