### Added
- **A platform can take a remote agent out of service** — `POST /api/agents/<id>/deregister` marks a remote agent
  stopped before its machine is suspended. The page shows it hibernated at once, with Wake, and nothing on the
  machine is called. A wake puts it back in service (F158).

### Changed
- **An unreachable remote agent shows offline sooner** — after two missed heartbeats (90 s) instead of 120 s. Local
  agents and agents on other hosts keep their 120 s window.
