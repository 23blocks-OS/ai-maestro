### Fixed

- **Sending a message again no longer delivers it twice.** A sender that got no answer can send the same request with the same `idempotency_key`: it gets the first answer, for 7 days, also after a restart.
- **Clear answers when a message cannot be sent**, with the names the protocol uses: `recipient_not_found`, `signature_invalid`, `request_too_large`, `duplicate_idempotency_key`. A body that is not JSON gets 400, and the API key of a deleted agent gets 401; both were a server error.
