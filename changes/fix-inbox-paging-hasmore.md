### Fixed
- **The inbox "Load more" no longer stops early** — `GET /api/messages` worked out `hasMore` by asking for one extra
  message and counting what came back, so a message file deleted, archived or moved between indexing and reading made
  the reply say `hasMore: false` while more messages followed. `hasMore` and `nextCursor` now come from the index, as
  `GET /api/agents/:id/messages` does.
