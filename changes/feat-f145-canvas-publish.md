### Added
- **Save a canvas page to the project** (F145) — "Save to project" on an open page copies it to `docs/canvas/` in the agent's working directory, and says where it is. It asks before it replaces a file, and never commits. It does not work for an agent in a container or on its own machine, because the folder is not on this host.
