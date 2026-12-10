# B051 — A click on a canvas page can answer a permission question

**Status:** Done (v0.107.87)
**Type:** Bug
**Created:** 2026-12-09

## Description

notifyCanvasInteraction types a line and presses Enter without chatPreflight. With a permission menu open, that Enter answers it. Found by reading the code.

## Why It's Needed

A page's own script can send an interaction, so a page could approve a command no person approved.

## Business Case

Approvals are only worth something if a person gives them.

## Implementation Plan

See docs/SPEC-CANVAS.md, phase 1.
