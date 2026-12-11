### Changed
- **Messages go to exact agent names only** (B061, step 2) — a message no longer reaches an agent whose name only ends with the name given ("crm" for "api-crm"). AMP says a short address is the whole name. The answer is `404` and suggests the full name. A name that agents on more than one computer have is refused too, and the answer lists each full address (`name@computer.aimaestro.local`). An address that names a computer goes to that computer's agent.
- **The receiving computer delivers to the agent the sender chose** — a forwarded message carries the agent's id, and the receiving computer never chooses another one.
- **A pending agent no longer hides another one** — an approved agent with the same name on another computer gets the message.

### Fixed
- **A damaged directory file no longer fails messages** — it gave `500` instead of `404` for a name nobody has.
