### Fixed
- **The inbox tab loads in a fraction of a second, even with thousands of messages** — listing an inbox read and parsed
  every message file and looked up every sender's name in the whole mesh directory once per message, so an agent with
  5,000 messages took 1-5 s a request (and up to a minute under load). The sender name is now looked up once per
  address, the order and filters come from the per-file cache the unread count already keeps, and only the files of the
  requested page are read: 6,000 messages, page of 25, about 50 ms instead of about 1 s.
- **"Load more" in the inbox kept its messages** — the 10-second poll went back to the first 25.

### Added
- **Cursor paging for `GET /api/messages`** — the reply carries `hasMore` and `nextCursor`; pass `cursor=<nextCursor>`
  for the next page (new messages do not shift it). `limit` still defaults to 25, and `limit=0` still returns everything.
  A remote agent's merged inbox is paged on the host, since its agent server has no cursor.
