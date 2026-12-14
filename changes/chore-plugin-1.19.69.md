### Fixed
- **Plugin 1.19.69: a delivered message is never overwritten** — `amp-fetch` skips and acknowledges a message that is already in the inbox (or archived or refused) instead of writing it again (agentmessaging/claude-plugin #74), and `save_to_inbox` keeps the existing copy, creating new inbox files without replacing one another writer made first (#75).
