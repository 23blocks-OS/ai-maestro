### Fixed
- **Webhooks for agents now fire** — a webhook for `agent.created`, `agent.updated` or `agent.deleted` could be
  registered but was never called. It is now called when an agent is created, changed (settings or name) or deleted.
  What the server records about a running agent (status, sessions, restarts) does not call it.
- **Read receipts tell the truth** — `POST /api/v1/messages/{id}/read` always answered `receipt_sent: true`. It is now
  `true` only when the receipt reached the sender.
- **Installing a second program while one installs** — the API's answer now says what is busy; it lost its error and message.
- **Indexing a Postgres schema** — the connection to the database is closed when the work ends; each run left it open.
- **Subconscious action `index`** — the API said it worked and did nothing. It now says that nothing was started.
- **Deleting a long-term memory without an id** — the error now names the parameter, `id`.
- **Terminal use report on another port** — `/api/debug/pty` found no sessions when AI Maestro ran on a port other than 23000.
- **Windows: `ai-maestro status`** — it no longer says "not running" while a server that just started is busy; it waits
  up to 30 seconds for an answer. A stopped server is still reported at once.
