### Fixed
- **A chat message stuck in the input box was reported as sent** — Claude Code's mode footer (`⏵⏵ auto mode on`, accept edits, bypass) was read as the input line, so the real input box above it counted as already accepted. A message that never submitted then got no retry. Only the footer is excluded; prompts that start with a single `⏵` still count.
