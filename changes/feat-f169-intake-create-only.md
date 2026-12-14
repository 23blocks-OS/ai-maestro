### Changed
- **An inbox message is never replaced** — every server path that writes to an agent's AMP inbox (route,
  federation) now writes create-only (fsync, then `link()`). A message that is already there keeps its read state
  and verification record, and is not announced again: no wake, WebSocket push or webhook for a copy the agent
  already has. The federation intake after the provider's checks is now one function, `intakeExternalMessage`,
  which the host's pull of outside mail will share (F169).
