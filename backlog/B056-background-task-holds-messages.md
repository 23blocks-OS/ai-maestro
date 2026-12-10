# B056 — A background task holds an agent's messages back

**Status:** Completed (v0.107.89)
**Type:** Bug
**Created:** 2026-12-10

## Description

An agent that ends its turn with a background task still listed gets its messages up to 15 minutes late, although it waits at its prompt. Recorded on a live agent: the Stop event listed one background task, and the agent stayed busy until the 15-minute limit on hook reports.

## Why It's Needed

F138 reports such an agent as `active`, so the dashboard shows Working. Message delivery read `active` as "in the middle of a turn" and deferred every notice.

## Business Case

Agents that run builds, monitors or subagents are the busiest ones, and they get their messages last.

## Implementation Plan

The dashboard does not change. The hook also sends the number of background tasks, and the idle rule (`lib/session-idle.ts`) treats `active` with background work as idle, because the turn is over. A new prompt, or a tool batch of the agent's own, removes the mark. The typing guard (B055) still protects a person's unfinished line and an open question.
