### Added
- **Settings → Email, the backend (F170, phase 1)** — the services and routes the Email page will use
  (`/api/email/*`, also on headless hosts). AI Maestro keeps the page's settings in `~/.aimaestro/email/settings.json`
  (no secrets) and writes the email gateway's `routing.yaml` from them (bare agent names, copies as `agents`, every
  address in Trial at first, Send off until the From test passes, agents write only to the mailbox's own domain until
  the person chooses Anyone, sender name and AI signature on). The file is checked before it is written. Mailbox
  passwords, the gateway's AMP key and its admin token go only to the vault; no answer or log carries them, and a
  change of server needs the password again. The gateway runs as a child of the server (no shell, credentials on an
  inherited pipe, restart backoff, a 320 MB memory limit, logs in `~/.aimaestro/email-gateway/logs/`), is installed
  from a pinned release checked by SHA-256 (with rollback and install from a file), registers itself in-process as
  `email-gateway-<host id>`, and turns addresses Live at the folder's next UID. Every change goes to
  `~/.aimaestro/email/changes.jsonl` with the browser's address. Doctor check `email`. Nothing runs until a mailbox is
  connected, and the release pin stays empty until the gateway publishes a single-file release.
