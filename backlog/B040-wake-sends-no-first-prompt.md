# B040 — A new agent wakes blank: no first prompt, no identity

**Status:** Done
**Type:** Bug
**Created:** 2026-11-08

## Description

Reported by Lola from today's spawns on mac-mini (v0.106.111). Juan found it. A new agent in an empty folder woke up blank: no name, no AMP identity, no instructions.

The wake starts the program and runs the `on-wake` hook only if one is set (`services/agents-core-service.ts` ~2129–2138). It never types `taskDescription`, and nothing runs `amp-init` for a new agent.

Lola's workaround, now written into her spawn procedure:

1. Send the first instruction with `POST /api/agents/<id>/task-instruction`.
2. Run `amp-init.sh`.

Both work.

## Why It's Needed

Every new agent needs a person or Lola to notice it is blank and start it by hand. If nobody does, the agent sits idle with no identity, and messages can't reach it.

## Business Case

Creating agents should be one step. A blank agent wastes Juan's time and breaks AMP until someone fixes it.

## Implementation Plan

- On a wake where `launchCount` was 0 (the first launch), after the program is ready: initialise the AMP identity if the agent has none, then type `taskDescription` as the first prompt when it is set and no `on-wake` hook is set. Reuse the task-instruction path, which already waits for the prompt and submits safely.
- Never on later wakes, so a restart doesn't repeat the first task.
- Test: a first wake sends `taskDescription` exactly once, a second wake sends nothing, and an `on-wake` hook still wins.
- Check the create flows (UI, CLI `aimaestro-agent.sh`, API), which may already send a prompt their own way, so the prompt is never sent twice.
- Effort: S.

## Fixed

- v0.106.112 (commit 3d98326d, 2026-11-08): the first wake (`launchCount` 0) types `taskDescription` as the first prompt when no `on-wake` hook is set (`firstPromptFor` in `services/agents-core-service.ts`), and runs `amp-init.sh --auto` in the launch line when the agent has no AMP keys. Tests: `tests/wake-first-prompt.test.ts`.
- v0.106.199: that first prompt could still be skipped. `loadAgents()` returns its cached array, so when the registry file had not changed during the wake, `updateAgentSessionInRegistry` raised `launchCount` on the same object the wake had read, and `firstPromptFor` then saw 1. The wake now decides before that update. Test: the B040 case in `tests/services/agents-core-service.test.ts` (fails without the fix).
- Create flows: agents are created registry-only (UI, `aimaestro-agent.sh`, API) and start their program only through wake, so the task is typed once. The task board's `task-instruction` sends `[TASK]` cards, a separate thing.
