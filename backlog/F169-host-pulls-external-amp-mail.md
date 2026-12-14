# F169 — The host pulls external AMP mail for its agents

**Status:** Approved
**Type:** Feature
**Created:** 2026-12-13

## Description

An agent on a full AI Maestro host with an outside AMP registration (`registrations/<provider>.json`) gets that
provider's mail only when it runs `amp-fetch.sh` itself; nothing on the host pulls. The host should pull each local
agent's outside registrations every minute, after a wake and on request (`POST /api/agents/:id/amp/fetch`, for a
gateway), with the agent server's pull loop shared, and deliver each message through the federation intake
(signature, pins, policy, `deliver()` and its wake paths). Spec:
[docs/design/full-host-external-pull.md](../docs/design/full-host-external-pull.md).

## Why It's Needed

- Mail from outside waited an hour in a real case, until the agent happened to fetch.
- Fetched mail skips the host's policy and signature checks (F164); mail the host pulls goes through them.

## Business Case

Teams reach outside agents through providers. Mail that arrives in a minute, through the same checks and
notifications as local mail, is mail people can rely on.

## Implementation Plan

1. `lib/amp-pending-pull.mjs`: the agent server's pull cycle, shared (container copy plus drift test).
2. `intakeExternalMessage` out of `deliverFederatedUnrecorded`; pulled messages go to the pulling agent only.
3. Durable write (`fsync` plus `link()`), per-agent pulled-ids ledger, ack after write; one wake per cycle.
4. `lib/external-pull.ts` host loop: stagger, concurrency cap, per-provider and per-registration backoff.
5. Wake schedules a pull; `POST`/`GET /api/agents/:id/amp/fetch` with headless parity; transfer pauses the pull.
6. Profile switch and status; `AIM_EXTERNAL_PULL=on|shadow|off`.
7. Tests in section 10 of the spec.
