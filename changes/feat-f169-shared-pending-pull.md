### Changed
- **The agent server's pull cycle is shared** — the loop that pulls an agent's AMP relay queue and acknowledges only
  after the write moved into `lib/amp-pending-pull.mjs` (with a byte-identical copy in the agent image), so the
  full host can use the same loop for outside providers (F169). The agent server now writes each pulled message
  create-only (fsync, then `link()`), so a file the agent's own `amp-fetch` wrote first is never replaced and not
  announced again; a message whose write fails stays at the host for the next pull instead of ending the cycle.
