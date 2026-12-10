# B055 — A message notice is typed into the line a person is writing

**Status:** Todo (design for review: docs/DESIGN-TYPING-GUARD.md)
**Type:** Bug
**Created:** 2026-12-10

## Description

While a person types in an agent's terminal, an arriving message is added to their unfinished line, and Enter sends both as one prompt. Measured on Claude Code 2.1.341. An agent that waits for its person counts as idle, so the idle rule does not prevent it.

## Why It's Needed

The person loses control of what they send, and the agent acts on an unfinished instruction.

## Business Case

People who work in the terminal see this every day.

## Implementation Plan

See docs/DESIGN-TYPING-GUARD.md. It is the delivery core: code only after the review.
