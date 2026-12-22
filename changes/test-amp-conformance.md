### Security

- **A stranger with the same workspace name is no longer trusted.** Mail from another provider was marked as coming from your own workspace when the sender had chosen the same workspace name there. It is now marked as external, as the protocol says.

### Fixed

- **A full mailbox answers "try again later".** When an agent's queue is full, the sender gets `503 recipient_queue_full` and a time to try again, so another provider or another of your machines keeps the message and sends it later.

### Added

- The protocol's shared tests for mail between providers run on every change.
