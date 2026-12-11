### Fixed
- **A container or remote agent shows online seconds after a wake, not a minute** (B060) — its first check-in failed when the agent started before AI Maestro, and the next one came 60 seconds later. It now tries again after 1, 2, 4 and up to 32 seconds. Rebuild the agent image to get it.
