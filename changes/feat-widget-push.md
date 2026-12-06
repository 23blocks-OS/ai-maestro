### Added
- **Phone widgets update within moments when an agent starts or stops needing you** — a paired phone can send
  `widgetPush: { url, token }` (the ring relay's endpoint and its sealed widget token) with its pairing. When the number
  of agents that need you changes, the host POSTs `{ token }` to that relay, at most once per phone per minute plus one
  trailing push. Never for working counts. The token is never returned by the API; a 410 from the relay drops it.
