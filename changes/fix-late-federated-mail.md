### Fixed

- **Mail from another provider that arrives late is accepted.** When this computer could not be reached, the other provider keeps the message and tries again, but anything older than 5 minutes was refused for good. A message is now accepted for as long as it is valid (up to 7 days), and only once.
- **A message that was refused or failed can be sent again.** Its id was remembered before the message was checked, so the next try was refused as a repeat.
- **Answers to other providers follow the protocol**: `accepted` is always there, an unknown agent is `recipient_not_found`, and an old request is `timestamp_expired`.
