### Added
- **Remote agents get their outside AMP mail (Crabmail and others) without running amp-fetch** — the agent server
  on the agent's machine now pulls every outside registration in its 60 s cycle, after the host's queue: from the
  registration's own apiUrl with its own key, acknowledged per id after the write, with the host pull's backoff and
  limits. A provider that fails never stops the host pull. This mail is stored untrusted and its notice is wrapped,
  because no host intake checked it (F169, open question 6).
