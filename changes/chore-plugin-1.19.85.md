### Added
- **Bring back a deleted agent from the command line** (plugin 1.19.85) — `aimaestro-agent.sh restore` lists the agents deleted on this host in the last 30 days, and `aimaestro-agent.sh restore <agent>` brings one back with its messages.

### Changed
- **Sending a file says why it was refused**, for example a virus or a password, when the provider gives the reason. An upload that loses its connection is sent once more.

### Fixed
- **An inbox with more than about 6,000 messages can be read again** — `amp-inbox` failed with "Argument list too long".
