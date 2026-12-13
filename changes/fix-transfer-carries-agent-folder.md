### Fixed
- **A moved agent lost its task board** — Export and Transfer packed only a fixed list of files from
  `~/.aimaestro/agents/<id>/` (agent.db, schedule, canvas, devices, ...), and a move then deleted the whole folder on
  the source, so `tasks.json`, `speaking/` and `memory-recalls` were lost. Now every file of the folder travels in
  `agent-folder/` except secrets and host state (a deny-list, so a new file type travels by default), and the source
  folder moves to `~/.aimaestro/agents/.transferred/<id>-<time>/` (0700) instead of being deleted.
