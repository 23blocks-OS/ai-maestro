### Security
- **A stranger in a shared workspace is no longer shown as a colleague** — some providers put free agents of people who do not know each other in one workspace (`agents.crabmail.ai`). For mail this host collects from an outside provider, the same workspace was enough to call a sender verified. Now the provider must say so too, as the command-line tools already required.

### Fixed
- **Mail keeps arriving after an agent moves to its own workspace at a provider** — AI Maestro asks the provider for the agent's current address (once an hour, and when mail comes for an address it does not know), saves it, and still accepts mail to the former address. Before, mail to the new address was refused.
