### Fixed

- A message that another provider sends again under a new id, with the sender's same `idempotency_key`, is delivered once: the second request gets the first answer. The same key with a different message is refused with `409 duplicate_idempotency_key` (AMP 04 and 06).
