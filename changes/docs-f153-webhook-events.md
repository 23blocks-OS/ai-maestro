### Added
- **Webhooks say when an agent needs a person** — three new events: `agent.needs_you.started`, `agent.needs_you.ended` and `person.message.received`. They carry names and ids, never the text. A platform that runs AI Maestro can notify people its own way. What each one carries: `docs/design/webhook-events.md`.

### Changed
- **A webhook event is no longer lost when the receiver is down** — it waits on disk and is sent again, in order, for up to a day. Every event now has an `id` and a `sequence`, and `GET /api/webhooks` says how many wait (`pending`). Redirects are no longer followed.
