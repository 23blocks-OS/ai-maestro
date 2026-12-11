### Fixed
- **A remote agent shows what it is doing** (B059) — an agent on a machine of its own never reached AI Maestro with its status, and showed as Working once a minute whatever it did. Its hook now reports through its heartbeat, and `GET /api/sessions/activity` lists it. Rebuild the agent image to get it.
