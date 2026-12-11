# F151 — A trustworthy idle signal for remote agents

**Status:** Completed
**Type:** Feature
**Created:** 2026-12-11

## Description

AI Maestro says, for an agent on a machine of its own, whether it works, waits for a person, is idle and since when, is signed out, or cannot be judged. A platform that runs the machine can suspend it when the agent is idle.

## Why It's Needed

B059 sends a word only when the state changes. One lost word leaves `idle` on an agent that works, and nothing says since when it is idle. A busy agent must never be reported idle.

## Business Case

A machine that runs all day costs money. One that stops in the middle of a task costs more.

## Implementation Plan

- The agent server reads the hook's state file every 60 s and sends `report: { state, idleMs? }` in its heartbeat: a duration, so the clocks of the two machines do not matter.
- Any doubt is `unknown`: no file, a file from another process or from before this Claude started, a Claude that another Claude started. A menu or a running turn on the screen is never idle.
- AI Maestro keeps the report with its own clock: `remote: { state, idleSince, reportedAt }` in `GET /api/sessions/activity`, and `remoteState` in `GET /api/agents`, where `unknown` and `signed_out` are always visible. It drops a report after 15 minutes.
- Suspend only on `idle`, with `reportedAt` under 3 minutes old and an `idleSince` old enough. A missing field is not idle.

Claude Code only: another program has no hook for the start of a turn, so it is `unknown`.
