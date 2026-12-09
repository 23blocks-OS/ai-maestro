# F140 — Memory keeps what was tried and rejected, with the reason

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-09
**Requested by:** Juan, 2026-12-09, after reading NVIDIA's "Ten lessons from building NeMo Agent Experimenter" (https://nvidia-nemo.github.io/Applied-Research/dev-notes/posts/2026-12-08-ten-lessons-from-building-nemo-agent-experimenter/)

## Description

An agent's long-term memory records decisions and facts, but not "we tried X, it did not work, because Y". Add that as a kind of memory card: the attempt, the result, the reason it was rejected, and what it relates to. Recall brings it up when the agent is about to try the same thing again.

## Why It's Needed

Without it, an agent (or the next session of the same agent) repeats failed fixes. The NVIDIA post keeps a tree of every attempt, its hypothesis and its result; when a problem came back, that record pushed the system to a different fix instead of the one already rejected.

## Business Case

Fewer repeated mistakes, and a history a person can read to see why the obvious fix was not used.

## Implementation Plan

1. A card type for a rejected attempt (attempt, result, reason, related entity), written by consolidation when a session shows a fix that was tried and reverted or abandoned.
2. Recall: match it when the agent works on the same entity or proposes the same change.
3. Show these cards in the memory view.
4. Measure with F007: does the agent avoid the rejected attempt when the card is recalled?

Related: F007 (does recalled memory change behaviour), F008 (lessons become skills).
