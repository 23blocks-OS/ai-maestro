### Fixed
- **A message for a suspended remote agent arrives right after the wake** — the agent container pulled pending AMP
  messages only after its 60 s heartbeat, so a message queued while the agent slept reached it up to a minute after
  the wake (about 27 s measured). A successful `POST /api/wake` now pulls the queue at once (5 s after typing a program
  start, so a startup menu cannot take the notice's Enter), and the heartbeat follows the wall clock, so a resumed VM
  or container beats and pulls at once instead of at its next timer tick. A pull in flight is joined, never started
  twice, and each message is still announced once.
