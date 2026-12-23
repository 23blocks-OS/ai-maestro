### Fixed
- **A message reaches an agent that waits for its background work** — Claude Code can wait inside an open turn (its Yield tool). AI Maestro saw that as busy and held every message until the wait ended. The hook now reports the start of the wait, so the notice is typed at once and ends the wait. The installer registers one more hook event, `PreToolUse`, for `Yield` only. Plugin 1.19.87.
