# B063 — Stale mesh directory entries refuse a unique name

**Status:** In progress. Rule 1 approved and built (simplest first); rules 2–6 later, as guardrails are needed
**Type:** Bug
**Created:** 2026-12-12

## Description

The mesh directory (`~/.aimaestro/directory/entries.json`, `lib/mesh-directory.ts`) keeps entries that no computer ever tombstones: those of a computer that left the mesh, and those under an old host id after a hostname drift. A move also marks the agent deleted for one poll. These entries make `409 name_taken` refuse a legitimate create, import or rename, and the Doctor's `address-rules` shows names as shared that are not. Today the only fix is to delete them by hand on every computer, and a peer's copy brings them back.

## Why It's Needed

B061 made names unique across the mesh. Its checks are only as right as the directory they read.

## Business Case

A person who retires or renames a computer should not have to edit JSON on every other computer to reuse an agent name.

## Implementation Plan

See [docs/design/mesh-directory-stale-entries.md](../docs/design/mesh-directory-stale-entries.md). In short: readers skip entries whose home is not in `hosts.json`; the home tombstones its old ids; a move writes the new home at move time; the Doctor offers "Forget its entries" for a retired computer, which writes tombstones that travel to every computer. Approved 2026-12-12: rule 1 first (readers skip stale homes; the Doctor lists them as information, no fix), the other rules later as guardrails are needed.
