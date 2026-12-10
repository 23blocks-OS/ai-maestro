# B053 — Text typed into an agent's terminal can answer a multiple-choice question

**Status:** Todo
**Type:** Bug
**Created:** 2026-12-09

## Description

`paneShowsPermission` (lib/chat-verify.mjs) sees a question only when its first option is "Yes" or it has the permission wording. A multiple-choice question with other options is not seen, so a chat message or a canvas click is typed into it and Enter chooses an option. Found by reading the code while fixing B051; not reproduced on a live agent.

## Why It's Needed

A message meant as text can make a choice for the person.

## Business Case

A question to a person must be answered by that person.

## Implementation Plan

1. Reproduce on a live agent with a multiple-choice question.
2. Refuse when the status feed says the agent waits for input, besides reading the pane. Both the chat and the canvas use `chatPreflight`, so fix it there.
3. Test with question menus of Claude Code, Codex and Grok Build.
