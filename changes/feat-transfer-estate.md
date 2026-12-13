### Added
- **Transfer reads the agent's estate.yaml** (F168) — items marked `transfer: exclude` (such as `.venv`) stay out of the package and the 2 GB cap; `host` and `board` paths under the home folder travel with the agent, and items marked `secret: true` travel only in the sealed box of a move, with their file modes, into the agent's own `estate-secrets/` for it to put in place; `git`, `clone`, `sync` and `rebuild` items are listed in the transfer report as restored by the agent. Unsafe paths (outside home, `..`, symlinks, key folders) are refused and reported. After the move the agent gets a message to run its own `tools/bootstrap.sh` and `tools/estate.sh check`; the server never runs them.

### Fixed
- **Devices after a transfer** — a device that connects in to the hub (a phone) kept the old host's hub address after the agent moved; it now follows this host's hub.
