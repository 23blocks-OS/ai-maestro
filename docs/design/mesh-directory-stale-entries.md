# Stale mesh directory entries (B063)

**Status: Rules 1–6 approved and built.** Rule 1 first (read-only: the Doctor listed stale homes as information). Rules 2–6 followed on 2026-12-12, before a computer with many agents left the mesh: `syncLocal` takes an `isMine` test (`isSelf`), `transferAgent` writes the new home at step 4, and the Doctor's stale-home item has the fix `forget-host-entries` (`forgetHome` in `lib/mesh-directory.ts`).

The mesh directory (`lib/mesh-directory.ts`) keeps one entry per agent and person in `~/.aimaestro/directory/entries.json` on every computer. Computers merge each other's copies field by field (version, then time, then host id). Only an agent's home computer writes its tombstone (`syncLocal`), and a tombstone is forgotten after 180 days. Some entries are never tombstoned. They make B061 refuse messages or a new name. See [agent address rules](agent-address-rules.md), "Cases to know".

## What the code does today

Each point was checked in the code on origin/main (v0.107.111).

1. **An entry is keyed by agent id** (`agent:<id>`). A move keeps the id (`transferAgent`, mode `move`), so the target computer writes `home` into the **same** entry. A move does not leave a second entry. A clone gets a new id and a new name, so it is a different agent.
2. **A host id change.** `syncLocal` tombstones only entries whose `home` is exactly `selfId`. After a hostname drift (`hosts-config.ts`, the old id becomes an alias), the computer writes its live agents again under the new id, but an agent that went away before that first write keeps `home: <old id>` for ever.
3. **A computer that left the mesh** (retired, wiped, or removed from `hosts.json`) never writes again. Its live entries stay for ever.
4. **The move itself.** After a move the source deletes the agent, and its next `syncLocal` (the 30 s feed poll) writes `deleted: true`, because its copy still says `home: <source>`. The target never re-stamps `deleted: false` (the value did not change for it), so the merged entry says "home target, deleted" until the target's next poll. A source that sleeps through the move does the same when it wakes. It heals in one poll, but for that time the moved agent cannot be found.
5. **Who ignores stale homes.** The message route already counts only homes in `hosts.json` (`services/amp-service.ts`, `getHostById`). `nameTakenElsewhere` (`lib/agent-registry.ts`, used by create, import, rename, Docker and registration) and `sharedAgentNames` (the Doctor's `address-rules`) count every home. `getHostById` matches the id only, so an old id of a live peer counts as unknown.
6. **Entries are not signed.** The stamp's `h` is the writer's own claim. Any peer can already write any field today. The trust boundary is the network (as for the rest of AI Maestro). The rules below are about what honest code writes, so that a bug or one computer's partial view cannot erase a live agent everywhere.

## What counts as stale

An entry is **stale on this computer** when it is live (`deleted` is not true) and its `home` is neither this computer (`isSelf`) nor a host id in this computer's `hosts.json`.

There is no "superseded by a newer entry with the same agent id": one id is one entry (point 1). "The home says it does not have it" is already what the home's own tombstone says. No third computer judges that.

## Proposed rules

1. **Readers skip stale entries.** `nameTakenElsewhere` and `sharedAgentNames` count only homes that are this computer or in `hosts.json`, the same filter the message route has. This writes nothing, so it has no trust question, and it fixes the refusals on the computer that knows the host is gone. The Doctor lists the skipped entries (rule 4).
2. **The home tombstones its old ids.** `syncLocal` treats every `home` for which `isSelf(home)` is true as its own: an entry with an old id of this computer that it does not hold becomes a tombstone, and a held one is written again with the new id. This computer is the home, so this is the rule of today, with the alias list it already keeps.
3. **A move writes the new home at move time.** In `transferAgent`, step 4 (after the target proved it holds the key), the source writes `home: <target>` into the entry and saves the directory. It does not write a tombstone: the agent still lives, on the target. After that, `syncLocal` on the source sees a home that is not its own and leaves the entry alone. That closes point 4. The source is the home until that moment, so it may write it. If the source cannot write (disk full), the move still succeeds, and the old behaviour heals it in one poll.
4. **A person forgets a retired computer, in the Doctor.** `address-rules` shows one item per stale home: "`<host id>` is not in this computer's hosts, and N agent entries still name it (lola, crm, ...)". The item has the fix **Forget its entries** (`forget-host-entries`, destructive, with a confirm), through the existing closed fix list (`runDiagnosticFix`, `services/diagnostics-service.ts`, `POST /api/diagnostics/fix` and the headless router). The key is the host id. The fix checks the finding again (the host is still not in `hosts.json` and not self), then writes `deleted: true` into each live entry with that home, stamped by this computer. The tombstones travel like any other, so one click clears every computer, and a peer's copy no longer brings the entries back.
5. **No computer tombstones another's entries on its own.** A computer that removes a peer from its `hosts.json`, or does not see it for a while, only skips its entries (rule 1). Erasing them for everyone is a person's decision (rule 4). An automatic rule would let one computer with a partial or wrong `hosts.json` hide live agents on all computers.
6. **The real home always wins back.** If a forgotten computer comes back and still holds the agent, it merges the tombstone, its next `syncLocal` sees `deleted: true` differ from what it holds, and it writes `deleted: false` with a higher version. Rule 4 is therefore safe to click by mistake: the agent returns within one poll of its home being back.

## Not changed

The wire format, the merge rule, the 180-day forget, the message route's filter, and B061's rules. Only the home writes for an agent it holds.

## Computers on different versions

- The tombstones from rules 2, 3 and 4 are ordinary fields. A computer on any version since F089 merges them and passes them on, so one up-to-date computer can clear the whole mesh.
- An older computer keeps answering `409 name_taken` for stale homes (rule 1 is local) until it gets this version, or until a person uses rule 4 on any up-to-date computer.
- An older computer whose id changed keeps its old-id entries until it is updated (rule 2), or until a person forgets the old id (rule 4).
- An older source in a move writes the tombstone of point 4. The target heals it in one poll, as today.

## Risk

- Rule 1 means two computers can disagree for a while on whether a name is taken: one has the retired host in `hosts.json`, the other does not. That is the same split the message route already has.
- A tombstone is forgotten after 180 days. A computer that was off for longer than that and comes back with an old live copy brings the entry back. That is true of every tombstone today. Rule 1 and rule 4 handle it again.
- Rule 4 writes as this computer for an agent it was never home to. It is the one exception to "only the home writes", and only a person can start it, only for a host this computer no longer knows.

## Rollout, one PR each

1. Rules 1 and 4 (read filter, Doctor item and fix). This clears the cases seen in the review.
2. Rules 2 and 3 (`syncLocal` with old ids, the move write).
3. Update "Cases to know" in [agent address rules](agent-address-rules.md).

## Tests

- `lola` on retired host `old` (not in `hosts.json`) and a new `lola` created here: no `409`. With `old` back in `hosts.json`: `409`.
- `sharedAgentNames` skips a stale home. The Doctor shows the stale home as its own item, with the fix.
- The fix: tombstones every live entry of that home. It refuses when the host is in `hosts.json` or is self. After an `exchange` with a peer, the peer has the tombstones and the entries do not come back.
- The forgotten host comes back holding the agent: after its `syncLocal` and an exchange, the entry is live again with `home: old`.
- Host id `a` becomes `b` (alias `a`): an entry `home: a` that `b` does not hold becomes a tombstone; one it holds says `home: b`.
- A move: after the source's write and its next `syncLocal`, the entry is never `deleted: true` on either side, before or after the target's poll. A source that cannot save: the move still succeeds.
- An older computer (merge only, today's `syncLocal`) receives the tombstones and passes them to a third.
