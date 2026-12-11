### Changed
- **Agent names are unique across your computers** (B061, step 4) — creating, renaming, importing or registering an agent with a name that an agent on another computer already has answers `409 name_taken`, with suggestions (AMP spec 03). The check uses the mesh directory, so two computers that never meet can still make the same name; the Doctor shows those.
