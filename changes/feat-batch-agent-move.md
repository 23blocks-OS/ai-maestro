### Added
- **Move many agents at once** — `scripts/batch-move-agents.mjs` reads a plan (agent, target host per line), checks
  all of it first (agents here, targets known and reachable, no duplicates, no name collisions), prints a dry run,
  and with `--apply` moves the agents one at a time through the normal Transfer (move). Running agents are skipped
  unless `--hibernate-first`; it stops at the first failure unless `--continue-on-error`; results go to a JSON-lines
  file so a re-run skips agents already moved. See docs/FEATURE-EXPORT.md, "Moving many agents".
