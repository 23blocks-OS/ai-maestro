### Fixed
- **A deleted agent's device key no longer stays in its backup** (B046) — the key that controls the agent's devices is left out, and the running server stops using it at once. The delete dialog says that the devices stop working.
- **Moving an agent to another host keeps its devices** (B046) — the move deleted their key for good. It now goes with the agent; if the other host is too old to take it, the agent also stays where it was. A device that connects to its host by itself, such as a phone or a board, still has to be set up again.
- **An export says when it leaves devices out, and can include them** (B046) — with a checkbox, because the file then holds their key.
- **A failed import no longer leaves the agent's keys in a temporary folder.**
