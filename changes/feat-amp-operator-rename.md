### Changed
- **Renaming an agent moves its AMP address** — a rename from the dashboard (or the registry) now gives the agent
  `<new name>@<same domain>` as its primary address and keeps the old address as its alias, so mail to either reaches
  it and no other agent can take the old one. Its `config.json`, its registration for this provider and its API keys
  follow in the same step, so the next signed send verifies; keys, id and messages do not change. The rename is
  refused, with nothing changed, when another agent holds the new address or the known-key ledger ties it to another
  key. Agents still cannot rename themselves. The doctor's AMP-mailbox hint now says to rename the agent when its
  address and name differ.
