# F158 — Remote agents follow the load balancer model: registered, healthy, draining

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-11

## Description

A remote agent's state on the page comes from two facts today (`lib/agent-runtime-kind.mjs` `liveRuntime`): a heartbeat younger than `HEARTBEAT_LIVE_MS` (120 s; the agent server beats every 60 s), and `deployment.cloud.status`, which hibernate sets to `stopped` and wake to `running`.

When a platform suspends the agent's machine (memory kept, the program frozen), nothing tells AI Maestro. The page shows the agent running until the beat is 2 minutes old, and in that window its chat and terminal sockets fail.

Load balancers solve the same problem (an AWS ALB target group, for example). Two separate facts decide if a member gets traffic:

- **Registration:** the orchestrator says if the member is in service. It deregisters a member before it stops it (`DeregisterTargets`), and registers it again after.
- **Health:** the balancer's own checks say if the member can serve. It marks a member unhealthy after 2 to 3 failed checks, and healthy after 2 to 3 good ones.

A member gets traffic only when it is registered and healthy. A new member starts as `initial` until it proves healthy, and a member that leaves is `draining` while in-flight work ends.

## Why It's Needed

- The page is wrong for up to 2 minutes after a suspend, and the person gets a broken chat in place of a Wake button.
- The same 2 minutes apply to any remote agent whose machine dies or loses its network, not only a suspended one.
- A route that only sets `cloud.status` (asked by tct-cto) has two problems. It is a second source of status, and nothing clears it if the machine resumes without a wake.

## Business Case

Platforms that put idle agent machines to sleep save money. The page must show the truth at once, or people stop trusting the status.

## Implementation Plan

Status stays one fact on the server (`services/sessions-service.ts` `getActivity` → `lib/agent-presence.ts` → the browser store); this adds inputs to it, no view logic.

1. **Registration (the platform's word):**
   - `POST /api/agents/<id>/deregister` sets `cloud.status` to `stopped` without touching the machine. The platform calls it before it suspends the machine, and the page shows the agent hibernating, with Wake.
   - Wake registers it again, as today.
   - A route and a headless-router entry, through `setRemoteCloudStatus`, for remote agents only. Document it in `docs/api`.
2. **Health (our own data, push not pull):**
   - The heartbeat stays the health check. AI Maestro never probes the machine, because on some platforms an incoming request starts a sleeping machine.
   - Unhealthy after two missed beats: lower `HEARTBEAT_LIVE_MS` from 120 s to about 90 s, and show such an agent as unreachable, not running.
   - Check first what else reads `HEARTBEAT_LIVE_MS`.
3. **`initial` after a wake:**
   - Show the agent as starting until the first beat after the wake whose status report shows a program in the pane.
   - The beat alone cannot be the signal, because a hibernated agent's server beats too.
4. **Draining:** suspend only on F151 `idle` (the platform's rule already), so no turn is cut. Nothing to build here; document it for platforms.
5. **Tests:**
   - Deregister shows hibernating at once, and wake clears it.
   - Two missed beats show unreachable.
   - A wake shows starting, then running after a beat with a program.
   - A local agent is unchanged.
   - An agent on another host is unchanged.

Open question for review: should `deregister` also be called by our own hibernate path, so there is one way into the stopped state?
