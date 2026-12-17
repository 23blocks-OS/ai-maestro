# F163 — Wake a suspended remote agent when a message arrives

**Status:** Approved
**Type:** Feature
**Created:** 2026-12-13

## Description

A message to a remote agent (an agent in its own VM) is queued, and the agent pulls it when its VM runs. When the
platform that runs the agents' VMs has suspended the VM, the message waits until something else wakes it. F073
wake-on-message works only for local agents, and AI Maestro's own remote wake is an HTTP call to the agent server,
which does not answer while the VM is suspended. With this item, when a message is queued for a remote agent that
has `wakeOnMessage` and is not live, AI Maestro calls the platform's agent-wake hook for that agent. Spec:
[docs/design/remote-agent-wake-hook.md](../docs/design/remote-agent-wake-hook.md).

## Why It's Needed

- An agent that asked to be woken by messages does not wake when it runs in a VM.
- A platform suspends idle VMs to save money (F151). Without a wake on message, suspending an agent means it misses
  its mail until a person wakes it.

## Business Case

Suspending idle VMs is only safe to offer when a message still reaches the agent in time. This closes that gap
with a call the platform already supports, and no change to AMP.

## Implementation Plan

1. `lib/remote-wake-hook.ts`: config (`~/.aimaestro/remote-wake.json` with the URL and runtime id, the token in the
   vault as `AIM_REMOTE_WAKE_TOKEN`), the checks (configured, `wakeOnMessage`, not live, no injection flags,
   `handOverDue`, per-agent cooldown), the call with retries, the last result.
2. One call from `queueForRemoteAgent` (`services/amp-service.ts`), after the queue succeeds, fire and forget. The
   route answer does not change.
3. Doctor check `remote-wake-hook`; `[RemoteWake]` log lines.
4. `tests/remote-wake-hook.test.ts` with a fake platform endpoint.
5. The 5-minute inbox poll also asks for a remote agent with a non-empty relay queue (same checks).
6. Its own release. Off unless configured.

Decisions (Juan, 2026-12-17): 3-minute cooldown per agent; on a 403 read the vault again once; no host-wide
limiter (the platform's 429); the poll covers already-queued messages.
