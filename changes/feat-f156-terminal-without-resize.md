### Added
- **A terminal that never resizes the agent's screen** (F156). `/term?noResize=1` gives the connection a tmux client of its own, attached with `ignore-size` at the window's size, so a phone can show an agent's full terminal and type without narrowing the window for everyone else. The page shows it at that size and scrolls sideways. Works for local agents, agents on other hosts, and remote and container agents.

