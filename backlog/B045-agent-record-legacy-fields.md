# B045 — The agent record still carries legacy fields and migrates on every read

**Status:** Done (2026-12-01). Registry schema 1 (`registry.schema.json` beside `registry.json`): the migrations run once, with a copy kept at `registry.json.pre-v1`; every save stores the current shape (`storedAgent` → `migrateRecord`). The model lives on `agent.model` only. `name || alias` fallbacks are gone (181). Listing-only fields are on `AgentView`, not `Agent`. Not done: the four "runtime" names, which need their own change.

## Description

- `alias` is deprecated but read in about 280 places as `name || alias`.
- Migrations run inside `loadAgents()` on each stale read and write the file (`claudeArgs` to `programArgs`, `migrateExperiments`, `backfillRuntime`).
- The model lives in three places: `agent.model`, `launchOptions.model`, and `--model` in `programArgs`.
- Four fields are called "runtime" (`runtime`, `runtimeMode`, `lastRuntime`, `session.runtime`) plus `deployment.type`.

## Why

Every reader has to know the history of the record. A missed fallback is a bug that shows only for old agents.

## Business Case

Fewer "works for new agents, breaks for old ones" bugs, and a smaller agent core.

## Implementation Plan

1. Add `schemaVersion` to the registry file. Run each migration once, in order, at load, and write the result once.
2. In that migration: backfill `name` from `alias`, move the model into `launchOptions.model`, and strip `--model` from `programArgs`.
3. Remove the `alias` fallbacks, then rename the deployment `runtime` field (for example `deploymentKind`).
4. Live-only fields are already stripped at save (`storedAgent`, lib/agent-registry.ts). Next, move them to an `AgentView` type.
