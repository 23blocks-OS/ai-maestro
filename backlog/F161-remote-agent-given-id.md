# F161 — A remote agent can be created with its own id (a restore keeps it)

**Status:** In Progress
**Type:** Feature
**Created:** 2026-12-12

## Description

`createRemoteAgent` (`POST /api/agents`, provider `remote`) always made a new UUID. A platform that restores agents
from a backup as remote agents (each in its own machine, with its old key pair) lost each agent's id. The request
now takes an optional `id`, refused when it would clash with another agent. Spec:
[docs/design/remote-agent-given-id.md](../docs/design/remote-agent-given-id.md).

## Why It's Needed

- An id that changes on restore breaks everything keyed by it (vault entry names, the agent folder, the AMP folder,
  links in the directory and in other tools).
- A platform that restores the same agent again must get the same agent, not a copy.

## Business Case

Platforms that run agents in their own machines back them up and restore them. A restore that keeps the identity
is what makes that safe to offer.

## Implementation Plan

1. Optional `id` in the create request for a remote agent; a UUID, stored in lower case.
2. Refuse (409) when the registry has the id (soft-deleted too), when the mesh directory has it live on another
   computer, or when this host kept another public key for it.
3. Revoke AMP API keys left for the id (a purge does not revoke them) before the new registration.
4. Without `id`, unchanged. Server texts in es, ja, ko. API docs. Tests in `tests/remote-agent-create.test.ts`.
