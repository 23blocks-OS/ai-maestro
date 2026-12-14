### Fixed
- **A nonsense page size no longer returns everything** — `limit=abc` or `limit=0abc` meant "all" on
  `POST /api/conversations/parse`, `GET /api/conversations/:file/messages` and `GET /api/agents/:id/chat`, which on a
  large transcript is the old slow path. Every paged route (also `GET /api/messages` and `GET /api/agents/:id/messages`)
  now reads `limit` the same way: unset, not a number or negative is the route's default page; only `0` means all.
  The conversation and chat routes return at most 1000 entries a page. A limit with trailing text (`10abc`) is now the
  default page too, not 10, and a negative limit on `GET /api/agents/:id/messages` is its default page (50), not 1.
