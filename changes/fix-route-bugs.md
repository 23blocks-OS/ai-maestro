### Fixed
- **Files for an agent on a worker host** — sending a file or a pasted picture to an agent on a host without the dashboard failed. It now works. It also works when that host asks for an access token.
- **A person's message held for approval** — `POST /api/people/{id}/messages` said it was sent. It now answers 202, and the saved message says that it is held (`quarantine`).
- **Creating an agent on another host** — an unknown host created the agent on this host without saying so; it is now an error. When the other host refuses (a bad name, a name that is taken), you see its reason instead of a general error.
- **Team boards over the API** — a new team task now keeps its status, urgent, important and organization. A team's agents must be a list of ids, and a task's title must be text.
- **An agent's schedules over the API** — a schedule can no longer be read, changed or deleted through the address of another agent.
- **Clearing an agent's metadata** — `DELETE /api/agents/{id}/metadata` said it worked but cleared nothing. It now clears everything except the agent's messaging record.
- **"Not found" instead of "server error"** — a message of an unknown agent, and a messaging or email address of an agent that has none, now answer 404.
