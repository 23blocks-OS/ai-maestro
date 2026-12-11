# B060 — A remote agent shows offline for a minute after a wake

**Status:** Completed
**Type:** Bug
**Created:** 2026-12-10

## Description

The agent server sends its first heartbeat as soon as it listens. When the agent and AI Maestro start together, AI Maestro is not up yet, the heartbeat fails, and the next one is 60 s later. Measured by tct-cto: AI Maestro answers at 7 s, the agents show online at 63 s.

## Why It's Needed

After every wake, the agents look offline for a minute.

## Business Case

Machines that sleep when idle cost less, and only if waking them is quick.

## Implementation Plan

After a failed heartbeat, try again in 1, 2, 4, 8, 16 and 32 s, then at each 60 s interval. A success starts the count again.
