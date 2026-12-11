### Fixed
- **A recreated Docker agent keeps its AMP identity** (B061, step 3) — it keeps its key pair, so its address, key and DID stay the same, and its new registration is no longer overwritten by the old record. Before, its messages carried the old DID and its next registration was refused.
