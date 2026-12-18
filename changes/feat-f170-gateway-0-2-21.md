### Changed
- **Settings → Email installs email gateway 0.2.21** — the pinned release (tag `email-gateway-v0.2.21`, hashes from its SHA256SUMS) answers `send-mode`, `attachments-amp`, `oauth` and `starttls`, so Sign in with Google and Microsoft, Send Off / Trial / Live and port 587 turn on once it is installed.
- **SMTP security matches the gateway** — the routing file and the send test say `starttls` for port 587 and `tls` for every other port, as the gateway does by default; an API caller may set `smtp.security` to choose.

### Added
- **Send Trial counts** — the Trial column shows how many mails an address in send Trial would have sent in the last 24 hours (`/api/stats` `shadowSends`). The gateway's SMTP mode stays live while any address is in Trial or Live.
- **Attachments for agents on other hosts** — the gateway gets the other hosts' mesh URLs in `AMP_ATTACHMENT_ORIGINS`, and the agent picker no longer says "no attachments yet" for them.
- **A revoked sign-in shows even while IMAP is off** — the mailbox status also reads `/api/stats` `error` (`oauth-revoked`, `first-run-refused`) and asks to sign in again or start from now.

### Fixed
- **Quarantined count** — read from the gateway's per-address counts (it was always 0).
