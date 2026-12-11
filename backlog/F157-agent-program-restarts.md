# F157 — An agent's program starts again; the pane is never left at a shell

**Status:** Done
**Type:** Feature
**Created:** 2026-12-11

## Description

The agent server types the agent's program into the pane's shell (`agent-container/agent-server.js` ~717 on wake, ~1092 at start) and does not watch it afterwards. When the program exits (for example Claude with no login), the pane falls back to a raw shell, and the person opening the agent must type `claude` themselves.

1. The agent server remembers the program (and args) it was woken with. When the pane is back at the shell (it already knows this, F151 `paneInfo` / status report), it starts the program again with a back-off: for example 5 s, 30 s, 2 min, then every 10 min, reset after a run of 5 minutes or more. Hibernate stops it for good.
2. When the program cannot start because no credential is set (F151 reports `signed_out`), it does not loop. The pane shows one plain line ("Claude is not connected for this agent. The owner connects it in Settings.") instead of a prompt, and the program starts again when a credential is placed.
3. Text that people read goes through the agent server's messages (es, ja, ko as the page does).

Open question: the same rule for local agents on an AI Maestro host (server.mjs), or remote agents only.

## Why It's Needed

A person who opens an agent expects the agent, not a terminal. Today a missing login or a crash leaves a raw shell, and the person must know to type the program name.

## Business Case

Platforms that run many remote agents for people who are not developers; the person who runs the fleet called the raw shell unacceptable.

## Implementation Plan

1. Agent server: `desiredProgram` (the program and its args) set by wake, cleared by hibernate, and saved to a file in the agent's home, so a restarted agent server (for example after a token rotation, F154) restarts the same command while the program keeps running in tmux; a watcher on the status report tick restarts with the back-off above; every typed start goes through `withPaneLock` as today.
2. The signed-out state: show the line (for example `clear; printf` through the same typed path, or a small wrapper) and wait for the credential file to appear.
3. Tests on a private tmux server: a program that exits is started again; back-off grows; signed-out shows the line and does not loop; hibernate stops it.

**Any program, not only Claude:** the restart and the signed-out line hold for whatever program the agent was woken with (Claude Code, Codex, Gemini CLI or another); the line names that program.
