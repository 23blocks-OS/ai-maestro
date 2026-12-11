# F155 — A "no terminal here" mode for the page

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-11

## Description

When a proxy in front of AI Maestro refuses the terminal socket (`/term` without `chatOnly=1`), the terminal view shows "terminal disconnected", and Retry cannot work. An example is a phone app's in-app browser, where a phone must not change the size of an agent's tmux screen. Give the page a mode where it opens no terminal and says "Terminal not available here" instead. Chat, status and messages keep working.

Already works today, without this feature:
- Status has its own socket, `/status` (`hooks/useSessionActivity.ts`). It never waits on the terminal.
- Chat uses `/term?chatOnly=1`, which never attaches a PTY (`server.mjs` ~2300). A proxy can let it through.

## Why It's Needed

A platform that embeds AI Maestro in a phone app reported it: the page looks broken, with every agent shown as disconnected.

## Business Case

Platforms that put AI Maestro inside their own apps need a page that degrades cleanly when the terminal is not allowed.

## Implementation Plan

1. The signal: a response header set by the proxy (`X-AIM-No-Terminal: 1`, read from a small endpoint or the page response) or a query flag. Pick one. A proxy can set either.
2. In the mode: `TerminalView` and `WtermView` open no socket and show the message (through `t()`, es/ja/ko); the agent opens in chat by default.
3. Test: in the mode, no `/term` socket without `chatOnly=1` opens.
