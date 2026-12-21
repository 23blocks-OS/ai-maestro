### Fixed
- **Text stuck in a Claude Code input box is cleared and retyped again.** The line under the box (the `⏵⏵` mode footer, a status line) counted as a person's text next to ours. A stuck message of more than one line was then left in the box and never sent again; a stuck single line lost its clearing margin. `clearInputPlan` now looks only at the box.
