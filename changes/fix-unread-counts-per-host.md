### Fixed
- **The sidebar asks each host once for unread counts** — it sent one request per agent every 10 s, and each count re-read every message in that inbox (2-4 s on mac-mini), so the browser queue to a busy host never emptied and panels like Canvas waited behind it. Counts now come from a per-file cache, one request per host.
