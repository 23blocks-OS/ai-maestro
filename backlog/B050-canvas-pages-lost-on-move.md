# B050 — Canvas pages are lost when an agent is exported or moved

**Status:** Done (v0.107.87)
**Type:** Bug
**Created:** 2026-12-09

## Description

The export archive does not include the agent's canvas folder, and import has no step for it. Found by reading services/agents-transfer-service.ts.

## Why It's Needed

An agent that moves to another host loses every page it made, with no warning.

## Business Case

Agents move between machines; their work must move with them.

## Implementation Plan

See docs/SPEC-CANVAS.md, phase 1.
