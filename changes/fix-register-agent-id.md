### Security
- **Registering an agent cannot overwrite other files** — `POST /api/agents/register` used the id it was given as a file name without checking it.
