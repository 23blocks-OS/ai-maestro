# F168 — Transfer carries the agent's estate (estate.yaml)

**Status:** In Progress
**Type:** Feature
**Created:** 2026-12-13

## Description

An agent moved with Transfer lost every path outside its working folder. Transfer now reads `estate.yaml` at the
root of the working folder: it leaves out what is marked `transfer: exclude`, carries `host` and `board` paths
under the home folder, and reports the rest as restored by the agent. After the move the agent gets a message to
run its own bootstrap and estate check. Spec: [docs/design/transfer-estate.md](../docs/design/transfer-estate.md).

## Why It's Needed

- A move lost documents, brains, the board and tool configuration that lived outside the working folder.
- A rebuilt `.venv` counted against the 2 GB cap.

## Business Case

Agents move between hosts. A move that loses data is one nobody trusts; a move the agent can describe and check
is one an operator can do without fear.

## Implementation Plan

1. `lib/agent-estate.ts`: parse safely, classify items, refuse unsafe paths.
2. Export: excludes in the tar and in the size count; `host`/`board` paths in `estate/`; one cap for both.
3. Import: check every path again, write under home, never over a file; report; message the agent.
4. Device reverse endpoints follow the new host's hub.
5. Tests in `tests/transfer-estate.test.ts`.
