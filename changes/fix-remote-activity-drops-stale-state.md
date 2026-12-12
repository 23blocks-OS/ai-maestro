### Fixed
- **A remote agent whose machine stopped no longer reads Ready** — the last report of its machine (F151) was kept for 15 minutes, so `GET /api/sessions/activity` and `remoteState` in `GET /api/agents` said 'idle' while the agent itself already read offline. The report now counts only while the machine's heartbeat is fresh, the same window that decides whether the agent is online.
