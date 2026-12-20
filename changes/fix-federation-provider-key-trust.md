### Security
- **Federation provider keys follow AMP 06 "Caches and Trust"** — the key that authenticates a federated deliver now
  comes only from `https://<domain>/.well-known/agent-messaging.json` (no more `api.<domain>` fallback) and must agree
  with the domain's `_amp._tcp` TXT `pubkey` fingerprints when it has any. `public_keys` (key rotation) is accepted, as
  hex or PEM. A signature that fails gets one fresh re-fetch (at most once per domain per minute) before it is refused.

### Changed
- **Federation deliver answers** — a key lookup that cannot complete (DNS timeout or SERVFAIL, well-known 5xx, network
  or TLS error), a TXT/well-known disagreement or a used-up re-fetch budget answers `503 provider_key_unavailable` with
  `Retry-After`, so the sending provider retries. A completed lookup with no key, a malformed value or a provider
  signature that no agreed key verifies answers `403 signature_invalid` (was `401 unauthorized`). A federated message
  whose own signature fails is refused as `signature_invalid` (was `invalid_signature`), the AMP 08 code.
