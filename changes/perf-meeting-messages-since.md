### Fixed
- **The meeting chat poll reads only new meeting messages** — every 7 seconds `GET /api/messages/meeting` read every
  inbox and sent message of every participant and only then kept the meeting's messages newer than `since`. The subject
  and time now come from the per-file cache, so a poll reads only the meeting's files newer than `since` (4 participants,
  16,000 messages: about 85 ms and no file read a poll, instead of about 250 ms and 16,000 reads). The reply is the same.
