# F136 — Agent status from OSC 7501 (the Program Status Protocol)

**Status:** In Progress (steps 1, 2 and 4 in 0.107.63; left: step 3, Claude Code under tmux, which waits for tmux 3.9, and showing the blocked message)
**Type:** Feature
**Created:** 2026-12-04
**Requested by:** Juan, 2026-12-04 (after reading about Rex and OSC 7501)

## Description

OSC 7501 lets a terminal program report its own state: `ESC ] 7501 ; state=<s>:app=<name>[:kind=<k>][:msg=<base64>] ST`, with `state` one of idle, working, done, blocked, error, clear, and `kind` (with blocked) one of permission, question, auth. Spec: https://www.superlogical.com/rex/docs/build/program-status (Superlogical, the Rex and Ghostty team; generic, not tied to Rex).

Read these reports from each agent's pane and use them as the first input to agent status, before hooks and pane readback. Working / Needs you / Ready still come from one place (`getActivity`, `lib/agent-presence.ts`); this adds a signal there, not a new status path.

## Why It's Needed

Status today comes from Claude Code hooks plus reading pane text: both break when a harness changes its UI, and agents without hooks (Codex and others) get weaker state. Agents now print their state themselves.

## Measured on 2026-12-04 (macOS, tmux 3.6a, private tmux socket)

| | Claude Code 2.1.336–2.1.337 | Codex 0.174.0 |
|---|---|---|
| Sends reports | Only after the terminal answers its query `ESC]7501;?` | Always, without a query |
| Under plain tmux | **Nothing**: tmux does not answer the query, and answers the DA1 that follows itself, so Claude turns the feature off for the session | All reports arrive |
| States seen | idle (start), working, done (stays until the next prompt), blocked + kind=permission + msg (base64 of the full approval text, e.g. the Bash command), idle (after Esc), clear (exit) | idle, working, done, idle (typing), blocked + kind=permission (no msg), clear |
| Terminator | BEL | `ESC \` |

- `tmux pipe-pane -o` copies the pane's raw output, and keeps every report byte for byte; the pane text stays clean.
- Typing the answer into the pane through `pipe-pane -I` comes too late (tmux has already answered DA1). A small pty proxy between tmux and Claude, which answers the query and passes everything else through, works: all reports arrived.
- No environment variable or setting turns Claude's reports on. `CLAUDE_CODE_DISABLE_TERMINAL_TITLE` turns them off.
- Claude decides once, at start: agents already running will not begin to report.

## Business Case

- One status signal for every harness that supports the spec (Claude Code, Codex; others reported).
- "blocked, kind=permission" is exactly Needs you, without reading the screen.
- The terminal layer gets easier to change: tmux, herdr and Rex give the same signal (see F026).

## Implementation Plan

1. Reader: once per pane, `tmux pipe-pane -o -t <session> '<reader>'` (argv, `lib/tmux-safe.mjs`). The reader keeps only `ESC]7501;...(BEL|ESC\)`, caps a report at 4096 bytes, drops reports with control characters in msg or title, and passes `{state, kind, app, msg}` to the server. Effort: S.
2. `getActivity`: use the latest report when there is one: working → Working; blocked → Needs you (with the decoded msg as the question text); idle, done → Ready; error → Ready with an error mark; clear or exit → fall back to the current inputs. Hooks and pane readback stay as the fallback. Effort: S.
3. Claude under tmux: superseded by tmux master (2026-11-12), which answers the query and keeps the status per pane; wait for tmux 3.9 (see the research). Earlier idea: launch Claude through a pty proxy that answers `ESC]7501;?` with the spec's reply (about 30 lines; passes resize). Alternative: ask tmux upstream to answer or pass through the query. Decide after steps 1–2 with Codex. Effort: M.
4. Tests: a fixture stream with both terminators, split reads, bad base64, oversized reports. Multi-host: the reader runs on the agent's host; the state travels in the existing activity feed.

## Risks and Open Questions

- pipe-pane allows one pipe per pane. AI Maestro does not use pipe-pane today (checked 2026-12-04).
- The blocked msg carries the command text: treat it as untrusted text where it is shown.
- The proxy adds one process per Claude agent, and must not split a query across reads.
- kind=question and kind=auth not yet observed.

## Sources

- Research, adoption and how others do it without tmux (2026-12-05): [docs/research/osc-7501-program-status.md](../docs/research/osc-7501-program-status.md)

- Spec: https://www.superlogical.com/rex/docs/build/program-status
- Rex: https://www.superlogical.com/rex
- Test scripts and raw captures were kept outside the repository (session scratch), 2026-12-04.

## Progress

- 2026-12-04, steps 1–2: `lib/osc7501.mjs` (parser, mapping), `scripts/osc7501-reader.mjs`, `lib/osc7501-attach.mjs` (every 60 s, Codex agents only). Real check: Codex 0.174.0 in a private tmux server reported idle, Working while it made a file, Ready, then ended on /quit; the reader posted each once. The blocked msg is not shown anywhere yet.
