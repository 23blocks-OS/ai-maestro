### Fixed
- **Question card for an ordinary reply** — an agent's numbered list ending "Would you like to proceed with 1 or 2?" was read as a live menu: the chat showed a question card nobody asked for and the mode button refused. A Claude menu now needs a dialog footer at the bottom of the screen (or the ❯ selector on an option); the footer rule lives in one place, `lib/pane-permission.mjs`.
