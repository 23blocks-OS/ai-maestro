# B053 — Automated text typed into an agent's terminal answers its question

**Status:** Completed (v0.107.88)
**Type:** Bug
**Created:** 2026-12-09

## Description

While Claude Code asks a question (AskUserQuestion), its terminal takes any typed text as the answer, in the person's name. `paneShowsPermission` (lib/chat-verify.mjs) sees only permission menus. So a canvas click, a file upload notice, a reaction or an API message became the answer. Measured on Claude Code 2.1.341, 2026-12-10: the typed text opens the question's own-words row, and Enter submits it. It does not choose an option, as this item said at first.

A permission menu is not affected: that version keeps typed text out of it.

## Why It's Needed

The agent acts on an answer that the person did not give.

## Business Case

A question to a person must be answered by that person.

## Implementation Plan

1. Done: `chatPreflight` refuses text while a question is open, unless a person said it in the chat or a call.
2. Not done: message notifications (lib/notification-service.ts), scheduled prompts (lib/schedule-executor.ts) and meeting prompts type without any check. That is the delivery core: it needs a design and Juan's review.
