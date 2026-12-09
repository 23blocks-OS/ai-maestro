# F089 — One pattern for the mesh: a directory on every host

**Status:** In Progress (steps 1 and 2 in 0.107.40 and 0.107.41; part of step 3 in 0.107.42, B033: message sender names come from the directory; left: names in every view, public keys and revocation, teams, projects and orgs. Spec: [docs/SPEC-MESH-ENTITIES.md](../docs/SPEC-MESH-ENTITIES.md))
**Type:** Feature
**Created:** 2026-11-06

## Description

Every entity known across the town (agents, people, teams, projects, organizations) follows one pattern: every host keeps
a copy of what is needed to find, name and verify it, any host can change identity data, and one generic sync merges it per field. Delivery
stores and forwards, so it does not depend on the recipient's host being awake.

## Why It's Needed

Juan's rule (2026-11-06): if agents sync between hosts, humans do too; concepts and patterns come first. The audit found that only
hosts sync. Agents and people are found by asking peers at the moment of need, teams exist on one host, and anything on a sleeping
host stops existing for the mesh.

## Business Case

- Reliability: a laptop going to sleep must not make a person or an agent disappear.
- Cost: every later feature (devices, org visibility, host join) stops inventing its own answer.

## Implementation Plan

Steps and decisions are in the spec, sections 6 and 7; how every host writes is in section 8. Research:
[docs/RESEARCH-DIRECTORY-REPLICATION.md](../docs/RESEARCH-DIRECTORY-REPLICATION.md). Builds on the peer exchange that hosts use. Replaces `lib/agent-directory.ts`
sync. Absorbs part of F057; F074 and F075 follow it.

- Effort: L, in steps.

## Step 1 done (0.107.40, 2026-12-02)

- `lib/mesh-directory.ts`: entries `{type, id, fields}`, each field `{value, v, t, h}`. `mergeEntry` takes a field when its stamp is newer (version, time, host); `writeLocal` stamps only values that changed, so the gossip stops; `syncLocal` writes what this host holds and tombstones what it was home to and no longer holds; tombstones are dropped after 180 days; stamps more than 10 minutes ahead are refused. `lookupAddress` and `lookupEntity` read the cache (`globalThis`, shared with the Next routes).
- `lib/mesh-directory-own.ts`: this host's live agents (name, label, title, every address from `agentAddresses`) and people (name, active, `p-<id>@...`); the feed's list; merging a peer's entry, with disk writes batched.
- `server.mjs`: mesh feed `directory` (polled every 30 s, the whole copy), merged on `onRemoteChange`. Unlike the other feeds' copies, what is merged is kept when the peer goes quiet.
- A home move converges: the old home's tombstone can outrank the new home's untouched `deleted` flag for one poll; the new home's next sync rewrites it, and the old home leaves an entry whose home is elsewhere alone.
- Tests: `tests/mesh-directory.test.ts`, including three hosts on real mesh sockets in a chain (the far host learns the entry through the middle one and keeps it after the owner stops).
- Shortcuts: the feed sends the whole copy (small: about 100 entries), not the per-host change vector of section 8; the 5-minute full list repairs anything missed. Not in step 1: public keys and revocation (decision 4), teams, projects and orgs (step 4).

## Step 2 done (0.107.41, 2026-12-02)

Routing reads the directory when no host answers, and the sender's host stores and forwards (`lib/mesh-outbox.ts`). One path for agents and people. Details in B034. Next: step 3, names from the directory in every view (B033).
