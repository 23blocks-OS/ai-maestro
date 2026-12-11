### Added
- **A platform can take a remote agent out of service** — `POST /api/agents/<id>/deregister` marks a remote agent
  stopped before its machine is suspended. The page shows it hibernated at once, with Wake, and nothing on the
  machine is called. A wake puts it back in service (F158).
- A wake that fails while a remote agent is deregistered keeps it stopped, so its machine does not read running again
  without a wake.
