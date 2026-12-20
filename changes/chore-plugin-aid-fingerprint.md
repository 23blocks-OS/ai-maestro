### Fixed
- **Plugin 1.19.76: the AID key fingerprint follows AMP spec 02** — `aid-helper.sh` hashed the whole DER SPKI and preferred a stored config value. It now computes `SHA256:` + base64 of SHA-256 over the raw 32-byte Ed25519 key, always from the agent's public key (agentmessaging/agent-identity#37). Agents registered with an AID auth server under the old fingerprint must register again.
