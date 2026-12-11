# F156 — A terminal attach that does not resize the agent's screen

**Status:** Todo
**Type:** Feature
**Created:** 2026-12-11

## Description

`/term?noResize=1`: a terminal connection that never changes the size of the agent's tmux window. Phones need it: they show the agent's full terminal, but a narrow phone attach must not narrow the window for everyone else.

Today `/term` shares one tmux client (one PTY) per agent across every viewer, and the last viewer's `resize` message sets its size (`server.mjs` ~2519-2569, `claimPtySize`). So the flag cannot just change that shared attach.

## Why It's Needed

The person who runs the fleet ruled that the phone app must show the full terminal, because sometimes the chat is not enough. Today a phone viewer resizes everyone's screen.

## Business Case

The terminal on a phone without breaking the desktop view for others; a platform that embeds AI Maestro asked for it.

## Implementation Plan

1. In `/term`, with `noResize=1`: spawn a PTY of its own for this connection, with `attach-session -f ignore-size` (tmux 3.2 or later), built by `attachCommand` in `lib/tmux-runtime.mjs` (argv, no shell). Start it at the window's current size.
2. Drop this connection's `resize` messages; typing goes through the same input path (and `withPaneLock` rules) as the shared client.
3. Close its PTY (only the tmux client, never the session) when the socket closes.
4. Remote hosts: pass the flag on the proxied worker URL (`handleRemoteWorker` extra params).
5. Tests: the attach argv has `-f ignore-size`; a resize from that client never reaches `claimPtySize`; closing the socket closes only that client. Tests use a private tmux socket, never the real server.
