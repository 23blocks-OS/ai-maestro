### Security
- **Federation provider keys follow AMP 06 "Caches and Trust"** — the key that authenticates a federated deliver now
  comes only from `https://<domain>/.well-known/agent-messaging.json` (no more `api.<domain>` fallback) and must agree
  with the domain's `_amp._tcp` TXT `pubkey` fingerprints when it has any. `public_keys` (key rotation) is accepted, as
  hex or PEM. A signature that fails gets one fresh re-fetch (at most once per domain per minute) before it is refused.
  Only a 404 (or a redirect, which is not followed) means "no document"; any other non-2xx answer is a lookup failure.
  Not done here: following the one redirect the spec allows (to a document that lists the domain in `hosted_domains`),
  configured `provider_keys` pins (no such setting exists yet), and the federation rate limit, which still runs before
  authentication, so anyone can spend a provider's quota by sending its name in `X-AMP-Provider`.

### Changed
- **Federation deliver answers** — a key lookup that cannot complete (DNS timeout or SERVFAIL, a well-known answer other
  than 2xx, 404 or a redirect, network or TLS error), a TXT/well-known disagreement or a used-up re-fetch budget answers `503 provider_key_unavailable` with
  `Retry-After`, so the sending provider retries. A completed lookup with no key, a malformed value or a provider
  signature that no agreed key verifies answers `403 signature_invalid` (was `401 unauthorized`). A federated message
  whose own signature fails is refused as `signature_invalid` (was `invalid_signature`), the AMP 08 code.
