# B058 — A remote agent's terminal does not know its size

**Status:** Completed
**Type:** Bug
**Created:** 2026-12-10

## Description

The terminal of a container or remote agent redraws badly, also with one viewer. `agent-container/agent-server.js` did not follow the host's terminal (`server.mjs`) in three ways:

- It ignored `cols` and `rows` in the URL, and it never sent `history-complete`. The dashboard sends its size only after that frame, so the terminal stayed at 80x24.
- It sent the history with bare line feeds, which the browser terminal draws as a staircase.
- It sent the attach redraw and the history, so the screen showed twice.

## Why It's Needed

A person cannot read the agent's terminal.

## Business Case

Every agent in a container or on its own machine has it.

## Implementation Plan

Do as the host does. Viewers still share one size: the last one to resize sets it, as on the host (B001). Agents get it when their image is rebuilt.
