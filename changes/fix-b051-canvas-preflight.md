### Fixed
- **A click on a canvas page no longer answers a permission question** (B051) — the click types a line into the agent's terminal and presses Enter, which accepted whatever menu was open there. It now checks first, like the chat does, and types nothing at a menu or a shell prompt. The click is saved in every case, and the Canvas tab says when the agent was not told and why.
