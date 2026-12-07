### Fixed
- **Sidebar says "nothing working" with the hosts-down lines while agents work** — after a restart, and again each
  time a down peer's retry came due, this host held its own agent list up to 8 s while it asked that peer. The page
  gave up at 8 s and showed every agent of this host as Unknown (the signals board drew dashed lines and counted
  nothing working, while the terminal said Working). A page now waits at most 2 s for a peer; the peer's late
  answer is kept for the next request (`lib/peer-fallback.ts`). A late answer from this page's own host no longer
  turns its agents Unknown; only a host that does not answer at all does (`hooks/useAgents.ts`).
