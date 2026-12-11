# B059 — A remote agent's status never reaches AI Maestro

**Status:** Completed
**Type:** Bug
**Created:** 2026-12-10

## Description

`GET /api/sessions/activity` did not list what a remote agent does. Its hook asked `GET /api/agents` and posted to `/api/sessions/activity/update`, and an agent's token opens only its own heartbeat. The heartbeat that did arrive, from its agent server, says `active` every minute, so the dashboard showed Working.

## Why It's Needed

An idle machine can be put to sleep only when AI Maestro knows that its agent is idle.

## Business Case

A machine that runs all day costs money.

## Implementation Plan

- The hook of a remote agent (`AIM_AGENT_ID`, `AIM_SERVER_URL` and `AIMAESTRO_HOST_TOKEN` set) sends `hookStatus`, `notificationType` and `background` in its heartbeat, and makes no other call.
- AI Maestro takes them after it checks the token, for that agent only.
- A heartbeat without `hookStatus` says only that the machine is up.

A missing entry is not idle: a report expires after 15 minutes, and one long command can be silent for longer.
