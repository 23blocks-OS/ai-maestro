# F141 — Task cards with stages, and partial progress in the fleet view

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09, after reading NVIDIA's "Ten lessons from building NeMo Agent Experimenter" (https://nvidia-nemo.github.io/Applied-Research/dev-notes/posts/2026-12-08-ten-lessons-from-building-nemo-agent-experimenter/)

## Description

A task card can list its stages (for example: investigate, change, test, review) with a "done when" for each. The agent ticks stages as it goes, and the card and the fleet view show how far each piece of work is, not only done or not done.

## Why It's Needed

A pass or fail hides progress: two tasks can both be "not done" while one is nearly finished. The NVIDIA post splits each task into stages and gives credit per stage. For a fleet, stages show where work is stuck and how much is really moving, which fits F138 (background work counts as Working).

## Business Case

The operator sees how far the company's work is at a glance, on the dashboard and the phone.

## Implementation Plan

1. Stages on a task card (names and "done when"), set by the person or proposed by the agent.
2. The agent-tasks skill: the agent ticks a stage when its "done when" holds.
3. The card and the fleet view show stage progress; a stage that has not moved for long feeds F013.
4. Optional: the checker of F139 confirms each stage.

Related: F138, F076 (tasks dispatched to idle agents, into review), F139, F013.
