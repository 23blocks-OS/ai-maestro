### Fixed
- Moving an agent created in early 2026 to another host now takes its messaging key and address along. Before, the other host got a copy without a key and the real agent stayed behind. When a key cannot travel, the move is refused before anything is sent (#1325).
- `aimaestro-agent.sh create --force-folder` keeps the `CLAUDE.md` and `.gitignore` that are already in the folder (#1326).
