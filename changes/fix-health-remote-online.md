### Fixed
- **Agents on another machine that was stopped** — `/api/v1/health` (`agents_online`) and the agent lists of `/api/v1` kept counting them as online. Now they read offline two minutes after their last heartbeat.
