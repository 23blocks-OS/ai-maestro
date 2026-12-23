### Added
- **The agent list says why a remote agent has no state** — `GET /api/agents` gives `remoteStateMissing`: `stopped` (its machine is up, but the agent was hibernated or deregistered and never woken), `no-beat` or `no-report` (#1312).
