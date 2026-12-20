### Fixed
- **Re-registering an agent on a provider with the AMP tenant inbound policy** — such a provider (spec 19.4) answers `403 tenant_access_denied` instead of asking for a proof, so `amp-register` stopped there. The plugin (1.19.74) now proves the agent's key and retries once.
