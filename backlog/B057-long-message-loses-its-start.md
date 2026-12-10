# B057 — A long message loses its start

**Status:** Completed
**Type:** Bug
**Created:** 2026-12-10

## Description

A chat message of more than about 1,000 characters reached the agent without its start. The whole text goes into the pane at once, and a terminal program reads at most 1,022 bytes at a time. Claude Code 2.1.322 took each full read for a paste, the rest for typing, and sent only the typing. Measured: 17 of 20 messages cut on 2.1.322, none on 2.1.334. From 2.1.334 the text arrives whole but marked as pasted.

## Why It's Needed

The person's instruction is lost, and AI Maestro reports it as sent.

## Business Case

Agents keep the Claude Code version they started with: 43 agents on one host still ran 2.1.322.

## Implementation Plan

`paneChunks` in `lib/tmux-runtime.mjs`: pasteTextAsync and sendLiteralAsync send pieces of at most 400 bytes. The same in `agent-container/agent-server.js`. Both chat paths use them.
