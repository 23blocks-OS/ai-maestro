### Fixed
- **A remote agent's inbox shows the mail it fetched itself** — an agent that runs in its own machine and fetches mail
  from an external AMP provider kept those messages only in its machine, so the dashboard inbox and the sidebar's
  unread count never showed them. The host now also asks the agent server (`GET /api/inbox`, with the agent's bearer,
  timeouts and response caps) and merges the two copies by message id, the machine's read state winning. Mark read,
  archive and delete go to the machine. If it does not answer, the host's copy is shown with an `unreachable` marker.
  The machine's messages are always shown as external content; its own trust and sender labels are not believed.
  Agent servers need this release for the new `/api/inbox` routes (feature `inbox`); an older one shows the host's
  copy only, as before.
