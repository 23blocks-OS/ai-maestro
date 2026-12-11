### Changed
- **CI runs the remote-agent server's tests** — the `agent-container/` suites (`node --test`, including the tmux tests
  on a private tmux server) now run in CI on Node 22 and 24. Before, they ran only by hand.

### Fixed
- **Agent-container tests that hung or failed on a slow machine** — the terminal tests (B058, F156) waited forever when
  the server closed the socket (a `node-pty` built for another Node version fails to spawn), and so hung until the test
  timeout. They now fail at once with the close reason. The tmux tests polled for 1 to 3 s and then asserted. On a
  loaded machine a shell can take longer to start, so these polls now wait up to about 10 s and stop as soon as the
  condition is met.
