# B052 — A canvas page's raw address runs in the dashboard's origin

**Status:** Done (v0.107.87)
**Type:** Bug
**Created:** 2026-12-09

## Description

GET /api/agents/:id/canvas?file= answers text/html with no sandbox policy, and the panel accepts messages from any window. Found by reading the code.

## Why It's Needed

Opening that address in a tab lets the page's script call every AI Maestro API.

## Business Case

Canvas pages are untrusted code and are meant to be sandboxed.

## Implementation Plan

See docs/SPEC-CANVAS.md, phase 1.
