### Fixed
- **An email gateway registered as an assistant now gets the messages agents send it** — an assistant registered
  with `/api/v1/register` that runs elsewhere (no folder or session here) reads its mail with
  `GET /api/v1/messages/pending`, but the route, federation and the dashboard wrote its messages to an inbox file on
  this host. It now gets AMP 05 `deliver_local`: its WebSocket, then its webhook, then the relay queue
  (`docs/SPEC-DELIVER-LOCAL.md`). Every other agent keeps the file inbox.
- **A hibernated agent made by amp-init keeps its dashboard mail** — the dashboard send put mail for any agent
  registered through the AMP API with no online session on the relay queue, where it expired unread. Only the
  assistants above use the queue now.
