# B037 — Words from a device reached the agent 15 seconds after they were ready (to check)

**Status:** Completed
**Type:** Bug
**Created:** 2026-11-07

## Description

In the test of 2026-11-07, the host logged `device.input` from the MacBook at 02:06:41, and the words appeared in Lola's conversation at 02:06:56: 15 seconds later. On the next two turns they appeared within a second. The cause is not known. Lola may have been finishing another turn, or the message path waited.

## Why It's Needed

A person at a device already waits for the agent to think (10 to 12 seconds per turn in the same test). 15 more seconds makes it feel broken.

## Business Case

Talking at a device has to feel like talking to someone.

## Implementation Plan

- Read Lola's transcript and the wake-chain logs around 02:06:41: was she mid-turn, and which delivery path was used (Stop hook, prompt injection, pane push)? See the memory note on the three notification paths.
- If it is the queue behind a busy turn, decide whether device input should interrupt.
- Log the time from `device.input` to the agent's first sight of it, so this can be measured.
- Related: F082, B036. Effort: S to find, unknown to fix.

## 2026-12-02: the evidence is gone, so it is measured now

The server logs of 2026-11-07 have rotated away, and Lola's transcript on mini-lola has no entries between 01:00 and 02:24 UTC that night, so the 02:06 turn cannot be read back (the times may have been local, or another instance). Since 0.107.36 every device input logs one line: `[Devices] Input at <device> reached <agent> in <ms> ms: <how>`, where how is `seen (<proof>)`, `waiting: the agent was busy, it gets it when its turn ends`, `announced, not proven seen` or `in the inbox only`. The next slow turn shows which. If it is "busy", decide whether device input should interrupt (the plan above).

## 2026-12-10: found and fixed

The turn could be read after all: 02:06 was local time, 09:06 UTC. The agent had been idle for 25 minutes, the notice was typed once, and the host was not loaded (81% idle). Of the 25 device messages kept from 6 and 7 November, 22 arrived in under 3 seconds and two waited behind a busy turn. Only this one was slow with an idle agent.

Cause: a hook report expired after 15 minutes, an idle one too. Then terminal output decided, and any repaint in the last 30 seconds (someone opens or resizes the terminal) read as a turn. The notice waited in the queue until 30 quiet seconds had passed. The log of that night is gone, so the match is by its signs; the same wrong hold was seen in a log of December, on an agent idle for 26 minutes.

Fix: an idle report does not expire (`lib/session-idle.ts`). The next turn replaces it. A busy report still does, because an agent that dies in a turn leaves one behind.
