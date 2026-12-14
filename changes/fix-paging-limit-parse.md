### Fixed
- **A nonsense page size no longer returns everything** — `limit=abc` or `limit=0abc` meant "all" on
  `POST /api/conversations/parse`, `GET /api/conversations/:file/messages` and `GET /api/agents/:id/chat`, which on a
  large transcript is the old slow path. Every paged route (also `GET /api/messages` and `GET /api/agents/:id/messages`)
  now reads `limit` the same way: unset, not a number or negative is the route's default page; only `0` means all.
  The conversation and chat routes return at most 1000 entries a page.
