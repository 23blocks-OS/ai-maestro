### Fixed

- **Move an agent to a computer where it was deleted before** (#1325) — it came back with a new id and without its messaging identity. It now keeps its id, key and address. When another live agent there has the same id, the move is refused before anything is written.
