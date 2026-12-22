### Added

- **A deleted agent can be restored for 30 days**, with its messages, its identity and its name: Settings > Deleted agents (all hosts), or `POST /api/agents/<id>/restore`. Before, a delete erased its messages and its identity at once. A restore is refused while another agent has its name or its folder. After 30 days its messages and identity are removed; its project folder and its other data stay, as before.

### Changed

- A delete now stops the agent at once everywhere: its API keys end, messages signed with its key are refused, and the program of a container or remote agent stops. An agent that deletes itself can be restored by its operator.
- The delete dialog says what really happens.
