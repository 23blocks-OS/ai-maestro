# B046 — A deleted agent's device key stays in its backup, and export leaves devices behind

**Status:** Completed
**Type:** Bug
**Created:** 2026-12-09

## Description

Two gaps in how an agent's devices (ADP) follow the agent:

- **Delete keeps the key.** Before a hard delete, `backupAgentData` (`lib/agent-registry.ts`, around line 1049) copies the whole agent folder into a backup. That copy includes `devices/` and the agent's device key. The agent is gone, but a key that devices trust is still on disk.
- **Export leaves devices out.** The export zip (`services/agents-transfer-service.ts`, around lines 460-517) adds the database, avatar, messages, skills, hooks, keys and registrations, but not `devices/`. An agent imported elsewhere loses its devices.

The delete dialog also does not say that the agent's devices will stop working.

## Why It's Needed

A device key is a credential: whoever holds it can speak to the agent's devices as that agent. A backup that keeps it after the agent is deleted is a key nobody knows is still there. And agents move between hosts by design, so export and import must carry their devices.

## Business Case

Devices (the kiosk, the toy) are the part of an agent people see. Losing them on a move, or keeping a working key after a delete, breaks trust in both directions.

## Implementation Plan

1. Delete: leave `devices/` (or at least the device key) out of the backup, or encrypt it with the rest of the backup if the backup must restore devices; say in the delete dialog which devices stop working.
2. Export: add `devices/` to the export zip (the key only when the export is encrypted or the user asks for it); import restores it; the devices see the same key.
3. Tests: a delete leaves no device key in the backup; export then import keeps the devices.

Related: F081 (devices follow the agent through export, import, moves and delete), F079.
