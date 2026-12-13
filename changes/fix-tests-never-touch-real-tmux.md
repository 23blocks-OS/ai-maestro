### Fixed
- **The test suite can no longer reach your own tmux server** — tests that delete an agent called the app's
  `kill-session` on the default tmux server (a no-op only because the test session did not exist). Under vitest every
  tmux call, from the app code or from a child process, now goes to a private server in its own folder; a spawn that
  names the real socket throws. A canary test proves it.
