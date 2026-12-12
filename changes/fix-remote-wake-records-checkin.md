### Fixed
- **A woken remote agent reads online at once** — after a hibernate, a remote agent stayed offline for up to a minute after Wake, until its agent server's next heartbeat (hibernate deletes the heartbeat time and wake never set it). A wake that its machine answers now records the heartbeat time; a failed wake leaves the agent offline.
