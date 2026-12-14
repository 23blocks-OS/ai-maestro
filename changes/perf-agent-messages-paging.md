### Changed
- **`GET /api/agents/:id/messages` returns one page, not every message** — it read and returned the whole inbox or sent
  folder on each call. It now pages like `GET /api/messages`: `limit` (default 50, at most 200, `0` returns everything)
  and `cursor`; the reply keeps `messages` and adds `nextCursor` and `hasMore`. Only the files of the page are read.
