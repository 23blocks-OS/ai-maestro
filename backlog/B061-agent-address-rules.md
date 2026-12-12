# B061 — A message can reach the wrong agent: name and address rules

**Status:** Completed (v0.107.98)
**Type:** Bug
**Created:** 2026-12-11

## Description

A message can reach an agent whose name only partly matches, and the receiving computer chooses again. Two computers can have agents with the same name. A pending agent hides an approved one. The extra AMP addresses in Settings do nothing. A recreated Docker agent keeps its old key record.

## Why It's Needed

A message reaches the wrong agent, and the sender is not told.

## Business Case

Messaging must be correct before more companies run many agents on several computers.

## Implementation Plan

See `docs/design/agent-address-rules.md`. Approved by Juan on 2026-12-11; steps 1 to 5 shipped in v0.107.98.
