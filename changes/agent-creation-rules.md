### Security
- **An agent runs a known program** — the path of a program is no longer accepted. A computer that starts an agent through its own script lists that script in `AIMAESTRO_ALLOWED_PROGRAMS`; without it, that agent does not start and says why. A new agent always has a program; an existing agent can still be woken with the terminal only.
- **People who come in through a sign-in module are members, not owners** — they read, use boards and messages, and talk to agents that run on their own machine. They cannot create agents, type into sessions, start anything on the computer or pair a phone, and what they write (messages, card comments) reaches only agents that run on their own machine. They cannot approve held messages, and their requests never count as coming from another host. The shared access token is not affected.
- **Documents and code are indexed from the agent's own folder only** — a path outside it, a link that points out of it and a caller's own file patterns are refused or left out. `docs-index.sh` and `graph-index-delta.sh` with another project's path now answer with an error. Conversations are read only from conversation files.

### Added
- **Access log** — `~/.aimaestro/logs/access.jsonl` records who created an agent, sent a command, opened a terminal or asked for a pairing code, with the caller and the address, and each refusal.
