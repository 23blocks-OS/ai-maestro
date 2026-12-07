### Fixed
- **A remote agent's Canvas (and other panels) never loaded** — the sidebar re-sent one unread-count request per agent on every status update, filling the browser's 6 connections to that host. It now polls every 10 s, keyed on the agents themselves.
