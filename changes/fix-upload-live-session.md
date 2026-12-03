### Fixed
- A file attached in the chat reached a running agent but said "the agent was not told: Agent session is not online". The chat send asked the registry's stored session list, which is not refreshed for an existing agent; it now asks whether the tmux session is running.
