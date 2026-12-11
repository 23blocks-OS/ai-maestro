### Fixed
- **A remote agent's server limits wrong tokens** (B062) — after 5 wrong tokens in a minute from one address it answers `429` with `Retry-After`, on HTTP and on the terminal WebSocket, and logs one line. A request with no token is not counted, and the right token always passes.
