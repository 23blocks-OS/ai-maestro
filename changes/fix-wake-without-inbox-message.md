### Fixed
- **A scheduled prompt, or a notice about a secret or SQL-write request, is no longer lost when the agent is busy.** It waited in the wake queue, which then looked for it in the inbox, did not find it and dropped it as already read. The queue now asks the inbox only about real messages.
