# B039 — Wake started a new agent on the default model, not the record's (to check)

**Status:** Done
**Type:** Bug
**Created:** 2026-11-08

## Description

Reported by Lola from today's four agent spawns on mac-mini (v0.106.111). `POST /api/agents/<id>/wake` with `startProgram: true` started Claude Code on the tool's default model (Sonnet 5.5), although the agent's record says `claude-opus-5-5`. the agent confirmed the model from its own pane.

Checked on 2026-11-08, and the report does not match the code on main:

- On main, `lib/launch-command.ts:47` does fall back to the record (`options.model` if set, else `input.model`). The wake passes `model: agent.model` (`services/agents-core-service.ts` ~2092). mac-mini runs the same code (fb93a54).
- On mac-mini now, one new agent's record has `model: 'claude-opus-5-5'` and no `launchOptions`. Its running `claude` (started 13:47 MT) has `--model claude-opus-5-5`. The agent was created at 13:22 MT, and `launchCount` is 1.
- A likely order of events: the agent was created and woken before the model was written to the record (by the create call or a later PATCH), then restarted. Not proven, because mac-mini's server log wasn't found where expected.

Seen at the same time: another agent's `claude` on mac-mini runs with `--model claude-fable-5-1 --model claude-fable-5-1`. The model is in `programArgs` and in `model`, so the builder adds the flag twice. It is harmless today, but the second flag silently wins if they ever differ.

## Fixed

Fixed in v0.106.112 (commit 3d98326d, 2026-11-08); this file stayed at Todo by mistake (checked 2026-11-13).

- Creating an agent (`createSession`, `services/sessions-service.ts`) now passes the registered agent's model to `buildLaunchCommand`, as the wake does. Before, a new agent started on the tool's default model and only a later wake used the record's.
- `lib/launch-command.ts` drops a `--model` from the extra arguments when a model is chosen, so there is one `--model` (the launch options' model, else the record's).
- Tests: `tests/launch-command.test.ts` (one `--model`; options win over the record) and `tests/create-session-launch.test.ts` (a registered agent with a model starts on it). 38/38 pass on main (0.106.194).

## Why It's Needed

An agent that runs on the wrong model costs more, or works worse, without anyone noticing. Lola now checks the pane after every spawn.

## Business Case

Spawning agents is routine. The model is a cost and quality choice, so it has to hold every time.

## Implementation Plan

- Reproduce: create an agent through the same path Lola used (her spawn procedure, `procedures/spawn-agent`), with a model, and wake it. Check the record and the process command line before and after the wake.
- If the create path writes the model after the first wake, write it before, or make create-and-wake one step.
- Strip `--model` from `programArgs` when `model` is set (or refuse both), in `lib/launch-command.ts`.
- Test: a wake builds exactly one `--model`, from the options, else the record.
- Effort: S.
