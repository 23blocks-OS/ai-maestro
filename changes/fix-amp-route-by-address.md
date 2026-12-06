### Security
- **Mail goes to the agent that holds the address** — the router looked recipients up by the address's local part only,
  so mail to an address an agent holds under another name (an agent renamed earlier) was not found (404), and a later
  agent with that local part as its name could have received it. The full address is now resolved first, for local
  mail and for mail another host forwards (`_forwarded.original_to`); only the agent whose registration holds it gets
  the mail. Registration now also refuses an address another agent holds as an alias, and it refuses before it
  creates anything.
- **An agent cannot claim another agent's address** — `PATCH /api/v1/agents/me` let an agent set its own
  `metadata.amp` (its address) to any value; it now ignores `amp` there. A registry update that would give an agent
  an address another agent holds is refused.
