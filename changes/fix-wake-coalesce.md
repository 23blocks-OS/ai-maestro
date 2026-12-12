### Fixed
- **Wake pressed twice** — a second wake of the same agent while the first was still running got "This agent is being started right now" (409). Now it gets the first wake's result, and only one wake reaches the agent's machine or tmux. A wake with a different program or settings waits for the first, then runs.
